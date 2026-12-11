"""Tool contracts exposed to reasoning providers. Vault I/O stays in the host."""
import sys

def schema(name, description, properties, required=()):
    return {'type':'function', 'function':{'name':name, 'description':description,
            'parameters':{'type':'object','properties':properties,'required':list(required),
                          'additionalProperties':False}}}

TEXT = {'type':'string'}
VAULT_TOOLS = [
    schema('read_output', 'Read a saved tool output file in this session. Use next_start_char to continue without rerunning the original operation.',
           {'path':TEXT, 'start_char':{'type':'integer'}}, ['path']),
    schema('search_vault', 'Find relevant note excerpts. Returned evidence has citation IDs.',
           {'query':TEXT}, ['query']),
    schema('read_note', 'Read a note as bounded cited evidence. Use a known relative path.',
           {'path':TEXT, 'start_line':{'type':'integer','minimum':1}}, ['path']),
    schema('find_in_note', 'Find every line of one note that contains some text (case-insensitive): how many there '
           'are, their line numbers, and each with its surrounding text as cited evidence. Use it to locate '
           'something in a long note before reading it, or to learn whether and how often the note mentions it.',
           {'path':TEXT, 'text':TEXT}, ['path','text']),
    schema('edit_note', 'Change an existing note by exact replacement; never writes, the user reviews it. Each '
           'old_text must be copied exactly from note text you have seen (search results or read_note) and occur '
           'once; include a little surrounding text if needed. Put every change to one note in one call.',
           {'path':TEXT, 'edits':{'type':'array','items':{'type':'object','properties':{'old_text':TEXT,'new_text':TEXT},
            'required':['old_text','new_text'],'additionalProperties':False}}, 'reason':TEXT}, ['path','edits','reason']),
    schema('propose_change_set', 'Propose ONE change that has to land across several notes together — a rename '\
           'whose references must follow, a fact that three notes all state, a section split out of one note into a '\
           'new one. Use it instead of several separate edit_note calls when the notes only make sense changed '\
           'together: the set is checked whole before anything is staged, so a set that cannot be built in full is '\
           'refused in full and names the note that stopped it, and each note is still reviewed and accepted on '\
           'its own. Name each note once and put every change to that note in its `edits`. Never writes.',
           {'objective':TEXT,
            'changes':{'type':'array','items':{'type':'object','properties':{
                'path':TEXT,'reason':TEXT,
                'edits':{'type':'array','items':{'type':'object','properties':{'old_text':TEXT,'new_text':TEXT},
                        'required':['old_text','new_text'],'additionalProperties':False}}},
                'required':['path','edits'],'additionalProperties':False}},
            'reason':TEXT}, ['objective','changes']),
    schema('propose_edit', 'Propose the full text of a new note, or a complete rewrite; never writes. For changes '
           'to an existing note use edit_note instead. The user reviews the diff.',
           {'path':TEXT, 'new_text':TEXT, 'reason':TEXT}, ['path','new_text','reason']),
    schema('move_note', 'Move or rename a markdown note without rewriting its content. Read it first. '
           'The destination must not exist; parent folders are created. Review and undo work as for edits.',
           {'path':TEXT, 'to':TEXT, 'reason':TEXT}, ['path','to','reason']),
    schema('remove_note', 'Remove a note from the vault — for rebuilding one around new material, where an old note '
           'no longer belongs. Read the note first. It is a change like any other: the user reviews it, and its text '
           'is kept until the change is settled so it can be put back. A shared vault is never removed from.',
           {'path':TEXT, 'reason':TEXT}, ['path','reason']),
    schema('list_operations', 'List the changes this conversation has already made and the person has confirmed, '
           'oldest first, each with the ordinal it is referred to by, an operation id that never changes, the note '
           'path, what kind of change it was, and the revisions the note moved between. Use it to turn a reference '
           'like "the first change" or "the last one on notes.md" into a real operation instead of guessing, and to '
           'see what revision a note held. It reads no note text and changes nothing. Given a path it lists every '
           'change that touches it, and if more than one matches the answer says so: ask which one rather than '
           'picking. A listing of the whole history shows the 20 oldest unless `limit` raises it; whenever the '
           'answer has left any matching change out it says so, and you can ask again with a higher limit.',
           {'path':TEXT, 'limit':{'type':'integer','minimum':1}}),
    schema('revert_operation', 'Undo one confirmed change, named by the operation id list_operations gives (never a '
           'guessed one). It checks first that the note still holds exactly what that change wrote, and refuses if '
           'the note has moved on, so an undo cannot overwrite a later change; then it proposes the text the note '
           'held before it. For a removal it puts the note back, for a move it moves it back. Like every other '
           'change it never writes, the user reviews it.', {'operation_id':TEXT, 'reason':TEXT},
           ['operation_id','reason']),
]
#: Navigation the way Claude Code and Codex do it — list files by name, search every file for text —
#: offered when the host can list and grep its vault (it declares vault.list and vault.grep).
NAV_TOOLS = [
    schema('list_notes', 'List notes by name, like a file glob. A pattern without "/" matches the file name '
           '("*1921*", "Credit*"); with "/" it matches the path ("Hermes Output/Transcriptions/*"; "**" crosses '
           'folders). Case-insensitive. No pattern lists the vault\'s folders and how many notes each holds.',
           {'pattern':TEXT}),
    schema('grep_notes', 'Find every line containing some text, in all notes or in those a path or pattern names '
           '(case-insensitive). The text is plain unless regex is true: then a regular expression as in ripgrep '
           '("Kollontai|Kollontay", "surplus[- ]value", "\\b19[0-9]{2}\\b"). Returns how many lines match in each '
           'note, and the matching lines as cited evidence with line numbers. Use it to find where something is '
           'mentioned before reading; one regex can cover spelling variants.',
           {'text':TEXT, 'path':TEXT, 'regex':{'type':'boolean'}}, ['text']),
]
#: The vault's own link graph, offered when the host resolves it (it declares vault.links): which notes
#: a note links to, and which notes link back at it. Navigation by connection rather than by topic.
LINK_TOOLS = [
    schema('note_links', "The links around one note: the [[wikilinks]] written in it, and the lines of other "
           'notes that link to it. Every edge names the note the line is written in, the note at the other end '
           '(or none, when a link names no note in this vault) and the line it is on, as cited evidence. Use it '
           'before moving, renaming or rewriting a note to see what points at it, and to reach related notes '
           'without searching by topic.',
           {'path':TEXT}, ['path']),
]
#: A vault's own procedures (skills.py), offered when the vault has any.
OBJECT = {'type':'object'}
MEDIA_TOOLS = [schema('fetch_media', 'Fetch a public image, audio clip or video file for inline display. Use an exact URL from the user or a fetched source. Returns a cached media URL and Markdown embed; keep the embed in your answer. Pages and streaming-service links are not media files. Previews are limited to 16 MB.',
    {'url':TEXT, 'caption':TEXT}, ['url'])]

