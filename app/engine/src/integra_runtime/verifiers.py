"""Who checks the assistant's work. Jev is one choice, not a requirement.

The engine asks a verifier five things: which retrieved notes are worth using, whether a
request needs escalating or clarifying, what to do after a tool fails, whether an edit may be
staged, and whether an answer is supported by what it cites. Three verifiers answer them:

* **jev** — the TypeSafe model every threshold in `decision_plane.policy` was fitted on.
* **model** — the same questions put to any OpenAI-compatible endpoint: a small local model
  (Ollama, LM Studio, MLX) or a hosted one. It goes through the same answer validation as
  Jev and declares itself `unmeasured`, because the thresholds were not fitted on it.
* **rules** — no model and no key: fixed checks, the way a conventional agent harness runs.
  It cannot judge meaning, so it never claims to have: it keeps every retrieved note, lets
  the reasoning model see tool errors and try again, refuses only edits no request plausibly
  wants silently, and reports answers as unverified rather than supported.
* **local** — rules, plus a small built-in entailment model (nli.py, ~72 MB, shipped with the engine)
  for the question rules cannot answer: is each cited claim supported by what it cites?
  No key, no network after the download, ~25 ms a claim.

`auto`, the default, is Jev when its key is available, else the local model once it has been
downloaded, else rules — so a person with no Jev key still has a working assistant, and one
with a key keeps what they had.
"""
import os
import re

from decision_plane.policy import THRESHOLDS

from .credentials import CredentialError, check_endpoint
from .evidence import content_hash
from .judgments import Judgments, claim_spans
from .screening import Screen, WITHHELD

JEV_KEY = 'TYPESAFE_API_KEY'


class RulesJudgments:
    """The conventional-harness fallback. Same contract as `Judgments`, no model behind it."""

    screen = Screen()      # rules only; the local verifier swaps in rules + its model head

    def __init__(self, config, emit):
        self.config, self.emit = config, emit
        self.answer_feedback = []

    def filter(self, message, items):
        # Retrieval already ranked these, so relevance is not re-judged. A note carrying
        # instructions aimed at the assistant is held back before the model reads it
        # (screening.py); everything else still reaches it only as untrusted data.
        kept, withheld = [], {}
        for item in items:
            text, n = self.screen.clean(str(item.get('text', '')))
            if n:
                withheld[item['id']] = n
                if not text.replace(WITHHELD, '').strip():
                    continue                     # nothing left once the instructions are removed
                item = {**item, 'text': text}
            kept.append(item)
        if withheld:
            self.emit('decision', event='context_filter', verifier=self.name,
                      recommendation={'paragraphs_withheld': withheld})
        self.screen.save()
        return kept

    name = 'rules'

    def route(self, message, recent, active, hits, roster):
        return {'escalate': False, 'needs_clarification': False, 'requires_person': False,
                'keep_hits': list(range(len(hits))), 'verifier': self.name}

    def escalation(self, message, recent, active):
        return False

    def start(self, message, recent, active, items, roster):
        kept = self.filter(message, items)
        route = self.route(message, recent, active, items, roster)
        ids = {item['id'] for item in kept}
        route['keep_hits'] = [i for i, item in enumerate(items) if item['id'] in ids]
        return route, kept

    triage_model = None      # the local verifier lends its model to the triage head

    def result(self, intent, tool, args, result, attempts=0):
        failed = bool(result.get('error')) or result.get('exit_code') not in (None, 0)
        if not failed:
            return {'action': 'accept', 'verifier': self.name}
        # The same failing call repeated gives up, whatever the error; the engine's recovery
        # budget ends any other loop.
        if attempts >= self.config.max_same_retries:
            return {'action': 'abort', 'verifier': self.name, 'reason': 'The same call kept failing.'}
        from .triage import RECOVERY, kind_of
        text = f"{result.get('error') or ''}\n{result.get('text') or result.get('content') or ''}"
        kind = kind_of(text, result.get('exit_code', 1), self.triage_model)
        return {'action': RECOVERY[kind], 'failure_class': kind, 'verifier': self.name}

    def edit(self, message, old, new, path, sources, author='unknown', is_new_note=False):
        # Emptying an existing note is the one edit refused outright: no reading of a request
        # makes it safe to stage without a model to check the request asked for it.
        emptied = bool(old.strip()) and not new.strip()
        from decision_plane.edit_evidence import edit_evidence
        try:                     # the changed sections, so the review card shows a diff, not two whole notes
            hunks = edit_evidence(old, new)['hunks']
        except Exception:
            hunks = []
        return {'allowed': not emptied, 'verifier': 'rules', 'hunks': hunks,
                'decisions': [{'verifier': 'rules', 'reason': 'Would empty an existing note' if emptied
                               else 'Not judged by a model; review the change'}],
                'old_hash': content_hash(old), 'new_hash': content_hash(new), 'evidence_complete': True}

    def answer(self, text, sources):
        # Unknown evidence IDs are refused by the engine before this runs. Whether the cited
        # notes support the claims needs a model, so it is recorded as unverified.
        self.answer_feedback = []
        self.emit('decision', event='answer_support', verifier='rules',
                  recommendation={'supported': None, 'reason': 'No verifier model; citations checked only'})
        return True


