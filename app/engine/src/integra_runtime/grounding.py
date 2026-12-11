"""Source-grounded checking for a generated plan.

A plan's structural checks (`planning.validate`) and the `sources` labels its goals carry say
nothing about whether a goal's *content* is in the material it was written from. Measured
2026-10-16 (W2.3b): a supplied history fixture says Russia mobilised to support Serbia, one
algorithm wrote "Serbia's mobilization" and the other "Austria-Hungary's mobilization of Serbia",
and both survived every structural and phrase check. This module adds one bounded check that reads
each goal's detail against the sources with the same local entailment model the verifier already
uses, and reports the goals it could **not** ground.

It is deliberately not a verifier, and nothing here may be read as one:

- The model is small (nli.py; ~92% on note-style claims), so its agreement is evidence, not proof.
- Every goal carries a `sources` label the model wrote; a label is a claim about provenance, not
  evidence for it, so the check ignores that field entirely and reads the source text.
- A shared phrase is not support either: `verifiers.verbatim` decides only the cases words can
  (a misquote, a figure the sources lack) and hands the rest to the model.
- The check is bounded (`limit`): goals past the bound are **unexamined**, which the report says in
  words rather than letting them read as checked.

So the report's strongest favourable status is `no_unsupported_found` — "the goals read did not
contradict the sources" — which is not the same as "the plan is right", and is never spelled
`verified`. What the caller does with the `unsupported` list (show it, repair the goal, leave it)
is the caller's decision; this module only refuses to hide it.
"""
from __future__ import annotations

from . import verifiers

#: How many goals one check reads against the sources. Each read is a model call (~10 ms), so the
#: bound keeps a check on a large plan inside a fraction of a second; it is reported, never silent.
DEFAULT_LIMIT = 16
#: P(entailment) at which the model is taken to have grounded a statement. This is the verifier's
#: own answer threshold (`verifiers.ACCEPT`); below it the honest reading is "the sources do not
#: say this", not "this is false".
GROUNDED = verifiers.ACCEPT

STATUSES = ('unchecked', 'unresolved', 'no_unsupported_found')

_MODEL = None
_RESOLVED = False


def _model():
    """The local entailment model, loaded once per process, or None when it is not available."""
    global _MODEL, _RESOLVED
    if not _RESOLVED:
        _RESOLVED = True
        try:
            from . import nli
            _MODEL = nli.Entailment() if nli.ready() else None
        except Exception:
            _MODEL = None
    return _MODEL


def default_judge():
    """`judge(claim, excerpt) -> p` backed by the local entailment model, or None if unavailable.

    Loaded once per process and shared, as `LocalJudgments` shares its model. A development engine
    with no bundled copy, or an interpreter without numpy/sentencepiece, gets None — and the check
    then reports `unchecked` rather than pretending it looked.
    """
    model = _model()
    return (lambda claim, excerpt: model.p_supported(excerpt, claim)) if model is not None else None


def goal_nodes(plan):
    """Every goal node, depth-first, branches excluded. Local so this module does not import planning."""
    out = []

    def visit(children):
        for node in children or []:
            if isinstance(node, dict):
                out.append(node)
                visit(node.get('children'))

    for branch in plan.get('branches') or []:
        if isinstance(branch, dict):
            visit(branch.get('goals'))
    return out


