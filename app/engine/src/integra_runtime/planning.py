"""Staged, revisable planning on top of the existing planner (goals.py, goals_apple.py).

The whole-plan completion in goals.py and goals_apple.py stays available. This module adds the
reusable stages a plan needs once it exists and is edited over time, as a provider-neutral service
any completion can drive:

- stable plan-node IDs and a revision, assigned once and carried through every update;
- revision-aware partial updates (`apply`): expand or repair one branch or node without replacing
  unrelated branches, unrelated nodes, node IDs or the person's canvas placement;
- explicit dependency edges between goals (`depends_on`) checked for existence and cycles — these are
  separate from the canvas's visual connections, which never schedule work;
- a deterministic coverage report (counts, milestone weeks, dependency shape).

The engine plan this module reads and writes:

    {"title": str, "summary": str, "revision": int,
     "branches": [{"id": str, "title": str, "summary": str, "goals": [node]}]}
    node = {"id": str, "title": str, "detail": str, "kind": "task"|"milestone"|"problems",
            "offset_days": int, "sources": [str], "depends_on": [str],
            "children": [node], "position": {"x": num, "y": num} (optional, kept verbatim)}

A model-written plan has no ids and no revision; `prepare` fills them in and leaves ids already
present alone. The new operations (`goals.coverage`, `goals.expand`, `goals.repair`) go through
`run`, so the host — never the completion — assigns ids, dates, dependency edges and coverage.
"""
from __future__ import annotations

import copy
import json
import math
import re
import secrets

from . import goals
from . import grounding

MAX_BRANCHES = 12
MAX_DEPTH = 3
ID_RE = re.compile(r'^[a-z0-9]{4,16}$')
UPDATABLE = ('title', 'detail', 'kind', 'offset_days', 'sources', 'depends_on')

EXPAND = goals.MARK + ''' Write the goals for one branch of a plan that already exists, and nothing
else. Use the words of the person's own domain. %s

Reply with ONE JSON object and nothing else:
{"goals": [{"title": str (a short imperative, under 80 characters),
  "detail": str (what done looks like, one to three sentences),
  "kind": "task" | "milestone" | "problems",
  "offset_days": int (days from today it should be done by),
  "sources": [names of the provided sources it draws on],
  "children": [sub-goals, same shape, optional, at most two levels deep]}]}

Rules:
- 2 to 10 goals, in the order they are done; earlier goals prepare later ones.
- Write only this branch; another branch already covers the rest of the plan.
- offset_days stays within the horizon.'''

REPAIR = goals.MARK + ''' Rewrite the goals of one branch of a plan that already exists so that they
fix one stated problem, and change nothing else about the branch. Use the words of the person's own
domain. %s

Reply with ONE JSON object and nothing else:
{"goals": [{"title": str, "detail": str, "kind": "task" | "milestone" | "problems",
  "offset_days": int, "sources": [names of the provided sources], "children": [sub-goals, optional]}]}

Rules:
- The reply replaces this branch's goals; keep the goals that are already right.
- The stated problem is what to fix; do not broaden the branch beyond it.
- offset_days stays within the horizon.'''


# --- identity and shape -----------------------------------------------------------------------

def new_id():
    return ''.join(secrets.choice('abcdefghijklmnopqrstuvwxyz0123456789') for _ in range(10))


def revision(plan):
    return int(plan.get('revision') or 0)


def nodes(plan):
    """Every goal node, depth-first, in document order (branches excluded)."""
    out = []
    def visit(children):
        for node in children:
            out.append(node)
            visit(node.get('children') or [])
    for branch in plan.get('branches') or []:
        visit(branch.get('goals') or [])
    return out


def _give_id(node, seen):
    node_id = node.get('id')
    if not isinstance(node_id, str) or not ID_RE.match(node_id) or node_id in seen:
        node_id = new_id()
        while node_id in seen:
            node_id = new_id()
    node['id'] = node_id
    seen.add(node_id)


def _offset(value, horizon=None):
    try:
        days = max(0, int(round(float(value))))
    except (TypeError, ValueError):
        days = 0
    return min(days, horizon) if horizon is not None else min(days, 3650)


