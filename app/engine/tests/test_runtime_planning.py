"""Staged planning: stable IDs, revision-aware partial updates, dependency edges and coverage.

The model writes goals; the host gives them ids, dates, dependency edges and a revision, so a plan
can be expanded or repaired one branch at a time without disturbing the rest of it.
"""
import io
import json
import time

import pytest

import waiting

from integra_runtime import goals, planning
from integra_runtime.config import RuntimeConfig
from integra_runtime.providers import Response, StubProvider
from integra_runtime.server import Server

MODEL_PLAN = {'title': 'Run a 10k', 'summary': 'From the sofa to 10k.', 'branches': [
    {'title': 'Base', 'summary': 'Easy miles.', 'goals': [
        {'title': 'Walk-run three times', 'detail': 'Three sessions.', 'offset_days': 7,
         'position': {'x': 10, 'y': 20}, 'children': [{'title': 'Buy shoes', 'offset_days': 2}]},
        {'title': 'Long run', 'offset_days': 14}]},
    {'title': 'Race', 'summary': 'The day itself.', 'goals': [{'title': 'Finish', 'kind': 'milestone',
                                                               'offset_days': 30}]}]}

NEW_GOALS = {'goals': [{'title': 'Pick a race', 'detail': 'One listed online.', 'offset_days': 3},
                       {'title': 'Enter it', 'detail': 'Paid.', 'offset_days': 5, 'sources': ['Plan.md']}]}


def expand_input(plan, branch_id, **extra):
    return {'plan': plan, 'node': branch_id, 'request': 'Run a 10k', 'horizon_days': 60,
            'sources': [{'name': 'Plan.md', 'text': 'Enter early.'}], **extra}


def run(op, msg, *replies):
    provider = StubProvider(*[Response(text=r) for r in replies])
    said = []
    return planning.run(op, msg, provider, said.append), provider, said


def test_prepare_gives_a_model_plan_unique_ids_and_a_revision():
    plan = planning.prepare(MODEL_PLAN)
    ids = [b['id'] for b in plan['branches']] + [n['id'] for n in planning.nodes(plan)]
    assert plan['revision'] == 0 and len(ids) == len(set(ids))
    assert all(planning.ID_RE.match(i) for i in ids)
    assert plan['branches'][0]['goals'][0]['id'] != plan['branches'][0]['goals'][0]['children'][0]['id']
    planning.validate(plan)


def test_prepare_keeps_ids_it_is_given_so_a_stored_plan_is_not_re_identified():
    once = planning.prepare(MODEL_PLAN)
    twice = planning.prepare(once)
    assert [b['id'] for b in once['branches']] == [b['id'] for b in twice['branches']]
    assert [n['id'] for n in planning.nodes(once)] == [n['id'] for n in planning.nodes(twice)]


def test_a_partial_update_keeps_every_node_it_does_not_name():
    plan = planning.prepare(MODEL_PLAN)
    base, race = plan['branches'][0], plan['branches'][1]
    updated = planning.apply(plan, {'base_revision': 0, 'ops': [
        {'op': 'replace_goals', 'parent': race['id'], 'goals': NEW_GOALS['goals']}]}, 60)
    assert updated['revision'] == 1
    assert updated['branches'][0] == base                                  # untouched branch, verbatim
    assert base, 'position' in base['goals'][0]                           # placement preserved
    assert [g['id'] for g in updated['branches'][1]['goals']] != [] and \
        all(planning.ID_RE.match(g['id']) for g in updated['branches'][1]['goals'])
    assert planning.find(updated, base['goals'][0]['id'])[0] is not None  # old ids still resolve


def test_a_stale_revision_is_refused_rather_than_clobbering_a_newer_edit():
    plan = planning.prepare(MODEL_PLAN)
    branch, goal = plan['branches'][1]['id'], plan['branches'][1]['goals'][0]['id']
    move = lambda rev: {'base_revision': rev, 'ops': [
        {'op': 'update', 'id': goal, 'fields': {'offset_days': 40}}]}
    once = planning.apply(plan, move(0), 60)
    assert once['branches'][1]['goals'][0]['offset_days'] == 40
    with pytest.raises(ValueError, match='changed since it was read'):
        planning.apply(once, move(0), 60)                                  # a stale writer, old revision


