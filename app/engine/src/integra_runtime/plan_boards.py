"""Bounded board commands; host permissions and revision checks are authoritative."""
from .tools import schema, TEXT

SOURCE = {'type': 'object', 'properties': {'plan': TEXT, 'workflow': TEXT}, 'additionalProperties': False}
TOOLS = [
    schema('inspect_goal_board', 'List boards, or inspect a listed source. Cards have stable IDs '
           'and one containment parent. Frames organize work; positions and links never gate '
           'completion. Read before editing. Ownership is viewer-filtered.', {'source': SOURCE}),
    schema('edit_goal_board', 'Apply user-directed planner edits against the inspected revision. '
           'Use addCard {title,parent?,kind?:goal|milestone|frame,detail?,due?,individual?:boolean} or '
           'editCard {id,patch:{title?,detail?,parent?,due?,materials?}}. '
           'Use overview {value:{kind:inline,content:<Markdown>,note:null}} for general information; '
           'when Overview is note-backed, edit its returned note through the normal note tools. '
           'use remove {id} after moving children. Existing assessments are retained. '
           'Use arrange {board:{positions,links}} when layout changes are requested; retain '
           'unrelated positions. Never edit completion. A conflict requires fresh inspection.',
           {'source': SOURCE, 'operationId': TEXT, 'expectedRevision': {'type': ['string', 'integer']},
            'changes': {'type': 'array', 'minItems': 1, 'maxItems': 200, 'items': {'type': 'object'}}},
           ['source', 'operationId', 'expectedRevision', 'changes']),
]

def inspect(session, args):
    if args.get('source'):
        result = session.host_call('boards.inspect', args['source'])
        if result.get('overview', {}).get('kind') == 'note':
            result['overviewDocument'] = session.host_call('boards.overview', args['source'])
        return result
    return session.host_call('boards.list', {})

def apply(session, args):
    if not args.get('changes') or any(c.get('action') not in ('addCard', 'editCard', 'overview', 'remove', 'arrange') for c in args['changes']):
        raise ValueError('Only board content and organization commands are available to models')
    return session.journaled('boards.apply', args, lambda op: session.host_call('boards.apply', args),
        lambda result: {'status': 'pending' if result.get('pending') else 'applied',
                        'evidence': {'board': result.get('key'), 'revision': result.get('revision')}})


GROUP_TOOLS = [
    schema('inspect_group_work', 'Inspect group homes, membership and associated curricula. '
           'Plan and material content is vault-visible; task ownership remains viewer-filtered. '
           'Use inspect_goal_board for board content and authorized responsibilities.', {}),
    schema('manage_work_responsibilities', 'Apply user-directed responsibility changes to an inspected native workflow. '
           'Only administrators may configureResponsibility or publishRequirements. Members may nominate themselves. '
           'configureResponsibility uses requirement {item,policy:any|assigned|participants,people,excused}; '
           'this explicitly promotes individual work to group work. publishRequirements uses '
           'requirement {id,scope:task|phase,work:[{item,people?,excused?}]}. '
           'Both require expectedRequirementRevision. New revisions preserve declaration history. '
           'Never infer assignments, exemptions or completion from grades or content. '
           'No completion, signing credentials or private messages are available here.',
           {'source': SOURCE, 'operationId': TEXT, 'expectedRevision': {'type': 'integer'},
            'action': {'type': 'string', 'enum': ['nominate', 'configureResponsibility', 'publishRequirements']},
            'item': TEXT, 'requirement': {'type': 'object'}, 'expectedRequirementRevision': {'type': 'integer'}},
           ['source', 'operationId', 'expectedRevision', 'action']),
]

def groups(session, args):
    return session.host_call('boards.groups', {})

def coordinate(session, args):
    if args.get('action') not in ('nominate', 'configureResponsibility', 'publishRequirements'):
        raise ValueError('Only nomination and administrative responsibility commands are available')
    return session.journaled('boards.coordinate', args, lambda op: session.host_call('boards.coordinate', args),
        lambda result: {'status': 'pending' if result.get('pending') else 'applied',
                        'evidence': {'board': result.get('key'), 'revision': result.get('revision')}})