def _shape_goal(g, depth, seen, kinds, horizon=None):
    """One goal as the host stores it: a fresh-or-kept id, checked fields, bounded nesting."""
    if not isinstance(g, dict):
        raise ValueError('every goal must be an object')
    _give_id(g, seen)
    kids = g.get('children') if isinstance(g.get('children'), list) and depth < MAX_DEPTH else []
    return {'id': g['id'], 'title': goals.clean(g.get('title'), 120), 'detail': goals.clean(g.get('detail'), 600),
            'kind': g.get('kind') if g.get('kind') in kinds else 'task', 'offset_days': _offset(g.get('offset_days'), horizon),
            'sources': [s for s in (g.get('sources') or []) if isinstance(s, str)],
            'depends_on': [d for d in (g.get('depends_on') or []) if isinstance(d, str)],
            'children': [_shape_goal(k, depth + 1, seen, kinds, horizon) for k in kids[:12]],
            **({'position': g['position']} if isinstance(g.get('position'), dict) else {})}


def prepare(plan, revision_value=None):
    """Give a model-written plan stable IDs and a revision, and normalise its fields.

    IDs and nested children already present are kept, so a plan that has been through the host is not
    re-identified when it is read back.
    """
    plan = copy.deepcopy(plan)
    plan.setdefault('title', '')
    plan.setdefault('summary', '')
    plan['revision'] = int(revision_value) if revision_value is not None else revision(plan)
    branches = plan.get('branches')
    if not isinstance(branches, list):
        raise ValueError('"branches" must be a list')
    seen = set()
    for branch in branches:
        if not isinstance(branch, dict):
            raise ValueError('every branch must be an object')
        _give_id(branch, seen)
        branch.setdefault('title', '')
        branch.setdefault('summary', '')
        goal_list = branch.get('goals')
        if not isinstance(goal_list, list):
            raise ValueError('every branch needs a list of goals')
        branch['goals'] = [_shape_goal(g, 1, seen, goals.KINDS) for g in goal_list]
    return plan


def find(plan, node_id):
    """The node and the list that holds it, so an update splices one entry and leaves siblings be."""
    for index, branch in enumerate(plan.get('branches') or []):
        if branch.get('id') == node_id:
            return branch, plan['branches'], index
        found = _find(branch.get('goals') or [], node_id)
        if found:
            return found
    return None


def _find(children, node_id):
    for index, node in enumerate(children):
        if node.get('id') == node_id:
            return node, children, index
        found = _find(node.get('children') or [], node_id)
        if found:
            return found
    return None


def _holder(parent):
    """The list a parent owns: a branch's goals, or a goal's children."""
    return parent['goals'] if 'goals' in parent else parent.setdefault('children', [])


def _ids_in(children):
    """Every id in a list of nodes, their children included."""
    out = set()

    def visit(nodes):
        for node in nodes or []:
            out.add(node.get('id'))
            visit(node.get('children') or [])
    visit(children)
    return out


# --- validation -------------------------------------------------------------------------------