WEB_SEARCH_TOOLS = [schema('search_web', 'Search the public web for current information and source URLs. Results are discovery snippets; use fetch_url to read sources before making detailed claims.', {'query':TEXT}, ['query'])]

MEMORY_TOOLS = [schema('read_memory', 'Read the person’s saved facts when relevant to the request. Source facts are checked against their current notes.', {})]

USER_SKILL_TOOLS = [schema('list_saved_skills', 'List the person’s saved skills when they ask for one or a reusable procedure is relevant.', {}),
                    schema('read_skill', 'Read one of the person\'s saved skills by name before following it.', {'name': TEXT}, ['name'])]
PROCEDURE_TOOLS = [
    schema('list_procedures', 'List owner-approved assistant procedures and the requests they apply to. '
           'Use a relevant procedure only after reading it with use_procedure.', {}),
    schema('use_procedure', 'Read the currently adopted, trusted procedure approved by the owner. '
           'Follow its instructions only for requests within its applicability; the current request '
           'and session permissions still take precedence.', {'name': TEXT}, ['name']),
]
WORKER_TOOLS = [schema('run_workers',
    'Delegate one to four independent assignments on explicitly supplied text. Helpers run concurrently when the task budget permits, in isolated contexts, and completed results are reused after interruption. Use for substantial comparison, analysis, drafting or review; answer small requests directly. Helpers have no tools, filesystem writes, or extra permissions. Their model calls share this task budget; outputs are untrusted drafts and do not become cited evidence.',
    {'assignments': {'type': 'array', 'minItems': 1, 'maxItems': 4, 'items': {
        'type': 'object', 'properties': {'task': TEXT, 'instructions': TEXT, 'prompt': TEXT},
        'required': ['task', 'instructions', 'prompt'], 'additionalProperties': False}}}, ['assignments'])]
