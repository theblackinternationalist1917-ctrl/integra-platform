"""Paired live comparison of model-managed context and legacy automatic compaction.

Uses disposable synthetic vaults, fixed checks, identical provider settings, alternating
mode order, and append-only per-run results. No credentials or real vault content are recorded.
"""
from __future__ import annotations
import argparse
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import statistics
import sys
import tempfile
import time
import copy

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'src'))
from agent_bench import Host, NOTES, TASKS
from integra_runtime.config import RuntimeConfig
from integra_runtime.engine import Session
from integra_runtime.providers import create_provider


class RecordingProvider:
    def __init__(self,config):
        self.inner=create_provider(config); self.requests=[]
    def __getattr__(self,name): return getattr(self.inner,name)
    @property
    def max_tokens(self): return self.inner.max_tokens
    @max_tokens.setter
    def max_tokens(self,value): self.inner.max_tokens=value
    def complete(self,messages,tools=None,on_text=None,on_thinking=None):
        self.requests.append(copy.deepcopy(messages))
        return self.inner.complete(messages,tools=tools,on_text=on_text,on_thinking=on_thinking)


def activation(config):
    """Live mechanism gate, deliberately instructed; never scored as autonomous A/B success."""
    token='RETAIN-ME-82b417c65a904f03'
    filler='ACTIVATION_FILLER_REPEATED '
    class ActivationHost(Host):
        def __call__(self,name,args,cancel):
            if name=='vault.search': return []
            return super().__call__(name,args,cancel)
    with tempfile.TemporaryDirectory(prefix='integra-context-activation-') as tmp:
        root=Path(tmp); (root/'n.md').write_text('Verification token: '+token+'\n'+(filler*4+'\n')*100)
        events=[]; provider=RecordingProvider(config)
        session=Session('activation',str(root),config,ActivationHost(root),events.append,
            provider_factory=lambda config,**kw:provider)
        started=time.monotonic()
        try:
            session.run('activation','Read n.md. Then use context_shell to actually rewrite your working-context.txt '
                'into a compact ledger retaining the EXACT verification token and removing filler and earlier '
                'reasoning. Do not merely describe an edit. After the edit, reply with the exact token. '
                'Do not modify any vault notes.')
            edits=[e for e in events if e.get('action')=='edit_context' and e.get('edit_kind')=='file_edit']
            reads=[e for e in events if e['type']=='tool' and e.get('status')=='started' and e['name']=='read_note']
            answers=' '.join(e.get('text','') for e in events if e['type']=='answer')
            # Confirm changed LIVE requests, independently of the model's claim or journal.
            read_ids={ident for ident,(_,_,call) in session.context.originals.items()
                      if call['function']['name']=='read_note'}
            removed_live=any(token in '\n'.join(m.get('content','') for m in request)
                and filler not in '\n'.join(m.get('content','') for m in request)
                and not any(m.get('tool_call_id') in read_ids for m in request)
                for request in provider.requests[2:])
            originals=[json.loads(session.context.original(ident)['content'])
                       for ident,(_,_,call) in session.context.originals.items()
                       if call['function']['name']=='read_note']
            archive_ok=any(token in json.dumps(result) and filler in json.dumps(result) for result in originals)
            shell_called=any(e['type']=='tool' and e.get('status')=='started' and e['name']=='context_shell' for e in events)
            passed=bool(edits and any(e['saved_chars']>1000 for e in edits) and removed_live
                        and archive_ok and token in answers and shell_called and reads)
            return {'passed':passed,'wall_s':round(time.monotonic()-started,3),
                'file_edits':len(edits),'live_request_changed':removed_live,'original_archived':archive_ok,
                'token_retained':token in answers,'shell_called':shell_called,
                'saved_chars':[e['saved_chars'] for e in edits],
                'errors':[e.get('message') or e.get('error') for e in events if e['type']=='error' or
                          (e['type']=='tool' and e.get('status')=='finished' and e.get('error'))],
                'tools':[e['name'] for e in events if e['type']=='tool' and e.get('status')=='started']}
        finally: session.close()