def validate(plan, request='', horizon=None, kinds=goals.KINDS):
    """Structural checks, dependency existence and cycles, and a requested weekly cadence.

    Raises ValueError with a message the model or the person can act on; returns the plan.
    """
    branches = plan.get('branches')
    if not isinstance(branches, list) or not branches:
        raise ValueError('"branches" must be a non-empty list')
    if len(branches) > MAX_BRANCHES:
        raise ValueError(f'a plan may contain at most {MAX_BRANCHES} branches')
    ids, goal_ids, count = {}, set(), 0
    def goal(node, depth):
        nonlocal count
        count += 1
        if count > 500:
            raise ValueError('a plan may contain at most 500 goals')
        if not isinstance(node, dict):
            raise ValueError('every goal must be an object')
        if not goals.clean(node.get('title'), 120):
            raise ValueError('every goal needs a title')
        if node.get('kind') not in kinds:
            raise ValueError(f"goal kind must be one of {', '.join(kinds)}")
        node_id = node.get('id')
        if not isinstance(node_id, str) or not ID_RE.match(node_id) or node_id in ids:
            raise ValueError('every goal needs a unique id')
        ids[node_id] = node
        goal_ids.add(node_id)
        children = node.get('children') or []
        if depth >= MAX_DEPTH and children:
            raise ValueError('a plan may nest goals at most three levels deep')
        for child in children:
            goal(child, depth + 1)
    for branch in branches:
        if not isinstance(branch, dict) or not isinstance(branch.get('goals'), list) or not branch['goals']:
            raise ValueError('every branch needs a non-empty list of goals')
        branch_id = branch.get('id')
        if not isinstance(branch_id, str) or not ID_RE.match(branch_id) or branch_id in ids:
            raise ValueError('every branch needs a unique id')
        ids[branch_id] = branch
        for node in branch['goals']:
            goal(node, 1)
    for node in nodes(plan):
        for dep in node.get('depends_on') or []:
            if dep == node['id']:
                raise ValueError('a goal cannot depend on itself')
            if dep not in goal_ids:
                raise ValueError(f'goal {node["id"]!r} depends on an unknown goal {dep!r}')
    _acyclic(plan)
    if horizon is not None:
        goals.check_weekly_milestones({'branches': [{'goals': b['goals']} for b in branches]}, request, horizon)
    return plan


def _acyclic(plan):
    """Dependency edges form a graph over goal ids; a cycle leaves every goal in it ineligible."""
    goal_nodes = nodes(plan)
    goal_ids = {node['id'] for node in goal_nodes}
    edges = {node['id']: [d for d in node.get('depends_on') or [] if d in goal_ids] for node in goal_nodes}
    state = {}
    def visit(node_id, path):
        if state.get(node_id) == 'done':
            return
        if state.get(node_id) == 'open':
            raise ValueError('dependency cycle: ' + ' -> '.join(path + [node_id]))
        state[node_id] = 'open'
        for dep in edges.get(node_id, []):
            visit(dep, path + [node_id])
        state[node_id] = 'done'
    for node_id in edges:
        visit(node_id, [])


# --- revision-aware partial updates -----------------------------------------------------------

def apply(base, change, horizon=None, kinds=goals.KINDS):
    """Apply node-level operations to `base`, leaving every node the change does not name untouched.

    `change['base_revision']`, when given, must equal the plan's revision, so a stale edit is refused
    rather than silently clobbering a newer one. Ids, unrelated branches and nodes, and `position` are
    kept verbatim; the result checks structure and dependencies and its revision is raised by one. A
    whole-plan weekly cadence is not enforced here — a partial merge cannot honestly be judged for a
    cadence that spans every branch (that stays with whole-plan generation and `goals.coverage`).
    """
    want = change.get('base_revision')
    if want is not None and int(want) != revision(base):
        raise ValueError('The plan changed since it was read; read it again before updating')
    plan = copy.deepcopy(base)
    seen = {node['id'] for node in nodes(plan)} | {b['id'] for b in plan.get('branches') or [] if 'id' in b}
    for op in change.get('ops') or []:
        _apply_one(plan, op, seen, kinds, horizon)
    plan['revision'] = revision(base) + 1
    return validate(plan, '', horizon, kinds)


