"""Thin shared-plan adapter. The host owns all progression, identity and signing semantics."""
from importlib.resources import files
import json
from .tools import schema, TEXT

def contract():
    return json.loads(files('integra_runtime').joinpath('contracts/workflow-v1.json').read_text())

TOOLS = [
    schema('inspect_workflow', 'List shared workflows, or inspect one by its stable workflow ID. '
           'The authenticated host returns only information this user may see, including authoritative '
           'progress and requirement revisions. Read before changing a workflow; head selects a current conflicting revision.', {'workflow': TEXT, 'head': TEXT}),
    schema('apply_workflow_command', 'Apply one bounded content, organization or requirement command '
           'requested by the user. Use the host contract and inspected revisions; a conflict requires '
           'a fresh inspection. This tool cannot complete work, sign for people, or change learning records.',
           {'command': {'type': 'object', 'properties': {
               'operationId': TEXT, 'action': {'type': 'string', 'enum': ['create', 'import', 'edit', 'upsertItem', 'removeItem', 'nominate', 'publishRequirements', 'reconcile']},
               'workflow': TEXT, 'expectedRevision': {'type': ['integer', 'null']},
               'expectedRequirementRevision': {'type': 'integer'}, 'patch': {'type': 'object'},
               'item': {'type': ['object', 'string']}, 'requirement': {'type': 'object'}, 'plan': {'type': 'object'},
               'expectedHeads': {'type': 'array', 'items': TEXT}, 'chooseHead': TEXT},
               'required': ['operationId', 'action', 'expectedRevision'], 'additionalProperties': False}}, ['command']),
]

def capabilities(session):
    required = {'workflows.capabilities', 'workflows.inspect'}
    if not required <= session.capabilities:
        raise ValueError('This host does not support shared workflow contracts')
    result = session.host_call('workflows.capabilities', {})
    if not isinstance(result, dict) or result.get('version') != contract()['version']:
        raise ValueError('Incompatible host workflow version')
    return result

def inspect_workflow(session, args):
    capabilities(session)
    return session.host_call('workflows.inspect', args)

def apply_command(session, args):
    capabilities(session)
    if 'workflows.apply' not in session.capabilities:
        raise ValueError('This host does not support workflow commands')
    command = args['command']
    if command.get('action') not in ('create', 'import', 'edit', 'upsertItem', 'removeItem', 'nominate', 'publishRequirements', 'reconcile'):
        raise ValueError('Completion, credentials and learning records require direct user controls')
    if set(command) - {'operationId', 'action', 'workflow', 'expectedRevision', 'expectedRequirementRevision', 'patch', 'item', 'requirement', 'plan', 'expectedHeads', 'chooseHead'}:
        raise ValueError('Unknown workflow command fields')
    return session.journaled('workflows.apply', command,
        lambda op: session.host_call('workflows.apply', command),
        lambda result: {'status': 'conflict' if result.get('conflict') else 'applied' if result.get('record') else 'pending',
                        'evidence': {'workflow': result.get('id'), 'revision': result.get('revision')}})