# --- what the local model is asked -------------------------------------------------------------
# An entailment model reads "Here is what the notes say: Ben handles distribution" as a claim
# about what was said, and rejects it (0.07, against 0.99 for the bare fact). So a cited passage
# is reduced to its factual sentences first — attribution and pleasantries removed — and every
# one of them must be supported. Nothing is added; only framing is taken away.

_LEAD = re.compile(r"""^(?:
    (?:sure|yes|ok(?:ay)?|certainly|of\ course|great\ question|good\ question)[!,.]?\s+
  | (?:according\ to|based\ on|from|per|in)\s+(?:your|the|my|these|those)\b[^,:.;]{0,50}[,:]\s*
  | (?:your|the|these|those|this|that|its)\s+(?:notes?|vault|documents?|files?|records?|minutes|template|texts?|
      articles?|excerpts?|sources?|pages?|guidance|comments?|introduction|passages?|sections?)\b[^,:.;]{0,40}?
      \b(?:says?|shows?|mentions?|states?|notes?|indicates?|records?|reads?|explains?)\b(?:\s+that)?[,:]?\s*
  | (?:corrected|revised|updated|re-?cited[^:]{0,40}|in\ short|in\ brief|to\ summari[sz]e|answer)\s*:\s*
  | here(?:'s|\s+is|\s+are|\s+is\s+what)\b[^:]{0,60}:\s*
  | (?:i\ found|it\ looks\ like|it\ seems)\b(?:\s+that)?[,:]?\s*
)""", re.IGNORECASE | re.VERBOSE)
_FRAMING = re.compile(r"""^(?:
    (?:good|great|interesting)\ question
  | (?:your|the|these|those)\s+(?:notes?|vault|documents?|files?)\s+(?:covers?|has|have|contains?|includes?|mentions?|discuss(?:es)?|touches?\ on)\s+(?:this|that|it|these|those)\b
  | (?:hope\ this\ helps|let\ me\ know|feel\ free|i\ found\ this|here(?:'s|\s+is)\ what\ i\ found)
)[^.!?]*[.!?]?$""", re.IGNORECASE | re.VERBOSE)
_SENTENCE = re.compile(r'(?<=[.!?;])\s+(?=[A-Z0-9"“(])')


#: A quotation in a claim: straight or curly double quotes around at least a few words.
#: Paired in order — straight quotes with straight, curly open with curly close — and only then
#: filtered by length, so a short quotation cannot shift which marks open and which close.
_QUOTE = re.compile(r'"([^"]*)"|\u201c([^\u201c\u201d]*)\u201d')
_quoted = lambda m: m.group(1) if m.group(1) is not None else m.group(2)
#: Words that only say where something is written, not what: what is left of a claim once its
#: verbatim quotations are removed may be made of these alone.
_META = {'note', 'notes', 'template', 'text', 'texts', 'article', 'document', 'excerpt', 'source', 'page', 'guidance',
         'comment', 'comments', 'introduction', 'passage', 'section', 'heading', 'headed', 'line', 'lines', 'entry',
         'reads', 'read', 'says', 'say', 'said', 'states', 'stated', 'writes', 'written', 'puts', 'gives', 'lists',
         'describes', 'calls', 'quoted', 'quote', 'verbatim', 'exactly', 'placeholder', 'property', 'its', 'above',
         'below', 'under', 'opens', 'begins', 'ends', 'first', 'body', 'title', 'frontmatter', 'field', 'value',
         'whose', 'which', 'where', 'while', 'whereas', 'both', 'also', 'contains', 'has', 'carries'}