def apply_partial(base, change, horizon=None, kinds=goals.KINDS):
    """Apply the items of a multi-item change one at a time, and name every item that cannot be.

    A proposal is a list of operations a person may accept item by item, and `apply` refuses the
    whole change on its first unusable item — so one bad row costs the reader every good row beside
    it. Here each item is attempted on its own and its outcome is reported; an item that raises
    leaves the plan exactly as it stood when its turn came, so a refusal is the item's, not the
    change's.

    Nothing is invented in either direction: the subset that applied is validated as a plan of its
    own, and when it does not validate **no plan is returned** (`status` `refused`, `plan` None,
    the validation's own words in `note`) rather than a plan that would fail its own checks. A
    stale `base_revision` is still refused whole, before any item is tried, because every item was
    written against the revision that was read.
    """
    want = change.get('base_revision')
    if want is not None and int(want) != revision(base):
        raise ValueError('The plan changed since it was read; read it again before updating')
    ops = change.get('ops') or []
    if not ops:
        raise ValueError('a change must include at least one operation')
    plan = copy.deepcopy(base)
    items = []
    for index, op in enumerate(ops):
        kind = op.get('op') if isinstance(op, dict) else None
        before = copy.deepcopy(plan)
        try:
            if not isinstance(op, dict):
                raise ValueError('an operation must be an object')
            _apply_one(plan, op, _seen(plan), kinds, horizon)
        except (ValueError, KeyError, TypeError) as exc:
            plan = before
            items.append({'index': index, 'op': kind if isinstance(kind, str) else None,
                          'status': 'refused', 'reason': str(exc) or exc.__class__.__name__})
        else:
            items.append({'index': index, 'op': kind, 'status': 'applied', 'reason': ''})
    refused = [item for item in items if item['status'] == 'refused']
    report = {'revision': revision(base), 'status': 'refused', 'plan': None, 'items': items,
              'applied': len(items) - len(refused), 'refused': len(refused), 'note': ''}
    if not report['applied']:
        report['note'] = 'No item could be applied, so the plan is unchanged.'
        return report
    plan['revision'] = revision(base) + 1
    try:
        valid = validate(plan, '', horizon, kinds)
    except ValueError as exc:
        report['note'] = ('The items that could be applied do not make a valid plan together: '
                          f'{exc}. Nothing was changed.')
        return report
    report.update(status='partial' if refused else 'applied', plan=valid,
                  revision=valid['revision'],
                  note='' if not refused else
                  f'{len(refused)} of {len(items)} items could not be applied; the rest is ready '
                  'for review.')
    return report


def _seen(plan):
    return ({node['id'] for node in nodes(plan)}
            | {b['id'] for b in plan.get('branches') or [] if 'id' in b})


def _apply_one(plan, op, seen, kinds, horizon):
    kind = op.get('op')
    if kind == 'update':
        found = find(plan, op.get('id'))
        if not found:
            raise ValueError(f'No goal with id {op.get("id")!r} to update')
        node, _, _ = found
        fields = op.get('fields') or {}
        if not isinstance(fields, dict):
            raise ValueError('an update\'s "fields" must be an object')
        for name in UPDATABLE:
            if name not in fields:
                continue
            value = fields[name]
            if name == 'offset_days':
                node[name] = _offset(value, horizon)
            elif name in ('sources', 'depends_on'):
                if value is not None and not isinstance(value, list):
                    raise ValueError(f'"{name}" must be a list')
                node[name] = [str(v) for v in (value or []) if isinstance(v, str)]
            elif name in ('title', 'detail'):
                node[name] = goals.clean(value, 120 if name == 'title' else 600)
            else:
                node[name] = value if value in kinds else 'task'
    elif kind in ('add_goals', 'replace_goals'):
        found = find(plan, op.get('parent'))
        if not found:
            raise ValueError(f'No goal or branch with id {op.get("parent")!r} to write goals into')
        parent, _, _ = found
        holder = _holder(parent)
        if kind == 'replace_goals':
            # A replacement may keep the ids of the goals it replaces — the repair prompt asks it to
            # "keep the goals that are already right" — so those ids must leave `seen` first. While
            # they stayed reserved, `_give_id` issued a fresh id for every kept goal, so a dependency
            # on one of them from another branch dangled and `validate` refused the whole update
            # ("an unknown goal"); repairing a branch another branch depends on could not work at all.
            # Measured 2026-10-16 on this machine, found by the review gate.
            seen.difference_update(_ids_in(holder))
        if not isinstance(op.get('goals') or [], list):
            raise ValueError('"goals" must be a list')
        fresh = [_shape_goal(g, 1, seen, kinds, horizon) for g in (op.get('goals') or [])]
        if not fresh:
            raise ValueError('a write must include at least one goal')
        if kind == 'replace_goals':
            holder[:] = fresh
        else:
            holder.extend(fresh)
    elif kind == 'remove':
        found = find(plan, op.get('id'))
        if not found:
            raise ValueError(f'No goal with id {op.get("id")!r} to remove')
        node, siblings, index = found
        if 'goals' in node:
            raise ValueError('remove a whole branch with op "remove_branch"')
        siblings.pop(index)
    elif kind == 'add_branch':
        if len(plan['branches']) >= MAX_BRANCHES:
            raise ValueError(f'a plan may contain at most {MAX_BRANCHES} branches')
        branch = op.get('branch') or {}
        if not isinstance(branch, dict) or not isinstance(branch.get('goals') or [], list):
            raise ValueError('a new branch must be an object with a list of goals')
        fresh = [_shape_goal(g, 1, seen, kinds, horizon) for g in (branch.get('goals') or [])]
        if not fresh:
            raise ValueError('a new branch needs at least one goal')
        _give_id(branch, seen)
        plan['branches'].append({'id': branch['id'], 'title': goals.clean(branch.get('title'), 120) or 'Untitled branch',
                                 'summary': goals.clean(branch.get('summary'), 400), 'goals': fresh})
    elif kind == 'remove_branch':
        before = len(plan['branches'])
        plan['branches'] = [b for b in plan['branches'] if b.get('id') != op.get('id')]
        if len(plan['branches']) == before:
            raise ValueError(f'No branch with id {op.get("id")!r} to remove')
    else:
        raise ValueError(f'Unknown plan operation: {kind!r}')