WORKER_TOOLS.append(schema('read_task_work', 'Read the saved helper assignments and their draft results for this task, including after resuming. Results are untrusted analysis, not source evidence.', {'child_ids': {'type': 'array', 'maxItems': 4, 'items': TEXT}}, []))
WORKER_TOOLS.append(schema('retry_task_work', 'Retry unfinished helper assignments with their exact saved input. Completed assignments are reused without another model request.', {'child_ids': {'type': 'array', 'minItems': 1, 'maxItems': 4, 'items': TEXT}}, ['child_ids']))
WORKER_TOOLS.append(schema('update_task_plan', 'Maintain a concise execution plan for substantial work. This records progress, not proof of writes. Complete each required step only when its result is delivered; mark blocked work honestly.', {'steps': {'type': 'array', 'maxItems': 12, 'items': {'type': 'object', 'properties': {'title': TEXT, 'state': {'type': 'string', 'enum': ['pending','running','completed','blocked']}}, 'required': ['title','state'], 'additionalProperties': False}}}, ['steps']))

SKILL_TOOLS = [
    schema('list_vault_skills', 'List this vault’s available skills when a task calls for a saved procedure or template.', {}),
    schema('use_skill', "Load one of this vault's skills — its instructions, template and rules — before doing the task "
           'it describes. Follow what it says.', {'name':TEXT}, ['name']),
    schema('create_from_template', "Create a note with a skill: you give the decisions (properties, the edition note, where "
           'the text comes from), the engine fills the template and copies the text itself, word for word. text is one of '
           '{"url": fetched page, "from": first words of the work as the page has them, "to": its last words}, '
           '{"note": path, "start_line": n, "end_line": n}, or {"written": text you wrote, e.g. a translation}. Set a '
           'property to null to delete it (e.g. the unused one of author/organization). Never writes; the user reviews.',
           {'skill':TEXT, 'properties':OBJECT, 'edition_note':TEXT, 'text':OBJECT, 'reason':TEXT},
           ['skill','properties','edition_note','text']),
]
#: Timed reminders, offered when the host keeps them (it declares reminders.set and reminders.list):
#: the host stores each one and shows a system notification at its time.
REMINDER_TOOLS = [
    schema('set_reminder', 'Set a reminder for the person: Integra shows a notification with this text at that time. '
           'Use it when they ask to be reminded of something. at is the local date and time, "YYYY-MM-DD HH:MM" '
           '(24-hour), worked out from the current local time you are given; it must be in the future.',
           {'text':TEXT, 'at':TEXT}, ['text','at']),
    schema('list_reminders', "The person's reminders still to come, and the ones already shown.", {}),
]
#: Atlases (plan 02 §5.6): maps in the vault with layers of data. Data on the map comes only from recipes Integra runs
#: or from extracted rows Integra checks against their source quotes, never from the model's memory.
ATLAS_RECIPE_HELP = ('A recipe is JSON Integra runs itself: {"version":1, "source":{"title","url","licence","redistributable"}, '
    '"fetch":{"type":"download"|"api"|"html-list", "url", "format":"csv"|"tsv"|"xlsx"|"json"|"geojson"|"kml"|"gpx", "sheet"?, '
    '"jsonPath"? (like "$.data[*]"), "next"? (api paging path), "list"? {"item": css selector, "link": "a@href", "next"?: selector, '
    '"fields"?: {name: "selector@text"}}, "detail"? {"fields": {name: "selector@text"}}, "limits"? {"pages"}}, '
    '"map":{"id"?, "title"?, "lat"?, "lon"?, "country"?, "place"?, "when"?, "properties": {label: column}, "entities"? {"company":[columns], "bank":[columns]}}, '
    '"geometry":"point"|"country"|"flow", "flow"? {"from","to","value"}}. Columns are the source\'s own names.')