def test_dependency_edges_must_exist_and_must_not_form_a_cycle():
    plan = planning.prepare(MODEL_PLAN)
    a, b = plan['branches'][0]['goals']
    plan['branches'][0]['goals'][1]['depends_on'] = [a['id']]
    planning.validate(plan)                                                # a -> b is fine
    plan['branches'][0]['goals'][0]['depends_on'] = [b['id']]
    with pytest.raises(ValueError, match='dependency cycle'):
        planning.validate(plan)
    plan['branches'][0]['goals'][0]['depends_on'] = ['nope']
    with pytest.raises(ValueError, match='unknown goal'):
        planning.validate(plan)


def test_coverage_counts_goals_and_reports_missing_weekly_milestones():
    plan = planning.prepare(MODEL_PLAN)
    report = planning.coverage(plan, 'weekly milestones', 42)
    assert report['branches'] == 2 and report['goals'] == 4
    assert report['kinds']['milestone'] == 1
    assert report['milestone_weeks'] == [5]                                # day 30 is week 5
    assert report['missing_milestone_weeks'] == [1, 2, 3, 4, 6]            # one milestone covers one week
    assert planning.coverage(plan, 'make a plan', 42)['missing_milestone_weeks'] == []
    assert planning.coverage(plan, 'no weekly milestones', 42)['missing_milestone_weeks'] == []


def test_coverage_marks_which_goals_are_ready_and_which_are_blocked():
    plan = planning.prepare(MODEL_PLAN)
    a, b = plan['branches'][0]['goals']
    b['depends_on'] = [a['id']]
    report = planning.coverage(plan)
    assert report['dependency_edges'] == 1 and report['ready'] == sorted(report['ready'])
    assert a['id'] in report['ready'] and report['blocked'] == {b['id']: 1}
    goal_ids = {n['id'] for n in planning.nodes(plan)}
    assert set(report['ready']) <= goal_ids


def test_expand_writes_one_branch_and_leaves_the_rest_alone():
    plan = planning.prepare(MODEL_PLAN)
    other = plan['branches'][0]
    out, provider, said = run('goals.expand', expand_input(plan, plan['branches'][1]['id']),
                              json.dumps(NEW_GOALS))
    result = out['plan']
    assert out['changed'] == [plan['branches'][1]['id']] and result['revision'] == 1
    assert result['branches'][0] == other                                  # sibling branch untouched
    assert [g['title'] for g in result['branches'][1]['goals']] == ['Pick a race', 'Enter it']
    assert result['branches'][1]['goals'][1]['sources'] == ['Plan.md']
    assert 'Other branches (not yours to cover): Base' in provider.calls[0]['messages'][1]['content']
    assert said and said[0].startswith('Writing')


def test_expand_refuses_a_goal_that_is_not_a_branch():
    plan = planning.prepare(MODEL_PLAN)
    with pytest.raises(ValueError, match='whole branch'):
        run('goals.expand', expand_input(plan, plan['branches'][0]['goals'][0]['id']), json.dumps(NEW_GOALS))
    with pytest.raises(ValueError, match='read the plan first'):
        run('goals.expand', expand_input(plan, 'missing'), json.dumps(NEW_GOALS))


def test_repair_replaces_only_the_named_branch():
    plan = planning.prepare(MODEL_PLAN)
    target = plan['branches'][0]['id']
    fixed = {'goals': [{'title': 'Gentler start', 'detail': 'Two short runs.', 'offset_days': 7}]}
    out, provider, said = run('goals.repair', expand_input(plan, target, problem='Too much too soon.'),
                              json.dumps(fixed))
    result = out['plan']
    assert result['branches'][1] == plan['branches'][1]                    # other branch untouched
    assert [g['title'] for g in result['branches'][0]['goals']] == ['Gentler start']
    assert 'Too much too soon.' in provider.calls[0]['messages'][1]['content']
    assert said and said[0].startswith('Repairing')