# --- deterministic coverage -------------------------------------------------------------------

def coverage(plan, request='', horizon=None):
    """What the plan holds, computed here rather than asked of a model."""
    goal_nodes = nodes(plan)
    kinds = {}
    for node in goal_nodes:
        kinds[node.get('kind', 'task')] = kinds.get(node.get('kind', 'task'), 0) + 1
    weeks = sorted({_week(node['offset_days']) for node in goal_nodes if node.get('kind') == 'milestone'})
    missing = sorted(set(range(1, math.ceil(horizon / 7) + 1)) - set(weeks)) \
        if horizon is not None and _weekly(request) else []
    goal_ids = {node['id'] for node in goal_nodes}
    # A dependency naming a goal that is not in the plan is not the same as having no dependency:
    # filtering those targets out of the edges made a goal that depends on a goal that does not exist
    # read as READY — a wrong signal where a loud one was owed. Measured 2026-10-16, found by the
    # review gate. Unknown targets are reported here, and the goal they hang off is not called ready.
    unknown = {node['id']: sorted({d for d in node.get('depends_on') or [] if d not in goal_ids})
               for node in goal_nodes}
    unknown = {node_id: deps for node_id, deps in unknown.items() if deps}
    edges = {node['id']: [d for d in node.get('depends_on') or [] if d in goal_ids] for node in goal_nodes}
    depended = {node_id: 0 for node_id in edges}
    for deps in edges.values():
        for dep in deps:
            depended[dep] += 1
    return {'branches': len(plan.get('branches') or []), 'goals': len(goal_nodes), 'kinds': kinds,
            'milestone_weeks': weeks, 'missing_milestone_weeks': missing,
            'dependency_edges': sum(len(d) for d in edges.values()),
            'ready': sorted(node_id for node_id, deps in edges.items()
                            if not deps and node_id not in unknown),
            'blocked': {node_id: len(deps) + len(unknown.get(node_id, []))
                        for node_id, deps in edges.items() if deps or node_id in unknown},
            'unknown_dependencies': unknown,
            'depended_on': {node_id: n for node_id, n in depended.items() if n}}


def _week(offset_days):
    return max(0, offset_days - 1) // 7 + 1


def _weekly(request):
    cadence = re.search(r'\bweekly\s+(?:\w+\s+){0,2}milestones?\b|\bmilestones?\s+(?:each|every)\s+week\b',
                        request or '', re.I)
    if not cadence:
        return False
    prefix = (request or '')[:cadence.start()]
    return not re.search(r'\b(?:no|without|skip|avoid)\s+(?:(?:any|the)\s+)?$|'
                         r"\b(?:don't|do not)\s+(?:include|add|use|want)\s+(?:(?:any|the)\s+)?$", prefix, re.I)