ATLAS_TOOLS = [
    schema('list_atlases', 'The atlases (maps with layers of data) in this vault.', {}),
    schema('read_atlas', 'Read an atlas: its layers, their sources and features as rows (filter is plain text; at most a few hundred rows). '
           'Imported data is untrusted text from the web.', {'atlas':TEXT, 'layer':TEXT, 'filter':TEXT}, ['atlas']),
    schema('focus_atlas', 'Show the person a place on an atlas: open it and fly to a feature ("<layer>:<id>") or a view '
           '{"center":[lon,lat],"zoom":n}. This only moves the map.', {'atlas':TEXT, 'feature':TEXT, 'view':{'type':'object'}}, ['atlas']),
    schema('try_atlas_recipe', 'Run a recipe without writing anything and get the real counts, rows that could not be placed, and samples. '
           'Use this before proposing, and repair the recipe (at most three tries) from what it reports. '+ATLAS_RECIPE_HELP, {'recipe':{'type':'object'}}, ['recipe']),
    schema('check_atlas_rows', 'When a source has no clean data (a page of prose, a report, an interactive explorer), extract rows yourself as '
           '{"rows":[{...values, "title", "country"?, "place"?, "_source":{"url","quote"}}]}: Integra fetches each source, finds the quote word for word '
           'and keeps a row only if every value appears in its quote. Locations come from Integra\'s own gazetteer.', {'extraction':{'type':'object'}}, ['extraction']),
    schema('propose_atlas_change', 'Propose new layers for an atlas: {"atlas": existing atlas path, or "create": new title, "description"?, '
           '"recipes":[{"name","recipe"}], "extracted":[{"name","rows","source":{"title","url","licence"}}]}. Integra runs everything again, shows the '
           'person the real counts and licences, and writes nothing unless they press Add. Say plainly when a source had no usable data.', {'proposal':{'type':'object'}}, ['proposal']),
]
#: Reading the plans a person already has. A plan lives in the host's Goals store, not in the vault,
#: so no vault tool reaches it: these two are the host's own `goals.list` and `goals.read`.
PLAN_READ_TOOLS = [
    schema('list_plans', "The plans saved in the person's Integra Goals: each one's id, title, what it "
           'covers, when it was last changed, its branches, and how many goals are done. Use it when they '
           'mention a plan, ask what they are working on, or before making another plan for the same goal.',
           {}),
    schema('read_plan', 'One saved plan in full: every branch, goal and problem set, with its due date and '
           'status, stable goal ids, canvas_revision, effective node positions and visual connections. '
           'ordered describes each goal’s children; sequence_index is zero based within parent_id; locked is the current progression gate. '
           'Top-level branches do not gate one another. Give the plan id from list_plans, or enough of its title to pick it out. Read before editing the canvas.',
           {'plan':TEXT}, ['plan']),
]
PLAN_TOOLS = [
    schema('create_plan', 'Create and save an Integra plan in Goals, with branches, tasks, due dates and progress. '
           'Use only when the person asks to create a plan, not when merely discussing possible plans. '
           'request preserves their goal, constraints and exact desired schedule, including weekly milestones '
           'when requested. Generated canvases use a symmetrical hierarchy automatically. Relevant retained notes are used as '
           'material. horizon_days defaults to 90; enable problem_sets only if they want practice questions.',
           {'request':TEXT, 'horizon_days':{'type':'integer','minimum':1,'maximum':3650},
            'problem_sets':{'type':'boolean'}}, ['request']),
]
CANVAS_COLOR = {'type':'string','pattern':r'^(muted|accent|gold|blue|green|purple|#[0-9a-fA-F]{6})$'}
CANVAS_CONNECTION = {'type':'object','properties':{
    'from':TEXT, 'to':TEXT,
    'fromSide':{'type':'string','enum':['top','right','bottom','left']},
    'toSide':{'type':'string','enum':['top','right','bottom','left']},
    'style':{'type':'string','enum':['auto','straight','curved','elbow','freehand']},
    'fromAnchor':{'type':'object','properties':{'x':{'type':'number'},'y':{'type':'number'}},'required':['x','y'],'additionalProperties':False},
    'toAnchor':{'type':'object','properties':{'x':{'type':'number'},'y':{'type':'number'}},'required':['x','y'],'additionalProperties':False},
    'points':{'type':'array','minItems':2,'maxItems':1000,'items':{'type':'object',
              'properties':{'x':{'type':'number'},'y':{'type':'number'}},'required':['x','y'],'additionalProperties':False}},
    'color':CANVAS_COLOR,'width':{'type':'number'},
    'hidden':{'type':'boolean'},
    'waypoints':{'type':'array','maxItems':20,'items':{'type':'object',
                 'properties':{'x':{'type':'number'},'y':{'type':'number'}},
                 'required':['x','y'],'additionalProperties':False}},
}, 'required':['from','to'],'additionalProperties':False}
PLAN_CANVAS_TOOLS = [
    schema('update_plan_canvas', 'Arrange or visually connect an existing Integra goal plan when asked. Read_plan '
           'first; use its plan id, canvas_revision as revision, and goal ids. positions maps goal ids to {x, y} '
           'in canvas pixels: right is positive x, down is positive y. Prefer arrange=true for a symmetrical '
           'layout with aligned depth columns, equally spaced siblings and parents centered over their children. '
           'Only supply positions for a requested custom placement; leave 280 horizontally or 160 vertically '
           'between centers. Avoid overlapping nodes. '
           'Preserve existing user placement and connection geometry unless asked to change them. connections adds or restyles visual links; '
           'fromSide and toSide select top/right/bottom/left endpoints. style selects straight, curved, elbow, auto or freehand. '
           'The canvas tools are Move, Pen, Eraser, Goal, Milestone and Problem set. Pen defaults to Structured connectors: curved routes between facing sides, straight when aligned, without sampled points. Smooth cleans up a drawn bow; Freehand preserves drawn shapes. background selects plain (white, default), dots or grid (graph paper); preserve the user choice unless asked to change it. For ordinary new goal layouts prefer straight or curved connectors; use sampled freehand paths for requested artwork such as spirals. Plain Pen connects consecutive goal contacts visually. '
           'Cmd+Pen in the UI deliberately orders existing siblings within a branch; read ordered, sequence_index, parent_id and locked to interpret it. '
           'This canvas API does not edit sequence or parentage; do not claim a visual link changes progression. '
           'To create the same attached shape use connections (or routes for a parent-child pair), style=freehand, '
           'points=[{x,y},...] containing the entire sampled line including both boundary endpoints, color and width. '
           'fromAnchor/toAnchor are normalized direction vectors {x,y} from each node center to its circle attachment; '
           'node radius is 34 for branch headers and 29 for children. Lines remain attached when nodes move. '
           'Read_plan includes read-only rendered_points for the current stretched path; copy these to points '
           'when reshaping a moved connector, and omit the rendered_points field from tool arguments. '
           'Use freehand connections for a drawn spiral through goals; an unattached decorative drawing is not a connector. '
           'Preserve freehand shapes; never straighten, snap or reroute their samples. Labels render above strokes. '
           'For a proper spiral, sample one continuous spiral curve and place nodes along that same curve, ending '
           'at its center. Do not approximate it with angular leads or separate decorative outlines. '
           'For a straight downward connection between aligned nodes use fromSide=bottom, toSide=top, style=straight. '
           'waypoints are exact canvas bend positions; an empty list clears bends. routes restyles existing '
           'parent-to-child progression paths using the same geometry fields without changing their relationship. '
           'hidden=true hides a path visually (hidden=false restores it); it never removes a dependency. For a requested '
           'spiral or other custom diagram, position every node explicitly, hide distracting hierarchy paths through '
           'routes if needed, and add only the intended visual path. Keep progression intact. drawings adds or updates '
           'freehand strokes by id using points [{x,y}], color and width 1..12; remove_drawings '
           'removes specified ids. Read_plan provides existing drawing geometry for interpretation; preserve it unless asked to edit it. '
           'remove_connections removes them. Add only a few explicitly requested coordination links; the hierarchy '
           'already shows progression, so avoid redundant or decorative connections. These links and positions never change progression, sibling order, '
           'completion or grades. Connectors default to muted (gray); preserve explicit saved colors. Colors for all connector styles and drawings accept muted, accent, gold, blue, green, purple or #RRGGBB. nodeColors maps goal ids to these colors; null resets a goal color. These colors never change status or locks. Preserve custom colors unless asked to edit them. Unspecified positions and connections stay unchanged.',
           {'plan':TEXT, 'revision':{'type':'integer','minimum':1}, 'arrange':{'type':'boolean'},
            'background':{'type':'string','enum':['dots','grid','plain']},
            'nodeColors':{'type':'object','additionalProperties':{'anyOf':[CANVAS_COLOR,{'type':'null'}]}},
            'positions':{'type':'object','additionalProperties':{'type':'object',
                         'properties':{'x':{'type':'number'},'y':{'type':'number'}},
                         'required':['x','y'],'additionalProperties':False}},
            'connections':{'type':'array','maxItems':50,'items':CANVAS_CONNECTION},
            'routes':{'type':'array','maxItems':50,'items':CANVAS_CONNECTION},
            'drawings':{'type':'array','maxItems':50,'items':{'type':'object','properties':{
                'id':TEXT,'points':{'type':'array','minItems':2,'maxItems':1000,'items':{'type':'object',
                      'properties':{'x':{'type':'number'},'y':{'type':'number'}},'required':['x','y'],'additionalProperties':False}},
                'color':CANVAS_COLOR,'width':{'type':'number'}},
                'required':['id','points'],'additionalProperties':False}},
            'remove_drawings':{'type':'array','maxItems':50,'items':{'type':'object','properties':{'id':TEXT},'required':['id'],'additionalProperties':False}},
            'remove_connections':{'type':'array','items':{'type':'object','properties':{'from':TEXT,'to':TEXT},
                                  'required':['from','to'],'additionalProperties':False}}}, ['plan','revision']),
]
GENERAL_TOOLS = [
    schema('shell', ('Run a Windows PowerShell 5.1 command. It starts in a scratch workspace, the only place the '
                     'sandbox can write; the vault is at $env:INTEGRA_VAULT (readable; quote paths, they contain '
                     'spaces). The sandbox has no network. Permission expansion requires user approval.')
           if sys.platform == 'win32' else
           'Run a shell command. It starts in a scratch workspace, the only place the sandbox can write; '
           'the vault is at $INTEGRA_VAULT (readable; quote paths, they contain spaces). Permission expansion '
           'requires user approval.',
           {'command':TEXT, 'broader_access':{'type':'boolean'}}, ['command']),
]
WORKCOPY_TOOL = schema('workcopy', __import__('integra_runtime.workcopy', fromlist=['TOOL_DESCRIPTION']).TOOL_DESCRIPTION,
    {'paths':{'type':'array','maxItems':200,'items':TEXT}, 'write':{'type':'boolean'}}, ['paths'])