#: How many characters of source text one check hands the entailment model at most. A character
#: count is only a starting point: the real budget is in the model's own pieces (below), because a
#: character count silently assumes a text/token ratio. Measured 2026-10-17 (gate
#: `review-20261017T103932Z.md`, blocking): prose runs ~5.0 characters per piece, so a 1,900-character
#: cap looked like ~380 pieces — but `'x ' * 450` runs ~2, and the same cap became 900 pieces, of
#: which the model kept 504 and the third source not at all, while the report said every source was
#: read whole.
MAX_EXCERPT_CHARS = 1900
#: Pieces kept free in the model's window for the goal's claim, so the excerpt is what is trimmed
#: rather than the claim. A claim of up to this many pieces leaves the excerpt intact; a longer one
#: is trimmed by `nli.Entailment.encode` itself, which is its own documented behaviour and not
#: something this module can promise away.
CLAIM_RESERVE = 96
#: Pieces one goal claim may occupy. A claim longer than this is read as its opening words and the
#: report says so — because the encoder trims **both** sides, and a long claim silently evicted the
#: tail of the excerpt while provenance still said the source had been read. Measured 2026-10-17
#: (gate `review-20261017T104521Z.md`, blocking): a 300-word claim beside a 343-piece excerpt left
#: 254 of the excerpt's pieces, and the third source was gone from the model's view.
CLAIM_PIECES = CLAIM_RESERVE
#: The same bound in characters, for a check with no tokenizer to measure in pieces.
CLAIM_CHARS = 400
PATH_CHARS = 400
REVISION_CHARS = 100


def window_pieces():
    """Pieces the excerpt may occupy: the model's window less its specials and the claim reserve."""
    from . import nli
    return nli.MAX_TOKENS - 3 - CLAIM_RESERVE


def default_pieces():
    """A piece counter over the tokenizer the judge reads through, or None when there is no model.

    The same `nli.Entailment` instance the judge uses — a second one would load the weights twice.
    None is a fact to report, not a licence to assume the text fitted.
    """
    model = _model()
    return (lambda text: len(model._pieces(text))) if model is not None else None


def read_sources(sources, cap=MAX_EXCERPT_CHARS, pieces=None):
    """The text one check reads, and one provenance entry per source supplied.

    Two mechanisms, because one was not enough. **Allocation:** each source contributes in
    proportion to its own length, over a floor of half the budget shared equally — so a long source
    cannot push a short one out of the excerpt entirely (measured 2026-10-17: 10,000 characters
    beside one character gave the short one a zero-length slice, which the report then called "no
    text"). **Fit:** when a piece counter is given, the character cap is shrunk until the joined
    excerpt itself is inside the model's window less the claim reserve, because characters per piece
    vary with the text and a character cap computed on prose is not a window guarantee.
    """
    excerpt, provenance = _allocate(sources, cap)
    if pieces is None or not excerpt:
        return excerpt, provenance
    window = window_pieces()
    for _ in range(4):
        got = pieces(excerpt)
        if got <= window:
            break
        cap = max(200, int(cap * window / got * 0.9))
        excerpt, provenance = _allocate(sources, cap)
    return excerpt, provenance