def _bounded_horizon(msg):
    return goals.bounded_int(msg.get('horizon_days', 90), 1, 3650)


# --- stages driven by a completion ------------------------------------------------------------

def run(op, msg, provider, progress):
    if op == 'goals.coverage':
        return coverage_stage(msg)
    if op == 'goals.source_check':
        return source_check_stage(msg)
    if op == 'goals.expand':
        return expand(msg, provider, progress)
    if op == 'goals.repair':
        return repair(msg, provider, progress)
    raise ValueError('Unknown operation: ' + str(op))


def coverage_stage(msg):
    plan = prepare(msg.get('plan') or {})
    horizon = _bounded_horizon(msg) if msg.get('horizon_days') is not None else None
    return {'revision': revision(plan),
            'coverage': coverage(plan, str(msg.get('request') or ''), horizon)}


def source_check_stage(msg, judge=None):
    """Read a plan's goals against its sources and report the ones they do not ground.

    No completion is called: a plan that already exists is checked. The judge is the local
    entailment model when it is available (`grounding.default_judge`), and the report says
    `unchecked` in words when it is not — a check that could not run must not read like one that
    passed. The bound, what was unexamined and why a low score is a question rather than a
    rejection all live in `grounding.check`'s own report.
    """
    plan = prepare(msg.get('plan') or {})
    sources = goals.source_list(msg.get('sources'))
    return {'revision': revision(plan), 'grounding': grounding.check(plan, sources, judge)}


def expand(msg, provider, progress):
    """Write one branch's goals from a completion, then merge them in without touching the rest."""
    plan = prepare(msg.get('plan') or {})
    target, parent, request, horizon, sources, kinds = _part(msg)
    system = EXPAND % (goals.PROBLEMS_ON if msg.get('problem_sets') else goals.PROBLEMS_OFF)
    user = _part_prompt(msg, request, horizon, sources, parent, others=plan['branches'], skip=target)
    check = lambda d: _check_goals(d, [s['name'] for s in sources], kinds, horizon,
                                     _host_edges(parent))
    fresh = goals.ask(provider, system, user, check, progress, f'Writing “{goals.clean(parent.get("title"), 80)}”')
    updated = apply(plan, {'base_revision': revision(plan),
                           'ops': [{'op': 'replace_goals', 'parent': target, 'goals': fresh}]}, horizon, kinds)
    return _staged_result(updated, target, sources, msg)


def repair(msg, provider, progress):
    """Rewrite one branch's goals to fix a stated problem, leaving the rest of the plan in place."""
    plan = prepare(msg.get('plan') or {})
    target, parent, request, horizon, sources, kinds = _part(msg)
    problem = goals.text_of(msg.get('problem'), 'problem', 4000)
    system = REPAIR % (goals.PROBLEMS_ON if msg.get('problem_sets') else goals.PROBLEMS_OFF)
    user = (f"{_part_prompt(msg, request, horizon, sources, parent)}\n\n"
            f"The branch as it stands:\n{json.dumps(parent.get('goals') or [], ensure_ascii=False, indent=1)}\n\n"
            f"What is wrong with it:\n{problem}")
    check = lambda d: _check_goals(d, [s['name'] for s in sources], kinds, horizon,
                                     _host_edges(parent))
    fresh = goals.ask(provider, system, user, check, progress, f'Repairing “{goals.clean(parent.get("title"), 80)}”')
    updated = apply(plan, {'base_revision': revision(plan),
                           'ops': [{'op': 'replace_goals', 'parent': target, 'goals': fresh}]}, horizon, kinds)
    return _staged_result(updated, target, sources, msg)


def _staged_result(updated, target, sources, msg):
    """What expand/repair hand back. The source check rides along only when the host asks for it
    (`check_sources`), so generation does not load the entailment model unless a caller wants the
    grounding report — the write itself never waits on it."""
    out = {'plan': updated, 'revision': revision(updated), 'changed': [target]}
    if msg.get('check_sources'):
        out['grounding'] = grounding.check(updated, sources)
    return out