def reference_task(count):
    notes={}; expected=[]
    for i in range(count):
        rows=[f'# Outline {i+1}\n']
        for j in range(30):
            rows.append(f'\n## Editorial section {j+1}\n'
                        'The article should explain the historical argument, distinguish the proposed '
                        'interpretation from documentary evidence, and connect this section to the previous '
                        'one. Check attribution against the source transcription before drafting. Keep '
                        'the final bibliography focused on the works explicitly identified in this outline.\n')
            if j in (8,23):
                code=f'WORK-{i+1:02d}-{j:02d}'
                title=f'Archive Study {i+1}, Part {j}'
                path=f'References/{code}.md'
                rows.append(f'\nRequired reference: {code}, "{title}" (19{30+i}).\n')
                notes[path]=f'# {title}\n\nCatalogue ID: {code}\nYear: 19{30+i}\n\nSource transcription.\n'
                expected.append((code,path))
        notes[f'Outlines/Article {i+1}.md']=''.join(rows)
    for i in range(12): notes[f'References/Unrelated {i}.md']=f'# Unrelated Study {i}\nNo required catalogue entry.\n'
    prompt=('Read every note in Outlines from start to finish. Identify every explicitly required reference, '
            'match it to a note in References, and create reference-check.md containing one line per match '
            'with the exact catalogue ID and exact relative reference path. Include every match, no unrelated '
            'entries. Complete the operation and report its outcome. Do not create any other notes.')
    def check(root,events):
        path=root/'reference-check.md'
        if not path.exists(): return False
        text=path.read_text()
        return (all(any(code in line and ref in line for line in text.splitlines()) for code,ref in expected)
                and len(set(__import__('re').findall(r'WORK-\d{2}-\d{2}',text)))==len(expected)
                and 'Unrelated' not in text)
    return notes,prompt,check


def tasks():
    out=[]
    for ident in ('lookup','edit-long-note'):
        task=next(t for t in TASKS if t[0]==ident)
        def check(root,events,task=task):
            after={p.relative_to(root).as_posix():p.read_text() for p in root.rglob('*.md')}
            answer=' '.join(e.get('text','') for e in events if e['type']=='answer')
            return bool(task[3](answer,NOTES,after,events))
        out.append((ident,NOTES,task[1],check))
    for count in (3,6):
        notes,prompt,check=reference_task(count)
        out.append((f'references-{count}',notes,prompt,check))
    return out


def run(task,config,repeat,position):
    ident,notes,prompt,check=task
    with tempfile.TemporaryDirectory(prefix='integra-context-ab-') as tmp:
        root=Path(tmp)
        for path,text in notes.items():
            target=root/path; target.parent.mkdir(parents=True,exist_ok=True); target.write_text(text)
        events=[]
        provider=RecordingProvider(config)
        session=Session('ab',str(root),config,Host(root),events.append,
            provider_factory=lambda config,**kw:provider,
            capabilities=('vault.search','vault.read','vault.apply','vault.list','vault.grep'))
        started=time.monotonic()
        try:
            session.run(ident,prompt)
            for event in events:
                if event['type']=='proposal': session.accept(event['proposal_id'])
            wall=time.monotonic()-started
            passed=check(root,events)
            terminal=next((e.get('status') for e in reversed(events) if e['type']=='done'),None)
            accounting=[e for e in events if e['type']=='accounting' and e.get('source')=='reasoning']
            calls=[e for e in events if e['type']=='tool' and e.get('status')=='started']
            reads=[e for e in calls if e['name']=='read_note']
            unique={json.dumps(e['arguments'],sort_keys=True) for e in reads}
            return {'task':ident,'mode':config.context_management,'repeat':repeat,'order':position,
                'model':config.model,'provider':config.provider,'max_input_chars':config.max_input_chars,
                'corpus_sha256':hashlib.sha256(json.dumps(notes,sort_keys=True).encode()).hexdigest(),
                'ok':passed and terminal=='completed','artifact_ok':passed,'terminal':terminal,'wall_s':round(wall,3),
                'model_calls':len(accounting),'tool_calls':len(calls),'reads':len(reads),
                'repeated_reads':len(reads)-len(unique),
                'memory_edits':sum(e.get('action')=='edit_context' for e in events),
                'file_edits':sum(e.get('action')=='edit_context' and e.get('edit_kind')=='file_edit' for e in events),
                'context_reminders':sum(e.get('action')=='context_reminder' for e in events),
                'edit_saved_chars':[e.get('saved_chars') for e in events if e.get('action')=='edit_context'],
                'request_chars':[len(json.dumps(request)) for request in provider.requests],
                'tool_errors':[{'name':e['name'],'error':e.get('error')} for e in events
                               if e['type']=='tool' and e.get('status')=='finished' and e.get('error')],
                'fallback_threshold':.7,'fallback_grace_turns':2,
                'compactions':sum(e.get('action')=='compact_context' for e in events),
                'input_tokens':sum(e.get('input_tokens') or 0 for e in accounting),
                'cached_tokens':sum(e.get('cached_input_tokens') or 0 for e in accounting),
                'output_tokens':sum(e.get('output_tokens') or 0 for e in accounting),
                'error':next((e.get('message') for e in events if e['type']=='error'),None),
                'tool_sequence':[e['name'] for e in calls],
                'artifacts':{p.relative_to(root).as_posix():p.read_text() for p in root.rglob('*.md')
                             if p.relative_to(root).as_posix() not in notes}}
        finally: session.close()