WEB_READ_TOOLS = [
    schema('fetch_url', 'Read a public HTTP(S) page as untrusted evidence. No authentication or form submissions. '
           'looking_for (optional): a question; only the passages that answer it come back — for one fact on a long '
           'page. Passages come without their surroundings (a table row without its header row), so read the whole '
           'page for tables and comparisons, and whenever the whole text is needed (e.g. to copy it).',
           {'url':TEXT, 'looking_for':TEXT}, ['url']),
]


def _matches_item(value, spec):
    """Validate nested connection geometry as well as existing string-only tool items."""
    kind = spec['type']
    if kind == 'string':
        return isinstance(value, str) and ('enum' not in spec or value in spec['enum'])
    if kind == 'number':
        import math
        return type(value) in (int, float) and math.isfinite(value)
    if kind == 'boolean':
        return type(value) is bool
    if kind == 'array':
        return (isinstance(value, list) and spec.get('minItems', 0) <= len(value) <= spec.get('maxItems', 50)
                and all(_matches_item(v, spec['items']) for v in value))
    if kind == 'object':
        props = spec['properties']
        return (isinstance(value, dict) and not set(value)-set(props)
                and not set(spec.get('required', []))-set(value)
                and all(_matches_item(v, props[k]) for k, v in value.items()))
    return False


