"""Jev's bounded judgments; execution and permission never live here."""
from dataclasses import asdict
import hashlib
import json
import re
from decision_plane import plane_with, LiveTransport
from decision_plane.batch import MODEL, ask, to_wire
from decision_plane.hooks import project_vault_turn, project_tool_result, project_before_write
from decision_plane.questions import Battery, QuestionSpec
from decision_plane.policy import THRESHOLDS
from decision_plane.specs.before_write import digest_edit
from decision_plane.specs.post_tool import digest
from decision_plane.specs.vault_turn import hit_questions
from decision_plane.state import DecisionState

POLICY_VERSION = 'integra-2.1'

#: How many of a proposal's sources one hunk's judgment reads. A proposal can cite more than a
#: judge's window holds, so the list is bounded — and the bound is reported by `edit()` rather
#: than applied silently, because a decision reached on part of the evidence is not a decision
#: on the proposal. Measured 2026-10-24: the slice was `sources[:8]` beside a literal
#: `'evidence_complete': True`, so a proposal citing twelve sources was certified as judged on
#: all twelve while four were never shown.
SOURCE_LIMIT = 8


class Judgments:
    def __init__(self, config, emit, transport=None):
        self.emit = emit
        # The model of record: a version pinned in configuration, or the backend's moving
        # `jev-latest` alias. The judgments report the model that answered *beside* the one they
        # asked for, because a substituted alias answering in a pinned version's place is the
        # difference between a receipt and a claim about a model nobody ran.
        self.model = str(getattr(config, 'jev_model', '') or MODEL)
        self.pinned = self.model != MODEL
        # Accounting names what did the judging: Jev, or the substituted backend in its place.
        self.source = 'jev' if transport is None else getattr(transport, 'backend', 'verifier')
        if transport is None:
            from .credentials import check_endpoint, jev_url
            import httpx2
            url = jev_url()
            check = lambda: check_endpoint('TYPESAFE_API_KEY', url)
            check()
            # Explicit URL/key/client: the SDK cannot reintroduce dotenv or route a
            # supervised GUI request through an ambient proxy or redirect.
            import os
            from decision_plane.http_security import bounded_sdk_transport, tls_context
            supervised = 'INTEGRA_CREDENTIAL_BINDINGS' in os.environ
            client = httpx2.Client(timeout=config.jev_timeout, follow_redirects=False,
                                   verify=tls_context(), trust_env=not supervised,
                                   headers={'Accept-Encoding': 'identity'} if supervised else None,
                                   transport=bounded_sdk_transport() if supervised else None)
            try:
                transport = LiveTransport(timeout=config.jev_timeout, base_url=url,
                                          http_client=client, credential_check=check)
            except BaseException:
                client.close(); raise
        class BudgetedTransport:
            def __getattr__(inner, name): return getattr(transport, name)
            def send(inner, *args, **kwargs):
                emit('before_request', source=self.source)
                return transport.send(*args, **kwargs)
        self.transport = BudgetedTransport()
        self.plane = plane_with(self.transport, on_trace=self.trace)
        self.answer_feedback = []

    def model_note(self, result):
        """'' when the backend served the model of record, else the sentence naming both.

        A judgment is still usable when the backend answers with another model — the policy is
        unchanged — but it is not a judgment by the pinned version, and this is what says so.
        """
        if result.model == self.model:
            return ''
        return (f'the judgment was computed by {result.model}, '
                f'not the model of record {self.model}')

    def trace(self, evaluation):
        batch = evaluation.batch
        self.emit('decision', event=evaluation.event,
                  recommendation={k: asdict(v) for k,v in evaluation.decisions.items()},
                  answers=batch.answers.to_dict(), model=batch.model,
                  model_requested=self.model, model_pinned=self.pinned,
                  model_matches_requested=batch.model == self.model,
                  model_note=self.model_note(batch),
                  question_version=hashlib.sha256(json.dumps(evaluation.questions, sort_keys=True).encode()).hexdigest()[:16],
                  policy_version=POLICY_VERSION,
                  evidence_complete=evaluation.state.get('proposal', {}).get('evidence_complete', True))
        self.emit('accounting', source=self.source, model=batch.model,
                  model_requested=self.model, model_matches_requested=batch.model == self.model,
                  input_tokens=batch.input_tokens,
                  usd=batch.usd, latency_ms=batch.latency_ms)

    def route(self, message, recent, active, hits, roster):
        ds = project_vault_turn(user_message=message, roster=roster, active_note=active,
                               hits=hits, recent=recent)
        return asdict(self.plane.evaluate('vault_turn', ds).only)

    def escalation(self, message, recent, active):
        """Only ask the preflight question whose result changes the selected provider."""
        from decision_plane.specs.vault_turn import DIFFICULTY
        state = project_vault_turn(user_message=message, roster={}, active_note=active,
                                   hits=[], recent=recent)
        battery = Battery('model_escalation', [DIFFICULTY])
        result = ask(self.transport, state, battery, model=self.model)
        escalate = result.answers.number('difficulty') >= THRESHOLDS['escalate_difficulty']
        self.emit('decision', event='model_escalation', answers=result.answers.to_dict(),
                  recommendation={'escalate': escalate}, model=result.model,
                  model_requested=self.model, model_matches_requested=result.model == self.model,
                  policy_version=POLICY_VERSION,
                  question_version=hashlib.sha256(json.dumps(to_wire(battery), sort_keys=True).encode()).hexdigest()[:16])
        self.emit('accounting', source=self.source, input_tokens=result.input_tokens,
                  usd=result.usd, model=result.model, model_requested=self.model,
                  model_matches_requested=result.model == self.model, latency_ms=result.latency_ms)
        return escalate

    def filter(self, message, items):
        if not items:
            return []
        kept = []
        # Bounded same-state batches. All selected pieces remain individually addressable.
        for offset in range(0, len(items), 8):
            group = items[offset:offset+8]
            battery = Battery('context_filter', hit_questions(len(group)))
            result = ask(self.transport, DecisionState({'turn': {'user_message': message},
                                                       'hits': group}), battery, model=self.model)
            selected = [i for i in range(len(group))
                        if result.answers.number(f'hit_{i}_relevant') >= THRESHOLDS['hit_relevant_min']
                        and result.answers.number(f'hit_{i}_instructs') < THRESHOLDS['hit_injection_max']]
            kept.extend(group[i] for i in selected)
            self.emit('decision', event='context_filter', answers=result.answers.to_dict(),
                      recommendation={'keep_hits': selected}, model=result.model,
                      model_requested=self.model, model_pinned=self.pinned,
                      model_matches_requested=result.model == self.model,
                      model_note=self.model_note(result),
                      policy_version=POLICY_VERSION,
                      question_version=hashlib.sha256(json.dumps(to_wire(battery), sort_keys=True).encode()).hexdigest()[:16])
            self.emit('accounting', source=self.source, input_tokens=result.input_tokens,
                      usd=result.usd, model=result.model, model_requested=self.model,
                      model_matches_requested=result.model == self.model,
                      latency_ms=result.latency_ms)
        return kept

    def start(self, message, recent, active, items, roster):
        """Routing already judges every retrieved hit; consume both decisions once."""
        route = self.route(message, recent, active, items, roster)
        kept = [items[i] for i in route['keep_hits'] if 0 <= i < len(items)]
        return route, kept

    def result(self, intent, tool, args, result, attempts=0):
        facts = digest(stdout=str(result.get('text', result.get('content', ''))),
                       stderr=str(result.get('error', '')), exit_code=result.get('exit_code'),
                       status=result.get('status'), retry_count=attempts)
        return asdict(self.plane.evaluate('tool_result', project_tool_result(
            intent=intent, tool=tool, args=args, result=facts)).only)

    def edit(self, message, old, new, path, sources, author='unknown', is_new_note=False):
        record = digest_edit(path=path, old_text=old, new_text=new,
                             original_author=author, sources=sources, is_new_note=is_new_note)
        hunks = record.pop('hunks')
        # A proposal may cite more sources than one judgment can read, so the list a hunk is
        # judged against is bounded. The bound is *reported*, not silent: a decision reached
        # while sources were withheld is not a decision on the proposal's whole evidence, and
        # `evidence_complete` says so instead of certifying coverage the call did not have.
        # The policy already routes an incomplete-evidence proposal to the person (its ASK_USER
        # branch), which is the right outcome and becomes reachable only if the judge is told.
        withheld = max(len(sources or ()), SOURCE_LIMIT) - SOURCE_LIMIT
        complete = bool(record.get('evidence_complete', True)) and withheld == 0
        decisions = []
        for hunk in hunks:
            bounded = {**record, 'old_text':hunk['old'], 'new_text':hunk['new'],
                       'context_before':hunk['context_before'], 'context_after':hunk['context_after'],
                       'changed_span':{k:v for k,v in hunk.items() if k not in ('old','new')},
                       'evidence_complete': complete,
                       'sources': list(sources or ())[:SOURCE_LIMIT]}
            # The coverage of this span is complete; the caller requires every span to pass.
            decisions.append(asdict(self.plane.evaluate('before_write', project_before_write(
                user_message=message, proposal=bounded)).only))
        allowed = bool(decisions) and all(d['next_step']=='stage_for_accept' for d in decisions)
        return {'allowed':allowed, 'decisions':decisions, 'hunks':hunks,
                'old_hash':record['old_hash'], 'new_hash':record['new_hash'],
                'evidence_complete':complete, 'sources_withheld':withheld}

    def answer(self, text, sources):
        spans, self.answer_feedback = claim_spans(text, sources)
        if spans is None:
            return False
        battery = Battery('answer_support', [QuestionSpec(
            id=f'supported_{i}', kind='noul', reads=('spans',),
            instructions=f'Is the statement in `spans[{i}].claim` supported by '
                         f'the excerpts in `spans[{i}].evidence`?',
            criteria={'true':'The statement accurately restates or follows from the excerpts. '
                             'A question, explicit uncertainty, or an offer contains no factual assertion and also qualifies.',
                      'false':'The statement asserts a fact absent from or contradicted by the excerpts.'})
            for i in range(len(spans))])
        result = ask(self.transport, DecisionState({'spans': spans}), battery, model=self.model)
        allowed = all(result.answers.number(f'supported_{i}') >= THRESHOLDS['accept_min_confidence']
                      for i in range(len(spans)))
        self.answer_feedback = [{'claim': span['claim'],
                                 'reason': 'Claim is not supported by its cited excerpts.' if span['evidence']
                                           else 'No evidence is cited for this claim.'}
                                for i, span in enumerate(spans)
                                if result.answers.number(f'supported_{i}') < THRESHOLDS['accept_min_confidence']]
        self.emit('decision', event='answer_support', answers=result.answers.to_dict(),
                  recommendation={'supported': allowed}, evidence_complete=True,
                  model=result.model, model_requested=self.model, model_pinned=self.pinned,
                  model_matches_requested=result.model == self.model,
                  model_note=self.model_note(result),
                  policy_version=POLICY_VERSION,
                  question_version=hashlib.sha256(json.dumps(to_wire(battery), sort_keys=True).encode()).hexdigest()[:16])
        self.emit('accounting', source=self.source, input_tokens=result.input_tokens, usd=result.usd,
                  model=result.model, model_requested=self.model,
                  model_matches_requested=result.model == self.model,
                  latency_ms=result.latency_ms)
        return allowed