_NEGATION = {'not', 'no', 'never', 'none', 'nor', 'cannot', "n't", 'without'}
_NEGATED = re.compile(r"\b(not|no|never|none|nor|cannot|without)\b|n't\b", re.I)


_MARKS = str.maketrans({**{c: '-' for c in '\u2010\u2011\u2012\u2013\u2014\u2015\u2212'},
                        **{c: None for c in '"\'\u2018\u2019\u201a\u201b\u201c\u201d\u201e\u201f\u00ab\u00bb*_`'},
                        '\u00a0': ' ', '\u202f': ' '})


#: The condensed premise: about 350 of the model's 512 tokens, leaving room for the claim.
CONDENSED_CHARS = 1500
#: How sure the model must be, by what it read the claim against (see LocalJudgments.support).
#: Chosen to minimise false acceptances while confirming at least as many true claims as the
#: unchunked check did: on the tuning set, 1/120 false (unchunked 4) and 42/113 true (unchunked 38).
PREMISE_THRESHOLDS = {'condensed': 0.60, 'chunk': 0.95, 'single': 0.95}
ACCEPT = 0.60


def _norm(text):
    """Text as compared for a verbatim match. What differs between a note's source and a faithful
    quotation of it is ignored: typography (quotes, apostrophes, dashes, emphasis), line-leading
    marks (comment #, headings, quote >, list bullets), and spacing around punctuation."""
    text = re.sub(r'(?m)^[ \t]*(?:#+|>+|%%|[-*+]|\d+[.)])[ \t]+', '', text.translate(_MARKS))
    text = re.sub(r'\s+([,.;:!?)\]])', r'\1', ' '.join(text.casefold().split()))
    return re.sub(r'([(\[])\s+', r'\1', text)


def verbatim(claim, evidence):
    """1.0 or 0.0 when a claim can be decided by its words alone, else None.

    A quotation the source does not contain is a misquote. A claim whose quotations are all in the
    source, and whose other words only say where they are written, is supported. So is a claim that
    is itself a sentence of the source — matched from a sentence start, so that "it is not true
    that X" does not vouch for X. Anything else is for the entailment model."""
    hay = _norm(evidence)
    if _numbers(claim) - _numbers(evidence):
        return 0.0                           # a figure the source does not contain
    def found(quote):
        # an elided quotation ("a … b") is its pieces, in order
        at = 0
        for piece in re.split(r'\s*(?:\.\.\.|\u2026|\[\.\.\.\])\s*', quote):
            piece = _norm(piece).strip(' .,;:-')
            if len(piece.split()) < 2:
                continue
            m = re.compile(r'(?<![\w])' + re.escape(piece) + r'(?![\w])').search(hay, at)
            if not m:
                return False
            at = m.end()
        return True
    # quotations of the text — not a quoted file name or path, which names where the text is
    quotes = [q for q in map(_quoted, _QUOTE.finditer(claim)) if len(q.split()) >= 3
              and '/' not in q and not re.search(r'\.(?:md|markdown|txt|pdf|png|jpe?g)\b', q, re.I)] if _balanced(claim) else []
    if quotes:
        if not all(found(q) for q in quotes):
            return 0.0
        remainder = _QUOTE.sub(' ', claim)
        rest = _words(remainder) - _META
        if len(rest - _words(evidence)) == 0 and len(rest) <= 3:
            return 1.0
        # what the sentence adds around its quotations, when that is also the source's own words
        tail = re.sub(r'^[\s,;:]*(?:and|but|also|then)?\s*(?:it\s+)?(?:says?|states?|adds?|reads?|notes?)?\s*(?:to|that)?\s*',
                      '', claim[[m.end() for m in _QUOTE.finditer(claim)][-1]:].strip(), flags=re.I)
        tail = _norm(tail).strip(' .,;:')
        if len(tail.split()) >= 4 and len(rest) <= 12 and re.search(r'(?<![\w])' + re.escape(tail) + r'(?![\w])', hay):
            return 1.0
    core = _norm(claim).strip(' .')
    if len(core.split()) >= 6 and re.search(r'(?:^|[.!?:;]\s)' + re.escape(core) + r'(?![\w])', hay):
        return 1.0
    # Nearly a sentence of the source, with its negation flipped: the one change a small
    # entailment model most often misses.
    words = _words(claim) - _NEGATION
    if len(words) >= 5:
        near = max(_SENTENCE.split(evidence), key=lambda s: len(words & _words(s)))
        # only when the sentence is about as long as the claim: in a long sentence the negation is
        # usually another clause ("… a speech by K, and it will not be unwelcome to readers")
        if (len(words & _words(near)) >= 0.8 * len(words) and len(_words(near)) <= 1.5 * len(words)
                and bool(_NEGATED.search(claim)) != bool(_NEGATED.search(near))):
            return 0.0
    return None