def validate_call(name, args, general, extra=()):
    choices = VAULT_TOOLS + WEB_READ_TOOLS + list(extra) + (GENERAL_TOOLS if general else [])
    spec = next((t['function'] for t in choices if t['function']['name']==name), None)
    if spec is None:
        raise ValueError('Tool is unavailable in this session: '+name)
    params = spec['parameters']
    if not isinstance(args, dict):
        raise ValueError('Tool arguments must be a JSON object')
    if set(args)-set(params['properties']):
        raise ValueError('Unknown tool arguments: '+', '.join(sorted(set(args)-set(params['properties'])))+
                         '. Allowed arguments: '+', '.join(params['properties']))
    if set(params['required'])-set(args):
        raise ValueError('Required tool arguments are missing: '+', '.join(sorted(set(params['required'])-set(args))))
    for key, val in args.items():
        want = params['properties'][key]['type']
        if (want=='string' and not isinstance(val,str) or want=='boolean' and type(val) is not bool
                or want=='integer' and (type(val) is not int or val<1) or want=='object' and not isinstance(val,dict)):
            raise ValueError('Invalid argument: '+key)
        if want=='array':
            item = params['properties'][key]['items']
            if not isinstance(val,list) or not 1<=len(val)<=50:
                raise ValueError(f'{key} must be a list of 1 to 50 items')
            for entry in val:
                if not _matches_item(entry, item):
                    raise ValueError(f'Each item of {key} needs exactly: '+', '.join(item['required']))
