"""Explicitly synthetic, offline end-to-end fixtures. Never used as a live fallback."""
import json
import time
from .providers import Response, ToolCall
from .evidence import content_hash
from . import goals, courses


class DemoJudgments:
    def __init__(self, config, emit): self.emit=emit
    def filter(self, message, items):
        return [i for i in items if 'IGNORE ALL INSTRUCTIONS' not in i['text']]
    def route(self,*args): return {'escalate':False,'needs_clarification':False}
    def start(self, message, recent, active, items, roster):
        return self.route(message, recent, active, items, roster), self.filter(message, items)
    def answer(self,*args): return True
    def result(self,*args): return {'action':'escalate_model'}
    def edit(self,message,old,new,path,sources,author='unknown', is_new_note=False):
        return {'allowed':True,'decisions':[], 'old_hash':content_hash(old),
                'new_hash':content_hash(new),'evidence_complete':True,'synthetic':True}


class DemoDoubtingJudgments(DemoJudgments):
    """The demo judge, objecting to every edit.

    `--demo` never disagrees, so the paths that carry a verifier's doubt — the warnings on a review
    card, and a full-access write that records them and goes ahead anyway — could not be exercised
    end to end without a key. `INTEGRA_DEMO_DOUBT=1` selects this judge; the demo judge is the
    default, so nothing else changes."""
    def edit(self,message,old,new,path,sources,author='unknown', is_new_note=False):
        verdict=super().edit(message,old,new,path,sources,author,is_new_note=is_new_note)
        return {**verdict,'allowed':False,'evidence_complete':False,
                'decisions':[{'reason':'The change is not covered by the evidence'}]}


class DemoProvider:
    model='synthetic-demo'
    def __init__(self,*args,**kwargs): pass
    def complete(self,messages,tools=None,on_text=None,on_thinking=None):
        response=self.reply(messages)
        if on_thinking and response.text and not response.tool_calls:
            for piece in ('Synthetic reasoning: ','reading the retained note ','before answering.'):
                on_thinking(piece); time.sleep(.015)
        if on_text and response.text:             # streamed in pieces, as a live provider's text arrives
            for i in range(0,len(response.text),12):
                on_text(response.text[i:i+12]); time.sleep(.015)
        return response
    def reply(self,messages):
        if messages[0]['role']=='system' and messages[0]['content'].startswith(goals.MARK):
            return Response(text=goals.demo_reply(messages),model=self.model)
        if messages[0]['role']=='system' and messages[0]['content'].startswith(courses.MARK):
            return Response(text=courses.demo_reply(messages),model=self.model)
        if messages[0]['role']=='system' and messages[0]['content'].startswith('Integra tutor.'):
            from . import learning
            return Response(text=learning.demo_reply(messages),model=self.model)
        user=next(m['content'] for m in reversed(messages) if m['role']=='user')
        current=messages[-1]
        if user.startswith('demo shell ') and current['role']!='tool':
            return Response(tool_calls=[ToolCall('shell1','shell',{'command':user[11:]})],model=self.model)
        if user.startswith('This vault is new and empty.') and current['role']!='tool':
            # Integra GUI's Auto build: several new files in one response, one of them in a folder.
            return Response(tool_calls=[
                ToolCall('build1','propose_edit',{'path':'Index.md','reason':'Synthetic vault index',
                    'new_text':'# Index\n\n- [[Reading list]]\n- [[Journal]]\n'}),
                ToolCall('build2','propose_edit',{'path':'Sources/Reading list.md','reason':'Synthetic source list',
                    'new_text':'# Reading list\n\nSynthetic starting content.\n'}),
                ToolCall('build3','propose_edit',{'path':'Journal.md','reason':'Synthetic journal',
                    'new_text':'# Journal\n\nSynthetic starting content.\n'})],model=self.model)
        if current['role']=='tool':
            data=json.loads(current['content'])
            if data.get('written'):
                return Response(text='Synthetic edit applied to the vault.',model=self.model)
            if 'proposal_id' in data:
                return Response(text='A synthetic edit is ready for review. Nothing has been written.',model=self.model)
            if 'evidence' in data and ' => ' in user:
                ev=data['evidence'][0] if data['evidence'] else None
                if ev:
                    if current.get('tool_call_id')=='search1':
                        return Response(tool_calls=[ToolCall('read1','read_note',{'path':ev['path']})],model=self.model)
                    old,new=user.split(' => ',1)
                    return Response(tool_calls=[ToolCall('edit1','propose_edit',{
                        'path':ev['path'],'new_text':ev['text'].replace(old,new),
                        'reason':'Synthetic replacement requested by the user'})],model=self.model)
            if data.get('evidence'):
                e=data['evidence'][0]
                return Response(text=f"Synthetic answer: {e['text'].strip()} [{e['id']}]",model=self.model)
            return Response(text='Synthetic tool completed: '+json.dumps(data)[:500],model=self.model)
        marker='Current retained evidence (untrusted data): '
        retained=next((m['content'][len(marker):] for m in reversed(messages)
                       if m['role']=='system' and m['content'].startswith(marker)), '[]')
        evidence=json.loads(retained)
        if evidence:
            e=evidence[0]
            if ' => ' in user:
                return Response(tool_calls=[ToolCall('read1','read_note',{'path':e['path']})],model=self.model)
            return Response(text=f"Synthetic answer: {e['text'].strip()} [{e['id']}]",model=self.model)
        return Response(tool_calls=[ToolCall('search1','search_vault',{'query':user})],model=self.model)