def statements(passage):
    """The factual sentences of a cited passage, with conversational framing removed."""
    out = []
    for sentence in _SENTENCE.split(passage.strip()):
        s = sentence.strip()
        while (stripped := _LEAD.sub('', s, count=1).strip()) != s:
            s = stripped
        if not s or _FRAMING.match(s) or s.endswith(('?', ':')) or len(s.split()) < 2:
            continue
        out.append(s)
    return out


# --- edits: no unsupported change ------------------------------------------------------------
# An edit is staged only if every change it makes is accounted for, sentence by sentence:
# a rewritten sentence by the request's own words, or — for a rewording request — by still
# being implied by the sentence it replaces; an added sentence by the request; a removed one by
# a request to remove it, or by its content reappearing (a move). Numbers never change unasked.

_UNIT = re.compile(r'(?<=[.!?])\s+|\n+')
_WORD = re.compile(r"[a-z0-9$%£€']+(?:[.,][0-9]+)*")
_STOP = set('a an the and or but of to in on at for with by from as is are was were be been it its this that '
            'these those there their they he she we you i his her our your my me us them which who whom what '
            'when where how if then than so such not no do does did has have had will would can could should '
            'may might must also just only very more most some any each every all both into over under about '
            'up out off again once here too s'.split())
_REWORD = re.compile(r'\b(paraphras|rephras|reword|rewrit|clarif|clearer|simplif|simpler|fix|correct|grammar|'
                     r'spelling|typo|tidy|polish|improv|neutral|concise|shorten|formal|tone|edit|proofread)', re.I)
#: A request for new text: what is added cannot come from the request's words, so it must come
#: from the sources (a summary of the note, a line drawn from another note).
_COMPOSE = re.compile(r'\b(fill(ing)? in|write|writ|add|draft|summar|describe|compose|insert|append|complete|'
                      r'blurb|caption|abstract)', re.I)
_FIELD = re.compile(r'^\s*([\w-]+:\s+|[-*+]\s+|#+\s+|\d+\.\s+)')   # a property name, list marker or heading mark
_REMOVE = re.compile(r'\b(delet|remov|cut|drop|shorten|trim|condens|move|merg|replac|renam|rewrit|consolidat|'
                     r'restructur|reorgani|split)', re.I)


def _units(text):
    return [u.strip() for u in _UNIT.split(text or '') if u.strip()]


def _words(text):
    return {w for w in _WORD.findall(text.lower()) if w not in _STOP}


def _numbers(text):
    # "1,180." at the end of a sentence is 1180; so is "1180" — punctuation is not part of the number
    return {n.replace(',', '') for n in re.findall(r'\d+(?:[,.:]\d+)*', text)}


# --- answers, as the local model reads them ------------------------------------------------------
# Whole sentences, each with everything it cites: splitting at citation markers left fragments
# ("and handles distribution") no entailment model can judge. Statements that something is *not*
# recorded are not judged — entailment cannot confirm an absence, and the engine's own
# instructions ask the assistant to say so when a note leaves something open.

_CITE = re.compile(r'\[(e[a-f0-9]{16})\]')
_ABSENCE = re.compile(r"\b(not (recorded|stated|mentioned|specified|given|listed|included|clear|known|said|say)|"
                      r"no (mention|record|information|details?|list|date|evidence)|does(n't| not) (say|mention|specify|"
                      r"state|record|list|give|appear)|(is|are)n't (recorded|stated|mentioned|specified|listed)|unknown|"
                      r"unrecorded|undecided|not in the (notes?|excerpts?|evidence)|nothing (in|about))\b", re.I)