def test_repair_keeps_a_kept_goals_id_that_another_branch_depends_on():
    """The repair prompt tells the model to keep the goals already right, so an id it keeps has to
    survive: otherwise a dependency on it from another branch dangles and the whole update is
    refused (`an unknown goal`), which made repairing a branch others depend on impossible."""
    plan = planning.prepare(MODEL_PLAN)
    base, race = plan['branches']
    kept, child = base['goals'][0], base['goals'][0]['children'][0]
    race['goals'][0]['depends_on'] = [kept['id']]
    reply = {'goals': [{'id': kept['id'], 'title': 'Walk-run three times', 'offset_days': 7,
                        'children': [{'id': child['id'], 'title': 'Buy shoes', 'offset_days': 2}]},
                       {'title': 'Long run', 'offset_days': 14}]}
    out, _, _ = run('goals.repair', expand_input(plan, base['id'], problem='Keep these goals.'),
                    json.dumps(reply))
    result = out['plan']
    assert result['branches'][0]['goals'][0]['id'] == kept['id']
    assert result['branches'][0]['goals'][0]['children'][0]['id'] == child['id']
    assert result['branches'][1]['goals'][0]['depends_on'] == [kept['id']]
    planning.validate(result)                                              # the edge still resolves
    # An id used elsewhere in the plan is still reserved: the reply cannot take the other branch's goal
    # id, it is re-issued, no id is duplicated and the plan still validates.
    clash = planning.prepare(MODEL_PLAN)
    outside = clash['branches'][1]['goals'][0]['id']
    out2, _, _ = run('goals.repair', expand_input(clash, clash['branches'][0]['id'], problem='Fix it.'),
                     json.dumps({'goals': [{'id': outside, 'title': 'Not yours', 'offset_days': 7}]}))
    ids = [n['id'] for n in planning.nodes(out2['plan'])]
    assert out2['plan']['branches'][0]['goals'][0]['id'] != outside
    assert len(ids) == len(set(ids)) and outside in ids
    planning.validate(out2['plan'])


def test_coverage_reports_a_dependency_on_a_goal_the_plan_does_not_have():
    """An unknown target used to be filtered out of the edges, so a goal waiting on a goal that does
    not exist read as READY — the wrong signal where a loud one was owed."""
    plan = planning.prepare(MODEL_PLAN)
    a, b = plan['branches'][0]['goals']
    a['depends_on'] = ['nosuchgoal']
    report = planning.coverage(plan)
    assert report['unknown_dependencies'] == {a['id']: ['nosuchgoal']}
    assert a['id'] not in report['ready'] and report['blocked'][a['id']] == 1
    assert b['id'] in report['ready']                                      # no deps: unaffected
    assert report['dependency_edges'] == 0                                 # a real edge is still a real edge
    with pytest.raises(ValueError, match='unknown goal'):
        planning.validate(plan)                                            # the write path stays loud


def test_a_branch_can_be_expanded_straight_after_a_whole_plan_is_written():
    written = goals.run('goals.plan', {'request': 'Run a 10k', 'horizon_days': 60},
                        StubProvider(Response(text=json.dumps(MODEL_PLAN))), lambda *_: None)
    prepared = written['plan']
    assert prepared['revision'] == 0 and all(planning.ID_RE.match(b['id']) for b in prepared['branches'])
    out, _, _ = run('goals.expand', expand_input(prepared, prepared['branches'][1]['id']),
                    json.dumps(NEW_GOALS))
    assert out['revision'] == 1 and out['plan']['branches'][0] == prepared['branches'][0]


def test_the_server_answers_coverage_without_a_model(tmp_path):
    out = io.StringIO()
    server = Server(io.StringIO(), out, RuntimeConfig(), demo=True)
    rows = lambda: [json.loads(line) for line in out.getvalue().splitlines()]

    def ask(message, wait=True):
        try: server.dispatch({'v': 2, **message})
        except Exception as exc: server.error(message.get('id'), exc)
        if not wait:
            return next(r for r in rows() if r.get('id') == message['id'])
        # `goals.coverage` answers without a model, so 5 s is far above this op's own cost; the
        # fallback this replaced was `next(...)`, whose `StopIteration` on an expired ceiling read
        # as the server producing nothing (W2.4).
        return waiting.reply(rows, message['id'], 5, f"a reply to {message.get('op')!r}")

    assert 'plan_revision' in ask({'id': 'h', 'op': 'hello'})['result']['capabilities']
    sid = ask({'id': 's', 'op': 'session.open', 'vault': str(tmp_path),
               'capabilities': ['vault.search', 'vault.read', 'vault.apply']})['result']['session_id']
    plan = planning.prepare(MODEL_PLAN)
    covered = ask({'id': 'c', 'op': 'goals.coverage', 'session_id': sid, 'plan': plan,
                   'request': 'weekly milestones', 'horizon_days': 42})
    assert covered['ok'] and covered['result']['revision'] == 0
    assert covered['result']['coverage']['missing_milestone_weeks'] == [1, 2, 3, 4, 6]
    server.shutdown()