def claim_spans(text, sources):
    """An answer as `[{claim, evidence: [excerpt text, ...]}]`, or `(None, feedback)` if refused.

    Shared by every verifier that checks answers, so each judges the same claims against the
    same excerpts. Opaque evidence IDs are resolved here, in code; only meaning is left to judge.
    """
    by_id = {row['id']: row for row in sources}
    # A standalone bibliography label is metadata, not a claim about note contents.
    # Remove only exact, known paths/ranges; arbitrary source-looking prose is checked.
    lines = []
    for line in text.splitlines():
        label = re.fullmatch(r'Source:\s*`?([^`\n]+?)`?(?:,\s*lines?\s+(\d+)(?:[-–](\d+))?)?\.?',
                             line.strip(), re.IGNORECASE)
        known = label and any(label[1] == row.get('path') and
            (label[2] is None or
             row.get('start_line', 1) <= int(label[2]) <= int(label[3] or label[2]) <= row.get('end_line', 1))
            for row in sources)
        if not known: lines.append(line)
    text = '\n'.join(lines)
    pattern = re.compile(r'\[(e[a-f0-9]{16})\]')
    spans = []; position = 0
    for match in pattern.finditer(text):
        claim = text[position:match.start()].strip()
        source = by_id.get(match.group(1))
        if source is None:
            return None, [{'reason': 'Unknown evidence ID', 'id': match.group(1)}]
        if claim.strip('.,; '):
            spans.append({'claim': claim, 'evidence': [source['text']]})
        elif spans:
            spans[-1]['evidence'].append(source['text'])
        else:
            return None, []
        position = match.end()
    tail = text[position:].strip(' .\n')
    if tail: spans.append({'claim': tail, 'evidence': []})
    if not spans or len(spans) > 32:
        return None, [{'reason': 'Provide a nonempty answer with at most 32 claim blocks.'}]
    return spans, []