def _part(msg):
    plan = prepare(msg.get('plan') or {})
    target = str(msg.get('node') or '')
    found = find(plan, target)
    if not found:
        raise ValueError('Give the id of the branch to work on (read the plan first)')
    parent, _, _ = found
    if 'goals' not in parent:
        raise ValueError('Only a whole branch can be expanded or repaired, not a single goal')
    request = str(msg.get('request') or '')[:goals.MAX_REQUEST_CHARS]
    horizon = _bounded_horizon(msg)
    sources = goals.source_list(msg.get('sources'))
    kinds = goals.KINDS if msg.get('problem_sets') else goals.KINDS[:2]
    return target, parent, request, horizon, sources, kinds


def _part_prompt(msg, request, horizon, sources, parent, others=(), skip=None):
    rest = '; '.join(b['title'] for b in others if b.get('id') != skip and b.get('title'))
    return (f"Today is {msg.get('today') or ''}. Horizon: about {horizon} days.\n\n"
            f"What the person wants overall:\n{request or '(as the plan shows)'}\n\n"
            f"The branch to write: {goals.clean(parent.get('title'), 120)} — {goals.clean(parent.get('summary'), 400)}\n"
            + (f"Other branches (not yours to cover): {rest}\n" if rest else '')
            + f"\n{goals.sources_block(sources)}")


def _without_completion_edges(goal):
    """A completion's goal at every depth, with its dependency edges stripped.

    The ids an edge must cite are assigned by the host *after* the reply is shaped, so an edge a model
    emitted was unresolvable and `validate` refused the whole branch (`depends on an unknown goal`):
    the person's `Write this branch with AI…` failed on a field neither prompt offers. Whole-plan
    generation never took the field (`goals.check_plan` drops it), and the module header states the
    rule — the host, never the completion, assigns dependency edges. A host's own edges still arrive
    through `apply`'s `update` op, which `_shape_goal` continues to honour. **Depth matters:** an
    unchecked child reaches `validate` exactly as a top-level goal does, so the strip is recursive —
    a top-level-only guard was the review gate's blocking finding on 2026-10-16.
    """
    if not isinstance(goal, dict): return goal
    goal = {k: v for k, v in goal.items() if k != 'depends_on'}
    kids = goal.get('children')
    if isinstance(kids, list):
        goal['children'] = [_without_completion_edges(k) for k in kids]
    return goal


def _host_edges(branch):
    """The dependency edges the host has already given **the branch being rewritten**, by node id.

    Read from the trusted input branch rather than from the completion's echo: a goal the reply keeps
    must hold on to the prerequisites the host gave it, whether or not the model repeated them (the
    review gate's second blocking finding, 2026-10-16 — dropping them turned a blocked goal READY).

    Scoped to that one branch on purpose: an id belonging to a goal in *another* branch is re-issued by
    `apply` when the reply collides with it, and a whole-plan map would then hand the fresh goal the
    other branch's prerequisites and silently block it (the gate's third finding, 2026-10-16).
    """
    return {node['id']: list(node.get('depends_on') or []) for node in nodes({'branches': [branch]})}


def _restore_host_edges(goal, previous):
    """A goal whose id the host already knows keeps that id's dependency edges, at every depth."""
    if goal.get('id') in previous:
        goal['depends_on'] = list(previous[goal['id']])
    for kid in goal.get('children') or []:
        _restore_host_edges(kid, previous)
    return goal


def _check_goals(data, names, kinds, horizon, previous=()):
    items = data.get('goals')
    if not isinstance(items, list) or not items:
        raise ValueError('"goals" must be a non-empty list')
    known = {n.lower(): n for n in names}
    out, seen = [], set()
    for g in items[:20]:
        if not isinstance(g, dict):
            raise ValueError('every goal must be an object')
        if not goals.clean(g.get('title'), 120):
            raise ValueError('every goal needs a title')
        g = _without_completion_edges(g)
        g = {**g, 'sources': [known[s.lower()] for s in g.get('sources') or []
                              if isinstance(s, str) and s.lower() in known]}
        out.append(_restore_host_edges(_shape_goal(g, 1, seen, kinds, horizon), previous))
    return out
