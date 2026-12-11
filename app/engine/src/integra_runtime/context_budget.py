"""Deterministic overflow recovery: keep instructions, archive tool output, retain recent chat."""
import hashlib
import json
from pathlib import Path


def trim_history(messages, budget):
    """Only omit complete earlier exchanges, never the current request or system instructions."""
    users = [i for i, m in enumerate(messages) if m['role'] == 'user']
    removed = 0
    while len(users) > 1 and len(json.dumps(messages)) > .6 * budget:
        start, end = users[0], users[1]
        del messages[start:end]
        removed += 1
        users = [i for i, m in enumerate(messages) if m['role'] == 'user']
    if removed:
        messages.insert(1, {'role':'system', 'content':
            f'{removed} older chat exchanges were omitted to fit the input budget. '
            'Do not guess their contents. Use tools for current facts or ask if a missing detail is needed.'})
    return removed


def fit_tool_results(messages, budget, scratch):
    """Share the actual remaining space across all results, including the latest batch.

    The previous per-result quarter-window allowance could exceed the window when the
    request and required assistant/tool-call protocol already occupied most of it.
    """
    if len(json.dumps(messages)) <= .85 * budget:
        return 0
    root = Path(scratch)
    entries = []
    for message in messages:
        if message['role'] != 'tool' or len(message.get('content', '')) < 800:
            continue
        original = raw = message['content']
        try:
            result = json.loads(raw)
        except (TypeError, ValueError):
            result = {}
        # Refitting an existing preview uses its original file, never archives a preview of a preview.
        saved = result.get('full_output') if isinstance(result, dict) and result.get('truncated') else None
        if isinstance(saved, str):
            path = (root / saved).resolve()
            if path.is_relative_to((root / 'outputs').resolve()) and path.is_file():
                raw = path.read_text()
                try: result = json.loads(raw)
                except ValueError: result = {}
        folder = root / 'outputs'; folder.mkdir(exist_ok=True)
        name = 'outputs/result-' + hashlib.sha256(raw.encode()).hexdigest()[:16] + '.json'
        (root / name).write_text(raw)
        envelope = {k:result[k] for k in ('ok','error','exit_code','written','executed','status','proposal_id','path')
                    if isinstance(result, dict) and k in result and len(json.dumps(result[k])) <= 512}
        envelope.update(truncated=True, full_output=name,
                        note='Preview only. Read full_output with read_output to see more. Do not rerun writes.')
        evidence = result.get('evidence') if isinstance(result, dict) else None
        entries.append((message, original, raw, envelope, evidence if isinstance(evidence, list) else None))
    if not entries:
        return 0

    def render(limit, structured=True):
        for message, _, raw, envelope, evidence in entries:
            preview = dict(envelope)
            if structured and evidence is not None:
                preview['evidence'] = [{**{k:row[k] for k in ('id','path','title','date','start_line') if k in row},
                                        'text':str(row.get('text',''))[:limit], 'truncated':True}
                                       for row in evidence if isinstance(row, dict)]
            else:
                preview['preview'] = raw[:limit]
            message['content'] = json.dumps(preview)

    target = int(.85 * budget)
    render(0)
    structured = len(json.dumps(messages)) <= target
    if not structured:
        render(0, False)
    if len(json.dumps(messages)) > target:
        target = budget - 100       # retain protocol and current request before optional preview text
    low, high = 0, max(len(entry[2]) for entry in entries)
    while low < high:
        middle = (low + high + 1) // 2
        render(middle, structured)
        if len(json.dumps(messages)) <= target:
            low = middle
        else:
            high = middle - 1
    render(low, structured)
    return sum(message['content'] != original for message, original, *_ in entries)