def _balanced(text):
    return text.count('"') % 2 == 0 and text.count('\u201c') == text.count('\u201d')


def _sentences(text):
    """An answer's sentences. A sentence ends before a capital, quotation mark or bracket — not at
    "No. 10" or "e.g. the" — and never inside an open quotation."""
    out = []
    for line in text.split('\n'):
        pending = ''
        for piece in re.split(r'(?<=[.!?])\s+(?=[A-Z0-9"\u201c(\[*_\-\u2022])', line):
            pending = f'{pending} {piece}' if pending else piece
            if _balanced(pending) and not re.search(r'\b(?:No|Nos|Vol|vol|pp?|ch|cf|ed|eds|fig|Mr|Mrs|Ms|Dr|St)\.$', pending):
                out.append(pending); pending = ''
        if pending:
            out.append(pending)
    return [s for s in out if s.strip()]


def answer_claims(text, sources):
    """`[(claim, [evidence text])]` for each cited sentence, or `(None, feedback)` if refused."""
    spans, feedback = claim_spans(text, sources)          # ID resolution and shape checks, shared
    if spans is None:
        return None, feedback
    by_id = {row['id']: row['text'] for row in sources}
    path_of = {row['id']: row.get('path') for row in sources}
    claims = []
    # "A claim. [e…]" cites the sentence before it: move such citations inside it before splitting,
    # or the sentence would go unjudged and its citation would judge nothing.
    text = re.sub(r'([.!?])((?:[ \t]*\[e[a-f0-9]{16}\])+)', r'\2\1', text)
    for sentence in _sentences(text):
        ids = [i for i in dict.fromkeys(_CITE.findall(sentence)) if i in by_id]
        claim = _CITE.sub('', sentence)
        claim = re.sub(r'\(?(?:e\.g\.,?\s*)?\be[a-f0-9]{16}\b\)?', '', claim)   # an id named in prose is a reference, not a fact
        claim = re.sub(r'^\s*([-*+•]|\d+[.)])\s+', '', claim)
        claim = re.sub(r'[*_`]{1,3}', '', claim)
        claim = re.sub(r'\s+([.,;:!?])', r'\1', re.sub(r'\s{2,}', ' ', claim)).strip(' ,;:')
        if ids and claim:
            # A citation names a note and a window of it; text from another window of the same
            # note that was read in this turn supports the claim just as well.
            paths = {path_of[i] for i in ids} - {None}
            others = [row['text'] for row in sources if row['id'] not in ids and row.get('path') in paths]
            claims.append((claim, [by_id[i] for i in ids] + others))
    return claims, []