def test_a_completion_cannot_write_a_dependency_edge_and_does_not_break_the_branch():
    """The repair rather than the write is what a completion shapes, so `depends_on` is not in either
    prompt's schema: the ids an edge must cite are assigned by the host *after* the reply is shaped, so
    every edge a model emitted was unresolvable and `validate` refused the whole branch (`depends on an
    unknown goal`) — the person's `Write this branch with AI…` failed on a field it never offered. The
    whole-plan path already dropped the same field (`goals.check_plan`); measured 2026-10-16.

    The strip is recursive on purpose: the first attempt guarded only top-level goals and a nested
    child's edge still reached `validate` (the review gate's blocking finding, 2026-10-16)."""
    plan = planning.prepare(MODEL_PLAN)
    base = plan['branches'][0]
    kept = base['goals'][0]['id']
    def reply():
        return {'goals': [
            {'title': 'Walk-run three times', 'offset_days': 7, 'depends_on': ['nosuchgoal']},
            {'title': 'Long run', 'offset_days': 14, 'children': [
                {'title': 'Buy shoes', 'offset_days': 2, 'depends_on': [kept]},
                {'title': 'Break them in', 'offset_days': 4, 'children': [
                    {'title': 'Short walks', 'offset_days': 1, 'depends_on': ['nosuchgoal', kept]}]}]},
            {'title': 'Race week', 'offset_days': 21}]}
    for op in ('goals.expand', 'goals.repair'):
        msg = expand_input(plan, base['id'], **({'problem': 'Keep these goals.'} if op == 'goals.repair' else {}))
        out, _, _ = run(op, msg, json.dumps(reply()))
        result = out['plan']
        fresh = result['branches'][0]['goals']
        assert [g['title'] for g in fresh] == ['Walk-run three times', 'Long run', 'Race week']
        # No completion-authored edge survives at any depth …
        nested = [n for n in planning.nodes(result) if n.get('depends_on')]
        assert nested == [], f'{op}: {[(n["id"], n["depends_on"]) for n in nested]}'
        # … so the update resolves, and the ids are the host's, not the model's.
        planning.validate(result)
        assert all(g['id'] not in (kept, 'nosuchgoal') for g in fresh)
    # The host's own edges: `apply`'s `update` op creates one, and a goal the repair keeps holds on to
    # it even when the reply does not repeat it — the edge is read from the trusted input plan, not
    # from the completion's echo.
    branched = planning.prepare(MODEL_PLAN)
    b_base, b_race = branched['branches']
    assert b_race['goals'][0]['depends_on'] == [] and b_race['goals'][0]['id'] in planning.coverage(branched)['ready']
    updated = planning.apply(branched, {'base_revision': branched['revision'], 'ops': [
        {'op': 'update', 'id': b_race['goals'][0]['id'],
         'fields': {'depends_on': [b_base['goals'][0]['id']]}}]})
    assert updated['branches'][1]['goals'][0]['depends_on'] == [b_base['goals'][0]['id']]
    planning.validate(updated)
    assert b_race['goals'][0]['id'] not in planning.coverage(updated)['ready']     # the host edge blocks
    pruned = {'goals': [{k: v for k, v in g.items() if k != 'depends_on'}
                        for g in updated['branches'][1]['goals']]}
    out2, _, _ = run('goals.repair', expand_input(updated, updated['branches'][1]['id'], problem='Tidy it.'),
                     json.dumps(pruned))
    kept = next(g for g in out2['plan']['branches'][1]['goals'] if g['id'] == b_race['goals'][0]['id'])
    assert kept['depends_on'] == [b_base['goals'][0]['id']]                        # the host's edge survived
    assert kept['id'] not in planning.coverage(out2['plan'])['ready']              # so it is still blocked
    planning.validate(out2['plan'])
    # An id the reply copies from *another* branch is re-issued, and the fresh goal must not inherit
    # that branch's prerequisites — the restore is scoped to the branch being rewritten.
    foreign = planning.prepare({'branches': [
        {'title': 'Other', 'goals': [{'title': 'Other task'}, {'title': 'Second'}]},
        {'title': 'Target', 'goals': [{'title': 'Keep this'}]}]})
    other, target_branch = foreign['branches']
    anchor, taken, lender = target_branch['goals'][0]['id'], other['goals'][0]['id'], other['goals'][1]['id']
    foreign = planning.apply(foreign, {'base_revision': foreign['revision'], 'ops': [
        {'op': 'update', 'id': taken, 'fields': {'depends_on': [lender]}}]})
    planning.validate(foreign)
    collision = {'goals': [{'id': anchor, 'title': 'Keep this'}, {'id': taken, 'title': 'New task'}]}
    for op in ('goals.expand', 'goals.repair'):
        extra = {'problem': 'Add a task'} if op == 'goals.repair' else {}
        out3, _, _ = run(op, expand_input(foreign, target_branch['id'], **extra), json.dumps(collision))
        kept_anchor, fresh_goal = out3['plan']['branches'][1]['goals'][:2]
        assert kept_anchor['id'] == anchor and kept_anchor['depends_on'] == []
        assert fresh_goal['id'] not in (taken, lender)      # the other branch kept its id …
        assert fresh_goal['depends_on'] == []               # … and lent the new goal no prerequisites
        assert fresh_goal['id'] in planning.coverage(out3['plan'])['ready']
        assert [g['id'] for g in out3['plan']['branches'][0]['goals']] == [taken, lender]
        planning.validate(out3['plan'])