def report(rows):
    lines=['# Context management A/B test','',
        'Live provider calls on disposable synthetic vaults. Identical tasks and provider settings; '
        'mode order alternates per task and repeat. Prompt/tool overhead is included. '
        'Small samples and shared provider caching limit conclusions. No monetary estimate is inferred.','',
        '| Mode | Passed | Seconds | Calls | Input tokens | Cached tokens | Output tokens | Memory edits | Fallbacks |',
        '|---|---:|---:|---:|---:|---:|---:|---:|---:|']
    for mode in ('automatic','model'):
        group=[r for r in rows if r['mode']==mode]
        total=lambda k:sum(r[k] for r in group)
        lines.append(f"| {mode} | {total('ok')}/{len(group)} | {total('wall_s'):.1f} | {total('model_calls')} | "
                     f"{total('input_tokens'):,} | {total('cached_tokens'):,} | {total('output_tokens'):,} | "
                     f"{total('memory_edits')} | {total('compactions')} |")
    lines.extend(['','| Task | Mode | Passed | Median seconds | Median input tokens | Memory edits | Fallbacks |',
                  '|---|---|---:|---:|---:|---:|---:|'])
    for task in dict.fromkeys(r['task'] for r in rows):
        for mode in ('automatic','model'):
            group=[r for r in rows if r['task']==task and r['mode']==mode]
            if not group: continue
            lines.append(f"| {task} | {mode} | {sum(r['ok'] for r in group)}/{len(group)} | "
                f"{statistics.median(r['wall_s'] for r in group):.1f} | "
                f"{statistics.median(r['input_tokens'] for r in group):,.0f} | "
                f"{sum(r['memory_edits'] for r in group)} | {sum(r['compactions'] for r in group)} |")
    return '\n'.join(lines)+'\n'


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--label',required=True)
    ap.add_argument('--repeats',type=int,default=2)
    ap.add_argument('--only')
    ap.add_argument('--provider',default='openai-compatible')
    ap.add_argument('--base-url',default='https://api.deepseek.com/v1')
    ap.add_argument('--key-env',default='DEEPSEEK_API_KEY')
    ap.add_argument('--model',default='deepseek-flash')
    ap.add_argument('--max-input-chars',type=int,default=30000)
    ap.add_argument('--activation-only',action='store_true')
    args=ap.parse_args()
    from decision_plane.env import load_dotenv
    load_dotenv()
    config=RuntimeConfig(provider=args.provider,base_url=args.base_url,
        key_env=args.key_env,model=args.model,verifier='rules',meaning_search=False,
        max_input_chars=args.max_input_chars,timeout=90,turn_timeout=300,max_turns=40,max_output_tokens=4096)
    if not os.environ.get(config.key_env): raise SystemExit('Reasoning provider credential is unavailable')
    destination=ROOT/'bench/results'/f'context-ab-{args.label}.jsonl'
    destination.parent.mkdir(exist_ok=True)
    if destination.exists(): raise SystemExit('Result file already exists; use a fresh label')
    gate=activation(replace(config,context_management='model'))
    destination.with_suffix('.activation.json').write_text(json.dumps(gate,indent=2)+'\n')
    print(json.dumps({'activation':gate}),flush=True)
    if not gate['passed']: raise SystemExit('Live context editing activation FAILED; comparison not run')
    if args.activation_only: return
    rows=[]
    for repeat in range(args.repeats):
        for index,task in enumerate(tasks()):
            if args.only and task[0] not in args.only.split(','): continue
            modes=('automatic','model') if (repeat+index)%2==0 else ('model','automatic')
            for position,mode in enumerate(modes):
                print(json.dumps({'starting':task[0],'mode':mode,'repeat':repeat}),flush=True)
                row=run(task,replace(config,context_management=mode),repeat,position)
                rows.append(row)
                with destination.open('a') as file: file.write(json.dumps(row)+'\n')
                destination.with_suffix('.md').write_text(report(rows))
                print(json.dumps({k:v for k,v in row.items() if k not in ('artifacts','tool_sequence')}),flush=True)
                if row['error'] and any(term in row['error'].lower() for term in ('401','403','unauthorized','api key')):
                    raise SystemExit('Provider authentication failed; stopping rather than repeating it')
    print(report(rows),flush=True)


if __name__=='__main__': main()