class LocalJudgments(RulesJudgments):
    """Rules, with each cited claim checked by the local entailment model."""

    name = 'local'
    _model = _screen = None      # loaded once per engine process and shared by its sessions

    def __init__(self, config, emit, model=None):
        super().__init__(config, emit)
        if model is None:
            if LocalJudgments._model is None:
                from .nli import Entailment, data_dir
                LocalJudgments._model = Entailment()
                data_dir().mkdir(parents=True, exist_ok=True)      # the cache, never beside a bundled model
                LocalJudgments._screen = Screen(LocalJudgments._model, data_dir() / 'screened.json')
            model, self.screen = LocalJudgments._model, LocalJudgments._screen
        else:
            self.screen = Screen(model) if hasattr(model, 'encode_one') else Screen()
        self.model = model
        self.triage_model = model if hasattr(model, 'encode_one') else None

    def edit(self, message, old, new, path, sources, author='unknown', is_new_note=False):
        base = super().edit(message, old, new, path, sources, author, is_new_note)
        if not base['allowed'] or is_new_note or not old.strip():
            return base
        reasons = self.unsupported_changes(message, old, new, [old, *(s.get('text', '') for s in sources or [])])
        return {**base, 'allowed': not reasons, 'verifier': 'local',
                'decisions': [{'verifier': 'local', 'reason': r} for r in reasons]
                             or [{'verifier': 'local', 'reason': 'Every change is accounted for by the request'}]}

    def unsupported_changes(self, request, old, new, sources=()):
        """Why an edit goes beyond its request; empty when every change is accounted for."""
        from collections import Counter
        before, after = Counter(_units(old)), Counter(_units(new))
        removed, added = list((before - after).elements()), list((after - before).elements())
        asked, rewording, removing = _words(request), bool(_REWORD.search(request)), bool(_REMOVE.search(request))
        entails = lambda premise, claim: self.model.p_supported(premise, claim) >= 0.5
        composing, checks = bool(_COMPOSE.search(request)), [6]
        paragraphs = [p for s in sources for p in re.split(r'\n\s*\n', s) if len(p.split()) > 5]
        def grounded(text):
            # New text a request asked for, checked against the sources it would be drawn from: the
            # paragraphs sharing most words with it, at the answer threshold. Bounded per edit.
            if not composing or not paragraphs or checks[0] <= 0:
                return False
            checks[0] -= 1
            text = _FIELD.sub('', text); w = _words(text)
            best = sorted(paragraphs, key=lambda p: -len(w & _words(p)))[:4]
            p = self.support(text, best)
            return p is not None and p >= THRESHOLDS['accept_min_confidence']
        reasons, used = [], set()
        for a in added:
            wa = _words(a)
            pair = max(((len(wa & _words(r)) / max(len(wa | _words(r)), 1), i) for i, r in enumerate(removed)
                        if i not in used), default=(0, None))
            if pair[0] >= 0.3:                                   # a revision of an existing sentence
                used.add(pair[1]); r = removed[pair[1]]
                fresh = {w for w in wa - _words(r) if not re.search(r"\d", w)}   # numbers: the check above
                if (_numbers(a) - _numbers(r)) - _numbers(request):
                    reasons.append(f'Changes a number the request does not mention: {a[:80]}')
                elif fresh and not fresh <= asked and not (rewording and entails(r, a)):
                    reasons.append(f'Rewrites a sentence beyond the request: {a[:80]}')
            elif not (wa and len(wa & asked) >= 0.6 * len(wa)) and not entails(request, a) and not grounded(a):
                reasons.append(f'Adds something the request did not ask for: {a[:80]}')
        spoken = set().union(*map(_words, added)) if added else set()
        for i, r in enumerate(removed):
            if i in used:
                continue
            wr = _words(r)
            moved = wr and len(wr & spoken) >= 0.8 * len(wr)
            if not moved and not (removing and wr & asked):
                reasons.append(f'Removes something the request did not ask to remove: {r[:80]}')
        return reasons

    def support(self, passage, evidence):
        """P(supported) for a cited passage: its weakest factual sentence. What its words decide is
        decided first (`verbatim`); the rest is read by the model against chunks of the excerpt
        (see `premises`). A passage that is all framing has nothing to check."""
        claims = statements(passage)
        if not claims:
            return None
        if _ABSENCE.search(passage):
            # "The venue is not recorded" cannot be entailed by what a note does say, so the model
            # is not asked; but a quotation, a figure or a flipped sentence of the source still decides it.
            return verbatim(passage, ' '.join(evidence))
        text = ' '.join(evidence)
        sentences = list(dict.fromkeys(p for e in evidence for p in _SENTENCE.split(e) if len(p.split()) > 2))
        def premises(claim):
            # What the model reads the claim against, and how sure it must be of each. It reads 512
            # tokens at most, so a long excerpt is chunked: one condensed passage (the most relevant
            # sentences from anywhere in it, in their order) for a claim that draws on several
            # places; the three-sentence windows; the single sentences sharing most words with the
            # claim. A short excerpt is its own condensed passage. Thresholds: PREMISE_THRESHOLDS.
            words = _words(claim)
            overlap = [len(words & _words(p)) for p in sentences]
            order = sorted(range(len(sentences)), key=lambda i: -overlap[i])
            if len(text) <= CONDENSED_CHARS:
                condensed = [text]
            else:
                picked, size = [], 0
                for i in order:
                    if overlap[i] == 0 or size + len(sentences[i]) > CONDENSED_CHARS: continue
                    picked.append(i); size += len(sentences[i])
                condensed = [' '.join(sentences[i] for i in sorted(picked))] if len(picked) > 1 else []
            windows = sorted(range(max(len(sentences) - 2, 0)), key=lambda i: -sum(overlap[i:i + 3]))[:6]
            return ([(p, PREMISE_THRESHOLDS['condensed']) for p in condensed]
                    + [(' '.join(sentences[i:i + 3]), PREMISE_THRESHOLDS['chunk']) for i in windows]
                    + [(sentences[i], PREMISE_THRESHOLDS['single']) for i in order[:4]])
        joined = ' '.join(evidence)
        whole = verbatim(passage, joined)      # quotations are checked across sentence breaks too
        if whole == 0.0 or (whole == 1.0 and len(claims) == 1):
            return whole
        def score(claim):
            decided = verbatim(claim, joined)
            if decided is not None:
                return decided
            unquoted = _QUOTE.sub(_quoted, claim)     # the model reads quotation marks poorly
            # Each premise's score shifted so its kind's threshold lands on the shared 0.60; the
            # first premise to clear it settles the claim.
            best = 0.0
            for premise, needed in dict.fromkeys(premises(claim)):
                shifted = self.model.p_supported(premise, unquoted) - (needed - ACCEPT)
                best = max(best, shifted)
                if best >= ACCEPT:
                    break
            return min(max(best, 0.0), 1.0)
        return min(score(claim) for claim in claims)

    def answer(self, text, sources):
        claims, self.answer_feedback = answer_claims(text, sources)
        if claims is None:
            return False
        # Uncited text (framing, questions, offers) is not judged, as under rules: a small
        # entailment model cannot tell harmless framing from an unsupported fact.
        scores = [self.support(claim, evidence) for claim, evidence in claims]
        failed = [claim for claim, p in zip(claims, scores) if p is not None and p < THRESHOLDS['accept_min_confidence']]
        self.answer_feedback = [{'claim': claim[0], 'reason': 'Claim is not supported by its cited excerpts.'}
                                for claim in failed]
        self.emit('decision', event='answer_support', verifier='local',
                  recommendation={'supported': not failed,
                                  'scores': [None if p is None else round(p, 3) for p in scores]})
        return not failed