# --- per-item acceptance (increment 5's "per-item acceptance and partial recovery") ------------

def test_one_unusable_item_does_not_cost_the_items_beside_it():
    """`apply` refuses the whole change on its first bad item, so a proposal with one unusable row
    loses every good row beside it. The per-item reading applies what can be applied and names the
    item that cannot, with the reason that item itself gave."""
    plan = planning.prepare(MODEL_PLAN)
    base, race = plan['branches'][0], plan['branches'][1]
    kept, moved = base['goals'][0]['id'], race['goals'][0]['id']
    change = {'base_revision': 0, 'ops': [
        {'op': 'update', 'id': kept, 'fields': {'title': 'Walk-run twice'}},
        {'op': 'update', 'id': 'no-such-goal', 'fields': {'title': 'Nope'}},
        {'op': 'update', 'id': moved, 'fields': {'offset_days': 45}}]}
    with pytest.raises(ValueError, match='to update'):
        planning.apply(plan, change, 60)                     # the whole change is refused today
    out = planning.apply_partial(plan, change, 60)
    assert (out['status'], out['applied'], out['refused']) == ('partial', 2, 1)
    assert [(i['index'], i['status']) for i in out['items']] == [(0, 'applied'), (1, 'refused'), (2, 'applied')]
    assert "no-such-goal" in out['items'][1]['reason'] and out['items'][0]['reason'] == ''
    assert out['revision'] == 1 and out['plan']['revision'] == 1
    assert planning.find(out['plan'], kept)[0]['title'] == 'Walk-run twice'
    assert planning.find(out['plan'], moved)[0]['offset_days'] == 45
    planning.validate(out['plan'])                            # what is returned is a valid plan
    assert '2 of 3' not in out['note'] and '1 of 3 items could not be applied' in out['note']
    assert plan['branches'][0]['goals'][0]['title'] != 'Walk-run twice'   # the base is untouched


def test_a_subset_that_cannot_stand_alone_returns_no_plan_rather_than_an_invalid_one():
    """An item can apply and still leave a plan that fails its own checks — removing a goal another
    branch depends on. Nothing is returned in that case, and the note carries the validation's own
    words: a plan a reader could not validate is not a partial result."""
    plan = planning.prepare(MODEL_PLAN)
    a = plan['branches'][0]['goals'][0]['id']
    plan['branches'][1]['goals'][0]['depends_on'] = [a]
    planning.validate(plan)
    out = planning.apply_partial(plan, {'base_revision': 0, 'ops': [
        {'op': 'remove', 'id': a},
        {'op': 'update', 'id': plan['branches'][1]['goals'][0]['id'],
         'fields': {'title': 'Finish the race'}}]}, 60)
    assert (out['status'], out['plan'], out['applied'], out['refused']) == ('refused', None, 2, 0)
    assert 'unknown goal' in out['note'] and 'Nothing was changed' in out['note']
    assert out['revision'] == 0


def test_a_change_whose_items_all_apply_reads_applied_and_agrees_with_apply():
    plan = planning.prepare(MODEL_PLAN)
    change = {'base_revision': 0, 'ops': [
        {'op': 'update', 'id': plan['branches'][0]['goals'][1]['id'], 'fields': {'offset_days': 21}}]}
    out = planning.apply_partial(plan, change, 60)
    assert (out['status'], out['applied'], out['refused'], out['note']) == ('applied', 1, 0, '')
    assert out['plan']['revision'] == planning.apply(plan, change, 60)['revision'] == 1


