"""Apple Intelligence's jobs (apple.py, goals_apple.py, build_apple.py) against a stand-in helper
(fixtures/fake_apple.py) that keeps the real model's 4,096-token window and makes scripted mistakes."""
import io
import json
import os
import sys
import threading
import time
from pathlib import Path

import pytest

import waiting

from integra_runtime import apple, build_apple, goals_apple
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.server import Server
from integra_runtime.verifiers import content_hash
from integra_runtime.demo import DemoJudgments

FAKE = Path(__file__).parent / 'fixtures' / 'fake_apple.py'
MATERIAL = ('Pepsin works in the stomach. The optimum pH of pepsin is 2. Amylase starts digestion in the mouth.\n\n'
            'TRICK lipase is secreted by the pancreas. UNGROUNDED bile salts emulsify fats. Trypsin works in the small intestine.\n\n'
            + 'Enzymes speed up reactions without being used up. ' * 400)


@pytest.fixture
def model(tmp_path, monkeypatch):
    log = tmp_path / 'requests.jsonl'
    monkeypatch.setenv('FAKE_APPLE_LOG', str(log))
    m = apple.AppleModel(path=FAKE)
    m.requests = lambda: [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
    yield m
    m.stop()


def within_window(requests):
    return all(len(r['instructions']) + len(r['prompt']) + len(json.dumps(r['schema'] or '')) // 1 < 4 * 4096 - 4 * (r['max_tokens'] or 0)
               for r in requests)


def test_material_is_cut_to_what_fits_the_window_measured_not_guessed(model):
    chunks = apple.excerpt([{'name': 'Notes', 'text': MATERIAL}], 'pepsin stomach')
    assert 'Pepsin works in the stomach' in chunks[0]['text']
    prompt = model.fit('Be brief.', lambda text: f'Question\n\n{text}', chunks, 900)
    assert model.count('Be brief.', prompt) + 900 + apple.MARGIN <= 4096
    assert 'Pepsin works in the stomach' in prompt and len(prompt) < len(MATERIAL)


def test_a_plan_is_an_outline_then_one_request_per_branch_flat_and_checked(model):
    progress = []
    plan = goals_apple.plan({'request': 'Learn enzymes', 'horizon_days': 30, 'problem_sets': True,
                             'sources': [{'name': 'Notes.md', 'text': MATERIAL}]}, model, progress.append)['plan']
    asked = model.requests()
    assert len(asked) == 1 + len(plan['branches'])                   # the outline, then each branch
    assert all(not r['schema'] is None for r in asked) and within_window(asked)
    everything = [g for b in plan['branches'] for g in b['goals']]
    offsets = [g['offset_days'] for g in everything]
    assert offsets == sorted(offsets) and offsets[-1] == 30 and offsets[0] > 0, 'the engine spreads the dates over the horizon'
    assert all(g['children'] == [] and g['sources'] == ['Notes.md'] for g in everything)
    titles = [g['title'] for g in everything]
    assert titles.count('Review everything so far') == 1, 'a goal repeating another part is dropped'
    for branch in plan['branches']:
        kinds = [g['kind'] for g in branch['goals']]
        assert kinds[-1] == 'problems' and kinds.count('problems') == 1, 'each part closes with a problem set'
        assert 'milestone' not in kinds[:-2], 'a milestone only ends a part'
    assert any('on this Mac' in p for p in progress)


def test_without_material_a_plan_has_no_problem_sets(model):
    plan = goals_apple.plan({'request': 'Move house', 'problem_sets': True}, model, lambda _: None)['plan']
    assert not any(g['kind'] == 'problems' for b in plan['branches'] for g in b['goals'])


def test_questions_are_grounded_in_the_material_and_their_keys_checked_by_a_second_reading(model):
    progress = []
    material = ('Pepsin works in the stomach, where it digests proteins. TRICK lipase is secreted by the pancreas. '
                'UNGROUNDED bile salts emulsify fats. Amylase starts digestion in the mouth.')
    got = goals_apple.problems({'goal': {'title': 'Digestive enzymes'}, 'count': 4, 'types': ['choice'],
                                'sources': [{'name': 'Notes.md', 'text': material}]}, model, progress.append)['problems']
    written = ' '.join(r['prompt'] for r in model.requests() if r['instructions'].startswith('You write practice'))
    assert 'TRICK' in written and 'UNGROUNDED' in written, 'both mistakes reached the writer'
    prompts = ' '.join(p['prompt'] for p in got)
    assert got and 'trick' not in prompts, 'a key the second reading disagreed with was kept'
    # A question the material answers, quoted from the wrong place, keeps the sentence that says it.
    fixed = next(p for p in got if 'UNGROUNDED' in p['prompt'])
    assert fixed['source_quote'] == 'UNGROUNDED bile salts emulsify fats.'
    assert all(p['source_quote'] for p in got)
    assert [p['prompt'][:25] for p in got] == ['Which is stated? Pepsin w', 'Which is stated? UNGROUND', 'Which is stated? Amylase ']
    solves = [r for r in model.requests() if r['instructions'].startswith('Answer the question')]
    assert solves and all(r['greedy'] for r in solves) and within_window(model.requests())
    assert 'left out' in progress[-1]


def test_a_negative_question_or_a_key_its_quote_does_not_say_is_never_kept(model):
    progress = []
    material = ('Pepsin works in the stomach, where it digests proteins. Bile is not an enzyme at all, strictly speaking. '
                'OFFKEY chymotrypsin also digests protein there.')
    got = goals_apple.problems({'goal': {'title': 'Digestion'}, 'count': 3, 'types': ['choice'],
                                'sources': [{'name': 'Notes.md', 'text': material}]}, model, progress.append)['problems']
    written = [r for r in model.requests() if r['instructions'].startswith('You write practice')]
    assert written and 'Bile is not' in written[0]['prompt'] and 'OFFKEY' in written[0]['prompt'], 'both cases reached the writer'
    assert [p['prompt'][:25] for p in got] == ['Which is stated? Pepsin w']
    assert 'failed a check' in progress[-1]


def test_a_key_with_nothing_to_check_is_refused():
    lettered = {'type': 'choice', 'prompt': 'Which is true? A) Pepsin works in the stomach B) ...', 'choices': ['A', 'B', 'C'],
                'answer': 0, 'source_quote': 'Pepsin works in the stomach.'}
    assert not goals_apple.supported(lettered)
    assert goals_apple.supported({**lettered, 'choices': ['Pepsin works in the stomach', 'B', 'C']})


def test_a_question_that_echoes_its_request_or_whose_key_is_a_question_is_refused():
    echoed = {'type': 'choice', 'prompt': 'Write 3 choice questions, standard difficulty. Material: [Enzymes] Enzymes are proteins',
              'choices': ['Enzymes are proteins', 'x', 'y'], 'answer': 0, 'source_quote': 'Enzymes are proteins'}
    assert goals_apple.malformed(echoed)
    stuffed = {**echoed, 'prompt': 'What is Km?', 'choices': ['2. If a substrate concentration of 2 mM produces a reaction rate that '
               'is half of Vmax, what is the Km value? A) 0.5 mM B) 1 mM C) 2 mM D) 5 mM', 'x', 'y']}   # the key LFM2.5 wrote
    assert goals_apple.malformed(stuffed)
    assert not goals_apple.malformed({**echoed, 'prompt': 'Where does pepsin work?', 'choices': ['The stomach', 'The mouth', 'The colon']})


def test_no_material_means_no_questions_from_apple(model):
    with pytest.raises(goals_apple.Fallback, match='only from material'):
        goals_apple.problems({'goal': {'title': 'History'}, 'count': 3}, model, lambda _: None)


def test_short_answers_are_graded_one_at_a_time(model):
    got = goals_apple.grade({'items': [{'prompt': 'Why?', 'response': 'the right idea'}, {'prompt': 'Why?', 'response': 'no idea'}]},
                            model, lambda _: None)
    assert [r['correct'] for r in got['results']] == [True, False]
    assert len(model.requests()) == 2


def test_unavailable_or_declined_hands_the_job_back_with_the_reason(model, monkeypatch):
    with pytest.raises(goals_apple.Fallback, match='declined'):
        goals_apple.run('goals.plan', {'request': 'FAIL:guardrail please'}, model, lambda _: None)
    monkeypatch.setenv('FAKE_APPLE_OFF', '1')
    off = apple.AppleModel(path=FAKE)
    try:
        with pytest.raises(goals_apple.Fallback, match='System Settings'):
            goals_apple.run('goals.plan', {'request': 'Learn'}, off, lambda _: None)
    finally:
        off.stop()


def test_without_a_helper_apple_is_unavailable_in_words(monkeypatch):
    missing = apple.AppleModel(path=None)
    missing.path = None
    status = missing.status(fresh=True)
    assert status == {'available': False, 'reason': 'noHelper', 'context': 4096, 'message': apple.REASONS['noHelper']}


# --- Auto's build -----------------------------------------------------------------------------

class Vault:
    def __init__(self): self.files = {}; self.calls = []
    def __call__(self, name, args, cancel):
        self.calls.append(name)
        if name == 'vault.read':
            text = self.files.get(args['path'])
            return {'content': text or '', 'revision': content_hash(text or ''), 'exists': text is not None,
                    'editor_revision': None, 'author': 'unknown'}
        if name == 'vault.apply':
            self.files[args['path']] = args['new_text']; return {'ok': True, 'path': args['path']}
        raise AssertionError(name)


def test_a_build_is_folders_in_the_standard_shape_with_empty_titled_notes_and_a_start_page(model):
    events, vault = [], Vault()
    session = Session('s', 'vault', RuntimeConfig(apple_build=True), vault, events.append, judge_factory=DemoJudgments, demo=True)
    try:
        session.lock.acquire()
        assert build_apple.run(session, 't', 'Learning enzymes', model, fallback_ok=False)
        asked = model.requests()
        assert asked[0]['instructions'].startswith('You design the folder structure')
        assert len(asked) <= 2, 'the structure, and at most one request to tidy note titles'
        folders = asked[0]['schema']['properties'][0]['schema']
        assert (folders['min'], folders['max']) == (3, 5)
        subs = folders['items']['properties'][2]['schema']
        assert (subs['min'], subs['max']) == (3, 3)
        titles = subs['items']['properties'][2]['schema']
        assert (titles['min'], titles['max']) == (2, 2)
        structure = next(e['folders'] for e in events if e['type'] == 'structure')
        # Names made safe, a repeat (in any case) and a clash with the start page dropped, and
        # subfolders once each.
        assert structure == ['Enzymes', 'Enzymes/Basics', 'Enzymes/Examples', 'Digestion Absorption', 'Digestion Absorption/Basics',
                             'Digestion Absorption/Examples', 'Respiration', 'Respiration/Basics', 'Respiration/Examples']
        proposals = [e['proposal'] for e in events if e['type'] == 'proposal']
        paths = [p['path'] for p in proposals]
        # "Overview" is named in every subfolder: kept once, in the first. Every other title once each.
        assert paths[:3] == ['Enzymes/Basics/Overview.md', 'Enzymes/Basics/Basics of Enzymes.md', 'Enzymes/Examples/Examples of Enzymes.md']
        assert paths[-1] == 'Start here.md' and len(paths) == 1 + 6 + 1, 'one Overview, six titled notes, the map'
        assert all(p['new_text'] == f'# {p["path"].rsplit("/", 1)[-1][:-3]}\n' for p in proposals[:-1]), 'a heading and nothing else'
        start = proposals[-1]['new_text']
        assert start.startswith('# Start here\n\nThis vault is for: Learning enzymes') and '## Digestion Absorption' in start
        assert '- **Examples** — Examples of Respiration: [[Examples of Respiration]]' in start
        assert events[-1] == {'type': 'done', 'session_id': 's', 'turn_id': 't', 'status': 'completed'}
        for ident in list(session.proposals): session.accept(ident)
        assert len(vault.files) == 8 and 'Start here.md' in vault.files
    finally:
        session.close()


def test_note_titles_that_read_as_sentences_are_rewritten_once_or_dropped(model):
    outline = [{'name': 'Enzymes', 'subfolders': [
        {'name': 'Types', 'notes': ['Amylase', 'Glucose is broken down into sugars']},
        {'name': 'Uses', 'notes': ['UNFIXABLE it is used in brewing', 'Lipase']}]}]
    events = []
    session = Session('s', 'vault', RuntimeConfig(apple_build=True), Vault(), events.append, judge_factory=DemoJudgments, demo=True)
    try:
        session.prepare('t')
        build_apple.retitle(session, model, outline)
    finally:
        session.close()
    assert outline[0]['subfolders'][0]['notes'] == ['Amylase', 'Glucose Sugars'], 'rewritten as a title'
    assert all(build_apple.is_title(t) for s in outline[0]['subfolders'] for t in s['notes'])
    assert outline[0]['subfolders'][1]['notes'] == ['Lipase'], 'a title still a sentence after one retry is dropped'
    asked = [r for r in model.requests() if r['instructions'].startswith('You turn descriptions')]
    assert len(asked) == 1 and asked[0]['prompt'].count('\n') == 1, 'one request, for the two bad titles only'


def test_a_declined_build_says_so_and_makes_nothing(model):
    events = []
    session = Session('s', 'vault', RuntimeConfig(apple_build=True), Vault(), events.append, judge_factory=DemoJudgments, demo=True)
    try:
        session.lock.acquire()
        build_apple.run(session, 't', 'FAIL:guardrail please', model, fallback_ok=False)
        assert not any(e['type'] in ('structure', 'proposal') for e in events)
        assert next(e['message'] for e in events if e['type'] == 'error') == 'Apple Intelligence declined this request'
        assert events[-1]['status'] == 'incomplete'
    finally:
        session.close()


def test_a_build_hands_back_to_the_main_model_only_when_it_can(model, monkeypatch):
    monkeypatch.setenv('FAKE_APPLE_OFF', '1')
    off = apple.AppleModel(path=FAKE)
    events = []
    session = Session('s', 'vault', RuntimeConfig(apple_build=True), Vault(), events.append, judge_factory=DemoJudgments, demo=True)
    try:
        assert build_apple.run(session, 't', 'Anything', off, fallback_ok=True) is False
        assert 'Building with the main model instead' in events[-1]['message']
        events.clear(); session.lock.acquire()
        assert build_apple.run(session, 't2', 'Anything', off, fallback_ok=False) is True
        assert [e['type'] for e in events][-3:] == ['error', 'answer', 'done'] and 'System Settings' in events[-3]['message']
    finally:
        off.stop(); session.close()


# --- through the server -----------------------------------------------------------------------

@pytest.mark.parametrize('backend', ['apple', 'local'])
def test_assistant_plan_uses_the_selected_small_pipeline_and_checked_host_save(model, monkeypatch, backend):
    from integra_runtime import small_local
    monkeypatch.setattr(apple, 'shared', lambda: model)
    monkeypatch.setattr(small_local, 'LocalSmallModel', lambda path: model)
    config = RuntimeConfig(apple_goals=backend == 'apple', provider='local' if backend == 'local' else 'openai-compatible',
                           local_model_path='/fixture/small.gguf', verifier='rules')
    saved = []
    def no_whole_plan(*args, **kwargs):
        raise AssertionError('The selected small pipeline must not call the whole-plan provider')
    def host(name, args, cancel):
        assert name == 'goals.create'
        saved.append(args)
        return {'id': 'saved-plan', 'title': args['plan']['title']}
    session = Session('small-plan', '/fixture', config, host, lambda event: None,
                      provider_factory=no_whole_plan, judge_factory=DemoJudgments, capabilities=('goals.create',))
    try:
        session.prepare('plan')
        session.evidence = {'e1': {'path': 'Notes.md', 'text': MATERIAL}}
        request = 'Learn enzymes. ' + 'Keep this a practical revision plan. ' * 20 + 'Avoid experiments with live animals.'
        result = session.tool_create_plan({'request': request, 'horizon_days': 28}, 'Make a plan')
        assert result['plan']['id'] == 'saved-plan' and len(saved) == 1
        plan = saved[0]['plan']
        assert len(model.requests()) == 1 + len(plan['branches'])
        assert all('Avoid experiments with live animals.' in r['prompt'] for r in model.requests())
        assert saved[0]['sources'][0]['name'] == 'Notes.md'
        assert any('Pepsin works in the stomach' in request['prompt'] for request in model.requests())
        assert all(g['id'] for b in plan['branches'] for g in b['goals'])
        assert plan['revision'] == 0
    finally:
        session.close()


def test_assistant_local_planner_refusal_never_falls_back_to_a_whole_plan(model, monkeypatch):
    from integra_runtime import small_local
    monkeypatch.setattr(small_local, 'LocalSmallModel', lambda path: model)
    monkeypatch.setattr(model, 'status', lambda: {'available': False, 'message': 'Local model unavailable'})
    def forbidden(*args, **kwargs):
        raise AssertionError('No fallback inference or host save is allowed after refusal')
    session = Session('refused', '/fixture', RuntimeConfig(provider='local', local_model_path='/fixture/small.gguf'),
                      forbidden, lambda event: None, provider_factory=forbidden, judge_factory=DemoJudgments,
                      capabilities=('goals.create',))
    try:
        session.prepare('plan')
        with pytest.raises(RuntimeError, match='Local model unavailable'):
            session.tool_create_plan({'request': 'Learn enzymes'}, 'Make a plan')
    finally:
        session.close()


@pytest.mark.parametrize('decoding_error', [False, True])
def test_cancelled_assistant_plan_starts_no_next_branch_or_decoding_retry(model, monkeypatch, decoding_error):
    from integra_runtime.engine import Cancelled
    from integra_runtime import goals_service
    saved, attempts = [], []
    worker_done = threading.Event()
    run = goals_service.run
    def tracked(*args, **kwargs):
        try: return run(*args, **kwargs)
        finally: worker_done.set()
    monkeypatch.setattr(goals_service, 'run', tracked)
    session = Session('cancel-plan', '/fixture', RuntimeConfig(apple_goals=True),
                      lambda *args: saved.append(args), lambda event: None, judge_factory=DemoJudgments,
                      capabilities=('goals.create',))
    original = model.call
    def call(op, **kwargs):
        result = original(op, **kwargs)
        if op == 'respond':
            attempts.append(op)
            session.cancel.set()
            if decoding_error: raise apple.AppleError('decoding', 'Invalid reply after cancellation')
        return result
    monkeypatch.setattr(model, 'call', call)
    monkeypatch.setattr(apple, 'shared', lambda: model)
    try:
        session.prepare('plan')
        with pytest.raises(Cancelled):
            session.tool_create_plan({'request': 'Learn enzymes'}, 'Make a plan')
        assert worker_done.wait(5), 'planning worker stopped after cancellation'
        assert attempts == ['respond'] and len(model.requests()) == 1
        assert saved == []
    finally:
        session.close()

def serve(tmp_path, monkeypatch, **settings):
    monkeypatch.setenv('INTEGRA_APPLE_HELPER', str(FAKE))
    monkeypatch.setattr(apple, '_shared', None)
    out = io.StringIO()
    server = Server(io.StringIO(), out, RuntimeConfig(), demo=True)
    rows = lambda: [json.loads(line) for line in out.getvalue().splitlines()]
    def ask(message):
        try: server.dispatch({'v': 2, **message})
        except Exception as exc: server.error(message.get('id'), exc)
        return waiting.reply(rows, message['id'], 20, f"a reply to {message.get('op')!r}")
    sid = ask({'id': 's', 'op': 'session.open', 'vault': str(tmp_path), 'settings': settings,
               'capabilities': ['vault.search', 'vault.read', 'vault.apply']})['result']['session_id']
    return server, ask, sid, rows


def test_the_server_routes_goals_to_apple_only_when_asked(tmp_path, monkeypatch):
    server, ask, sid, rows = serve(tmp_path, monkeypatch, apple_goals=True)
    try:
        assert ask({'id': 'a', 'op': 'apple.status'})['result']['available'] is True
        plan = ask({'id': 'p', 'op': 'goals.plan', 'session_id': sid, 'request': 'Learn enzymes'})
        assert plan['ok'] and plan['result']['plan']['title'] == 'Learn enzymes'       # the stand-in's outline
        assert any('on this Mac' in r.get('message', '') for r in rows() if r['type'] == 'goals_progress')
        # No material: Apple hands the set back, and with no main provider set up, says why.
        refused = ask({'id': 'q', 'op': 'goals.problems', 'session_id': sid, 'goal': {'title': 'History'}, 'count': 2})
        assert not refused['ok'] and 'only from material' in refused['error']['message']
    finally:
        server.shutdown()


def test_with_a_main_provider_set_up_the_job_falls_back_to_it(tmp_path, monkeypatch):
    monkeypatch.setenv(RuntimeConfig().key_env, 'test-key')
    server, ask, sid, rows = serve(tmp_path, monkeypatch, apple_goals=True)
    try:
        got = ask({'id': 'q', 'op': 'goals.problems', 'session_id': sid, 'goal': {'title': 'Check'}, 'count': 4})
        assert got['ok'] and len(got['result']['problems']) == 4                       # the synthetic main provider's set
        assert any('Using ' in r.get('message', '') for r in rows() if r['type'] == 'goals_progress')
    finally:
        server.shutdown()


def test_without_apple_settings_nothing_changes(tmp_path, monkeypatch):
    server, ask, sid, rows = serve(tmp_path, monkeypatch)
    try:
        plan = ask({'id': 'p', 'op': 'goals.plan', 'session_id': sid, 'request': 'Get started', 'problem_sets': True})
        assert plan['ok'] and not any('on this Mac' in r.get('message', '') for r in rows() if r['type'] == 'goals_progress')
    finally:
        server.shutdown()


def test_settings_are_checked():
    with pytest.raises(ValueError, match='apple_goals'):
        RuntimeConfig.from_dict({'apple_goals': 'yes'})


def test_an_auto_build_turn_is_apple_s_when_asked_and_a_plain_turn_never_is(tmp_path, monkeypatch):
    server, ask, sid, rows = serve(tmp_path, monkeypatch, apple_build=True)
    try:
        answered = set()

        def turn(ident, **extra):
            ask({'id': ident, 'op': 'turn', 'session_id': sid, 'message': 'Build a vault for learning enzymes', **extra})
            turn_id = next(r for r in rows() if r.get('id') == ident)['result']['turn_id']
            seconds = 20
            limit = time.monotonic() + seconds
            while not any(r['type'] == 'done' and r.get('turn_id') == turn_id for r in rows()):
                assert time.monotonic() < limit, waiting.message('the auto build turn', seconds)
                # The host's side: an empty vault, as Auto's new folder is.
                for r in rows():
                    if r['type'] == 'host_request' and r['call_id'] not in answered:
                        answered.add(r['call_id'])
                        result = {'content': '', 'revision': '', 'exists': False, 'editor_revision': None} if r['name'] == 'vault.read' else []
                        server.dispatch({'v': 2, 'op': 'host_response', 'session_id': sid, 'call_id': r['call_id'], 'result': result})
                time.sleep(.02)
            return [r for r in rows() if r.get('turn_id') == turn_id]
        built = turn('b', build='Learning enzymes')
        # The build's own output, named: `[...][-1]` on an empty list raised `IndexError`, and
        # `next(...)` raised `StopIteration`, so a build that stopped early read as a crash rather
        # than as the claim it is (W2.4).
        proposals = [e['proposal']['path'] for e in built if e['type'] == 'proposal']
        folders = [e['folders'] for e in built if e['type'] == 'structure']
        assert proposals and proposals[-1] == 'Start here.md', f'the build proposed {proposals!r}'
        assert folders and len(folders[0]) == 9, f'the build structured {folders!r}'
        plain = turn('c')
        assert not any(e['type'] == 'proposal' for e in plain)
        assert not any('on this Mac' in e.get('message', '') for e in plain if e['type'] == 'progress')
    finally:
        server.shutdown()