class CascadeJudgments(Judgments):
    """Jev, with the local model deciding the answers it is sure are supported.

    The local model's confident "supported" is reliable; its "not supported" is not (it misses
    true claims), so only the first skips Jev. Measured on 396 answers: accepting locally at
    p >= 0.99 kept accuracy (93.2% vs Jev alone 92.9%) and false "supported" (12 vs 12) while
    asking Jev 12% less often — 25% less on note-style answers.
    """
    ACCEPT = 0.99

    def __init__(self, config, emit, local):
        super().__init__(config, emit)
        self.local = local

    def answer(self, text, sources):
        spans, _ = claim_spans(text, sources)
        claims, _ = answer_claims(text, sources)
        if spans and claims:
            scores = [self.local.support(claim, evidence) for claim, evidence in claims]
            cited_all = all(s['evidence'] for s in spans)
            if cited_all and scores and all(p is None or p >= self.ACCEPT for p in scores):
                self.answer_feedback = []
                self.emit('decision', event='answer_support', verifier='local-cascade',
                          recommendation={'supported': True, 'scores': [None if p is None else round(p, 3) for p in scores]})
                return True
        return super().answer(text, sources)


def verifier_kind(config) -> str:
    """The verifier a session will use, with `auto` resolved."""
    if config.verifier != 'auto':
        return config.verifier
    if os.environ.get(JEV_KEY):
        return 'jev'
    from . import nli
    return 'local' if nli.ready() else 'rules'


def make_judge(config, emit):
    kind = verifier_kind(config)
    if kind == 'rules':
        return RulesJudgments(config, emit)
    if kind == 'local':
        from . import nli
        if not nli.ready():
            raise CredentialError('The built-in verifier model is not downloaded yet. Download it in '
                                  'Settings, or choose another verifier.')
        return LocalJudgments(config, emit)
    if kind == 'model':
        from decision_plane.backends import OpenAICompatTransport
        key = os.environ.get(config.verifier_key_env, '') if config.verifier_key_env else ''
        if key:
            check_endpoint(config.verifier_key_env, config.verifier_base_url)
        transport = OpenAICompatTransport(config.verifier_model, api_key=key,
                                          base_url=config.verifier_base_url, timeout=config.jev_timeout)
        return Judgments(config, emit, transport)
    if not os.environ.get(JEV_KEY):
        raise CredentialError('Jev is chosen as the verifier but its key is not saved. Add it in '
                              'Settings, or choose another verifier.')
    from . import nli
    if config.verifier_cascade and nli.ready():
        return CascadeJudgments(config, emit, LocalJudgments(config, emit))
    return Judgments(config, emit)