def _allocate(sources, cap):
    """Split `cap` characters between the sources supplied, and say what each one contributed."""
    given = [(i, s) for i, s in enumerate(sources) if isinstance(s, dict)]
    texts = {i: (s['text'] if isinstance(s.get('text'), str) else '') for i, s in given}
    budget = max(1, cap - max(0, len(given) - 1))     # one separator between two sources
    live = [i for i in texts if texts[i].strip()]
    total = sum(len(texts[i]) for i in live)
    floor = max(1, budget // (2 * len(live))) if live else 0
    spare = max(0, budget - floor * len(live))
    parts, provenance = [], []
    for i, s in given:
        text = texts[i]
        extra = int(spare * len(text) / total) if total and spare else 0
        keep = min(len(text), floor + extra) if text.strip() else 0
        piece = text[:keep]
        read = len(piece) if piece.strip() else 0
        if read:
            parts.append(piece)
        provenance.append({'index': i, 'name': _text(s.get('name')) or f'Source {i + 1}',
                           'path': _text(s.get('path'))[:PATH_CHARS],
                           'revision': _text(s.get('revision'))[:REVISION_CHARS],
                           'supplied': len(text), 'read': read,
                           'empty': not text.strip(), 'truncated': read < len(text)})
    return ' '.join(parts), provenance


def check(plan, sources, judge=None, limit=DEFAULT_LIMIT, pieces=None):
    """Ground each goal's detail against `sources`; return a report, never a verdict.

    `judge(claim, excerpt)` returns P(the excerpt entails the claim) in [0, 1], or None when it
    cannot say. None (the default) resolves to the local model, and to no judge at all when the
    model is not available.

    The report says **what it read**: one `provenance` entry per source supplied, carrying the path
    and revision the host gave it, how much text it supplied and how much of that reached the
    excerpt. A source cut to fit the model's window is reported as cut, so a favourable status is
    never a claim about text the model did not see.
    """
    if judge is None:
        judge = default_judge()
        pieces = pieces or default_pieces()
    excerpt, provenance = read_sources(sources or [], pieces=pieces)
    nodes = goal_nodes(plan)
    report = {'judge': 'local-entailment' if judge is not None else None,
              'sources': sum(1 for p in provenance if p['read']),
              'supplied': len(provenance), 'provenance': provenance,
              'excerpt_chars': len(excerpt),
              'excerpt_pieces': pieces(excerpt) if (pieces and excerpt) else None,
              'window_pieces': window_pieces(),
              'goals': len(nodes), 'checked': 0,
              'unreadable': 0, 'past_bound': 0, 'claims_cut': 0,
              'status': 'unchecked', 'unsupported': [], 'note': '',
              'bound': limit}
    if judge is None:
        report['note'] = ('No local entailment model is available, so the goals were not read '
                          'against the sources. This is not a pass.')
        return report
    if not excerpt:
        empty = [p for p in provenance if p['empty']]
        report['note'] = (
            'No source material was given, so the goals were not read against anything.'
            if not provenance else
            'Every source given carried no text, so the goals were not read against anything. '
            'This is not a pass.'
            if len(empty) == len(provenance) else
            f'{len(provenance)} source(s) were given, and none of their text reached the excerpt '
            f'({len(empty)} carried no text and the rest were split out of it). This is not a pass.')
        return report
    checked = 0
    claims_cut = 0   # claims read as their opening words, because they outran the window
    unreadable = 0   # a goal with no detail text to read is skipped, not judged
    attempted = 0    # how many goals the walk reached before the bound stopped it
    for node in nodes:
        if checked >= limit:
            break
        attempted += 1
        detail = node.get('detail')
        if not isinstance(detail, str) or not detail.strip():
            unreadable += 1
            continue
        checked += 1
        reason, cut = _ungrounded(detail, excerpt, judge, pieces)
        claims_cut += 1 if cut else 0
        if reason:
            report['unsupported'].append({'id': node.get('id'), 'title': _text(node.get('title')),
                                          'reason': reason})
    report['checked'] = checked
    report['claims_cut'] = claims_cut
    report['unreadable'] = unreadable
    report['past_bound'] = len(nodes) - attempted
    # A goal nothing was read from cannot leave a favourable status behind it: reading nothing is
    # not a pass, and `no_unsupported_found` over `checked: 0` says the opposite. Measured
    # 2026-10-17 (gate review-20261017T035854Z.md, blocking) — an all-detail-less plan returned
    # `checked: 0, status: no_unsupported_found` and blamed the bound.
    report['status'] = ('unchecked' if checked == 0 else
                        'unresolved' if report['unsupported'] else 'no_unsupported_found')
    report['note'] = _note(report)
    return report


def bounded_claim(claim, pieces=None):
    """The opening of `claim` that fits the claim's share of the model's window.

    With a piece counter, the largest prefix inside `CLAIM_PIECES` is found by bisection (the
    counter is the model's own tokenizer, so this is the model's own measure); without one, a
    character bound stands in and the report says the fit was not measured.
    """
    if pieces is None:
        return claim[:CLAIM_CHARS]
    if pieces(claim) <= CLAIM_PIECES:
        return claim
    low, high = 0, len(claim)
    while low < high:
        mid = (low + high + 1) // 2
        if pieces(claim[:mid]) <= CLAIM_PIECES:
            low = mid
        else:
            high = mid - 1
    return claim[:low]


def _ungrounded(detail, excerpt, judge, pieces=None):
    """Why the sources do not ground this detail, or '' when they do (as far as words and model go).

    Each claim is bounded before it reaches the model (`claim()`), so the excerpt the check built is
    the excerpt the model reads: the encoder trims the longer side, and an unbounded claim would
    evict source text that the report had already said was read.
    """
    cut = False
    for original in verifiers.statements(detail) or [detail]:
        claim = bounded_claim(original, pieces)
        cut = claim is not original
        decided = verifiers.verbatim(claim, excerpt)
        if decided is not None:
            if decided < GROUNDED:
                return 'the sources do not contain this: ' + claim[:160], cut
            continue
        score = judge(claim, excerpt)
        if score is None or score < GROUNDED:
            return 'the sources do not support this: ' + claim[:160], cut
    return '', cut


def _note(report):
    tail = _unexamined(report) + _scope(report) + _claims(report)
    if report['status'] == 'unchecked':
        return ('No goal was read against the sources, so nothing was examined. This is not a pass.'
                + tail)
    if report['status'] == 'unresolved':
        return (f'{len(report["unsupported"])} of {report["checked"]} goals read were not grounded '
                f'in the sources — a question to answer, not a rejection.' + tail)
    return (f'All {report["checked"]} goals read were found consistent with the sources; this is not '
            f'a claim that the plan is correct.' + tail)


def _claims(report):
    """Claims that were read as their opening words, said once so nothing reads as fully judged."""
    cut = report.get('claims_cut') or 0
    if not cut:
        return ''
    return (f' {cut} goal claim{"" if cut == 1 else "s"} were longer than the model\'s window and '
            f'were read as their opening words.')


def _scope(report):
    """What the reading covered of the material supplied, and whether it is tied to a version.

    A source cut to the model's window is a fact about the check's own reach, and a source with no
    revision cannot be tied to the version it was written from — the two halves increment 6's
    "source revision provenance" names. Both are stated here rather than left for a reader to infer
    from a favourable status. Three different reasons a source's text is not fully in the reading
    are kept apart: it carried no text, it had no room, or it was cut — the third only says "cut"
    when something was actually read.
    """
    provenance = report.get('provenance') or []
    parts = []
    name = lambda p: p['name'] if len(p['name']) <= 40 else p['name'][:39] + '…'
    listed = lambda rows: ', '.join(name(p) for p in rows[:3]) + (' …' if len(rows) > 3 else '')
    cut = [p for p in provenance if p['truncated'] and p['read']]
    if cut:
        parts.append(f'{len(cut)} of {len(provenance)} sources were read in part, to fit the '
                     f'model\'s window ({listed(cut)})')
    omitted = [p for p in provenance if not p['read'] and not p['empty']]
    if omitted:
        parts.append(f'{len(omitted)} source(s) had no room in the excerpt and were not read '
                     f'({listed(omitted)})')
    empty = [p for p in provenance if p['empty']]
    if empty:
        parts.append(f'{len(empty)} source(s) carried no text ({listed(empty)})')
    if (cut or omitted) and report.get('excerpt_pieces') is None:
        parts.append('how much of it the model could see was not measured, because no tokenizer '
                     'was available')
    untied = [p for p in provenance if not p['revision']]
    if untied:
        parts.append(f'{len(untied)} of {len(provenance)} sources carried no revision, so their '
                     f'part of this reading is not tied to a version ({listed(untied)})')
    return (' ' + '; '.join(parts) + '.') if parts else ''


def _unexamined(report):
    """What the walk did not read, with the two causes named apart.

    A goal that carries no detail text and a goal the bound cut off are different facts about why
    the check is incomplete; the earlier note reported the first as the second.
    """
    parts = []
    if report['unreadable']:
        parts.append(f'{report["unreadable"]} goal(s) with no text to read')
    if report['past_bound']:
        parts.append(f'{report["past_bound"]} goal(s) past the {report["bound"]}-goal bound')
    return (' ' + ' and '.join(parts) + ' were not examined.') if parts else ''


def _text(value):
    return value if isinstance(value, str) else ''