def test_a_stale_revision_is_refused_whole_and_an_empty_change_is_refused():
    plan = planning.prepare(MODEL_PLAN)
    once = planning.apply(plan, {'base_revision': 0, 'ops': [
        {'op': 'update', 'id': plan['branches'][0]['goals'][1]['id'], 'fields': {'offset_days': 21}}]}, 60)
    with pytest.raises(ValueError, match='changed since it was read'):
        planning.apply_partial(once, {'base_revision': 0, 'ops': [
            {'op': 'update', 'id': plan['branches'][0]['goals'][1]['id'], 'fields': {'offset_days': 30}}]}, 60)
    with pytest.raises(ValueError, match='at least one operation'):
        planning.apply_partial(plan, {'base_revision': 0, 'ops': []}, 60)


def test_a_malformed_item_is_refused_by_name_rather_than_crashing_the_change():
    plan = planning.prepare(MODEL_PLAN)
    out = planning.apply_partial(plan, {'base_revision': 0, 'ops': [
        'not an operation',
        {'op': 'nonsense'},
        {'op': 'update', 'id': plan['branches'][0]['goals'][1]['id'], 'fields': {'offset_days': 21}}]}, 60)
    assert out['status'] == 'partial' and out['applied'] == 1 and out['refused'] == 2
    assert out['items'][0]['op'] is None and 'must be an object' in out['items'][0]['reason']
    assert out['items'][1]['op'] == 'nonsense' and 'Unknown plan operation' in out['items'][1]['reason']
    planning.validate(out['plan'])


def test_an_item_that_mutates_and_then_raises_leaves_the_plan_as_it_stood(monkeypatch):
    """The isolation is a copy per item, not a promise: an item that writes and then fails must
    leave nothing of itself in the result. No operation in `_apply_one` today takes that path, so
    the guarantee is exercised through a patched one — the commit-time tell this guards against is
    a half-applied item quietly counting as applied."""
    plan = planning.prepare(MODEL_PLAN)
    real = planning._apply_one

    def leaky(target, op, seen, kinds, horizon):
        if op.get('op') == 'leaky':
            target['branches'][0]['goals'].append({'id': 'leak1', 'title': 'Leaked'})
            raise ValueError('half-written')
        return real(target, op, seen, kinds, horizon)

    monkeypatch.setattr(planning, '_apply_one', leaky)
    out = planning.apply_partial(plan, {'base_revision': 0, 'ops': [
        {'op': 'leaky'},
        {'op': 'update', 'id': plan['branches'][0]['goals'][1]['id'],
         'fields': {'offset_days': 21}}]}, 60)
    assert (out['status'], out['applied'], out['refused']) == ('partial', 1, 1)
    assert out['items'][0]['reason'] == 'half-written'
    assert planning.find(out['plan'], 'leak1') is None
    assert len(out['plan']['branches'][0]['goals']) == len(plan['branches'][0]['goals'])




@pytest.mark.parametrize('bad', [
    {'op': 'add_branch', 'branch': 'bad'},
    {'op': 'add_branch', 'branch': {'goals': 'bad'}},
    {'op': 'add_goals', 'parent': None, 'goals': 'bad'},
    {'op': 'update', 'id': None, 'fields': 'title'},
    {'op': 'update', 'id': None, 'fields': {'sources': 'notes/a.md'}},
])
def test_a_malformed_nested_shape_is_refused_as_its_own_item(bad):
    """A wrongly shaped branch, goal list or field map is that item's refusal, not an exception
    that escapes `apply_partial` and costs the valid items after it."""
    plan = planning.prepare(MODEL_PLAN)
    first = plan['branches'][0]['goals'][0]['id']
    bad = {**bad, **({'id': first} if 'id' in bad else {}),
           **({'parent': plan['branches'][0]['id']} if 'parent' in bad else {})}
    out = planning.apply_partial(plan, {'ops': [
        bad, {'op': 'update', 'id': first, 'fields': {'title': 'Good'}}]}, 60)
    assert (out['status'], out['applied'], out['refused']) == ('partial', 1, 1)
    assert out['items'][0]['status'] == 'refused' and out['items'][0]['reason']
    assert planning.find(out['plan'], first)[0]['title'] == 'Good'
    with pytest.raises(ValueError):
        planning.apply(plan, {'ops': [bad]}, 60)
