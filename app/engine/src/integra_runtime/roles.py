"""Capability-aware role settings, with honest fallbacks (increment 8, first slice).

The handoff asks for configurable roles for orchestration, generation/execution and validation,
with explicit local/hosted fallbacks, and states the rule this module exists to enforce: **a role
label is not proof a model can perform it**. So nothing here reports a role as served because a
setting names a backend. Each role is resolved from facts the engine can observe -- a provider
credential or model file actually present, whether the provider supports tool calls, whether the
local entailment judge is loaded, whether Apple Intelligence answers -- and a role nothing can
serve is reported as unavailable with the capability it is missing, rather than as ready.

Two further requirements from the same paragraph are answered by the report's own arithmetic:

* one model is reused across roles where that is right, so ``shared`` names the model serving more
  than one role and ``resident_local_models`` counts the local model processes the resolution
  actually needs -- a resolution needing one process for three roles is how "do not require one
  resident model process per worker" is demonstrated rather than promised;
* a backend that covers only part of a role says so (Apple Intelligence runs the two fixed
  pipelines, not free-form turns), and a judge with no model says what it cannot do (the rules
  judge is deterministic checks, not a judgement about whether a statement is supported).
"""

from __future__ import annotations

import os

from .providers import provider_capabilities

ROLES = ('orchestration', 'generation', 'validation')

#: The backends a role may be pinned to. Validation's are the config's own verifier names, because
#: that is the vocabulary a host already has; the others are the backends this module resolves.
BACKENDS = {
    'orchestration': ('provider', 'local'),
    'generation': ('provider', 'local', 'apple'),
    'validation': ('jev', 'model', 'local', 'rules'),
}

#: What each role needs from the backend that serves it. These are capabilities, not labels.
REQUIRES = {
    'orchestration': ('configured', 'tool_calls'),
    'generation': ('configured',),
    'validation': ('judgement',),
}

LIMITS = {
    'rules': 'fixed checks and deterministic code only; it cannot judge whether a statement is supported',
    'apple': 'the two fixed pipeline jobs only (goals, build); a free-form turn still needs the main provider',
    'local': 'the built-in entailment model, which judges support rather than quality',
}

JEV_KEY = 'TYPESAFE_API_KEY'


def _provider_facts(config, provider):
    """The provider block as this module reads it, defaulting to the engine's own probe."""
    facts = dict(provider if provider is not None else provider_capabilities(config))
    facts.setdefault('tool_calls', False)
    facts.setdefault('configured', False)
    backend = 'local' if config.provider == 'local' else 'provider'
    facts['backend'] = backend
    facts['model'] = facts.get('model') or (os.path.basename(config.local_model_path)
                                            if config.provider == 'local' else None)
    if config.provider == 'local':
        facts['why'] = ('no downloaded model file at ' + (config.local_model_path or '(unset)'))
    else:
        facts['why'] = 'no credential in ' + config.key_env
    return facts


def _missing_provider(facts):
    missing = []
    if not facts['configured']:
        missing.append('configured')
    if not facts['tool_calls']:
        missing.append('tool_calls')
    return missing


def _orchestration(config, facts, apple, assignments):
    assigned = assignments.get('orchestration', 'provider')
    row = {'role': 'orchestration', 'assigned': assigned, 'backend': None, 'model': None,
           'ready': False, 'honoured': assigned in ('provider', 'local'), 'missing': [],
           'fallback': None, 'limits': None, 'reason': ''}
    if assigned == 'local' and config.provider != 'local':
        # Pinned to the downloaded model on a configuration that has none: the pin is a setting,
        # not a capability, so the role is unavailable rather than quietly served by the provider.
        row['honoured'] = False
        row['missing'] = ['configured']
        row['reason'] = 'orchestration was pinned to the local model, and no local model is configured'
        return row
    missing = _missing_provider(facts)
    if not missing:
        row.update(backend=facts['backend'], model=facts['model'], ready=True)
        return row
    row['missing'] = missing
    row['reason'] = ('the provider is not usable: ' + facts['why']) if 'configured' in missing else \
        'the provider does not advertise tool calls, and orchestration needs them' + (
            '; nothing has checked this endpoint, so set provider_tools = true in the runtime '
            'settings if it accepts tool schemas' if facts.get('tool_calls_declared') is False else '')
    return row


def _generation(config, facts, apple, assignments):
    assigned = assignments.get('generation', 'provider')
    row = {'role': 'generation', 'assigned': assigned, 'backend': None, 'model': None,
           'ready': False, 'honoured': assigned in (facts['backend'],), 'missing': [],
           'fallback': None, 'limits': None, 'reason': ''}
    if assigned == 'apple':
        if apple and apple.get('available'):
            row.update(backend='apple', model='apple-intelligence', ready=True, honoured=True,
                       limits=LIMITS['apple'])
            return row
        row['honoured'] = False
        row['missing'] = ['apple']
        row['reason'] = 'Apple Intelligence is not available' + (
            ': ' + apple['message'] if apple and apple.get('message') else '')
        if facts['configured']:
            row['fallback'] = {'backend': facts['backend'], 'model': facts['model'],
                               'partial': False, 'limits': None}
        return row
    if facts['configured']:
        row.update(backend=facts['backend'], model=facts['model'], ready=True,
                   limits=LIMITS['local'] if facts['backend'] == 'local' else None)
        if assigned != facts['backend']:
            # Pinned to a backend that is not there: say which one served it instead, because a
            # `honoured: false` with no substitute named reads as if nothing ran.
            row['honoured'] = False
            row['fallback'] = {'backend': facts['backend'], 'model': facts['model'],
                               'partial': False, 'limits': None}
            row['reason'] = ('generation was pinned to ' + assigned +
                             ', which is not configured here; the main provider served it instead')
        return row
    row['missing'] = ['configured']
    row['reason'] = 'the provider is not usable: ' + facts['why']
    if apple and apple.get('available'):
        row['fallback'] = {'backend': 'apple', 'model': 'apple-intelligence', 'partial': True,
                           'limits': LIMITS['apple']}
    return row


def _validation(config, facts, jev, local, assignments):
    # The default is the configuration's own verifier, not `auto`, or this report could describe a
    # different judge from the one the session runs (verifiers.verifier_kind reads the same field).
    assigned = assignments.get('validation', config.verifier)
    chosen = assigned
    if assigned == 'auto':
        chosen = 'jev' if jev else ('local' if local else 'rules')
    elif assigned == 'jev' and not jev:
        chosen = 'local' if local else 'rules'
    elif assigned == 'model' and not config.verifier_model:
        chosen = 'local' if local else 'rules'
    elif assigned == 'local' and not local:
        chosen = 'rules'
    row = {'role': 'validation', 'assigned': assigned, 'backend': chosen, 'model': None,
           'ready': True, 'honoured': chosen == assigned or assigned == 'auto', 'missing': [],
           'fallback': None, 'limits': None, 'reason': ''}
    if chosen == 'jev':
        row['model'] = 'jev'
        row['reason'] = 'Jev judges the work, with the local model ahead of it where p is high'
        return row
    if chosen == 'local':
        row['model'] = 'local-entailment'
        row['limits'] = LIMITS['local']
        row['reason'] = 'the built-in entailment model judges support; Jev is not configured'
        return row
    if chosen == 'model':
        row['model'] = config.verifier_model
        row['limits'] = 'an OpenAI-compatible endpoint is assumed reachable at ' + config.verifier_base_url + \
            '; nothing in this report calls it'
        return row
    # The rules judge is always there, so it is ready -- but it is not a pass, and it says so.
    row['model'] = 'rules'
    row['limits'] = LIMITS['rules']
    row['fallback'] = {'backend': 'rules', 'model': 'rules', 'partial': True, 'limits': LIMITS['rules']} \
        if assigned != 'rules' else None
    row['reason'] = ('no judging model is available (Jev needs ' + JEV_KEY +
                     ', the local model is not loaded), so validation is limited to fixed checks') \
        if assigned in ('auto', 'jev', 'model', 'local') else 'the rules judge was asked for'
    return row


def resolve(config, *, assignments=None, provider=None, jev=None, local=None, apple=None):
    """Resolve every role to the backend that can actually serve it, or to nothing.

    ``assignments`` pins a role to one of ``BACKENDS``; a pin that cannot be honoured is reported
    with ``honoured: False`` and the fallback taken, never silently accepted. The remaining
    arguments are the observed facts, injected so a test does not have to arrange a credential, a
    downloaded model and Apple Intelligence on the machine running it.
    """
    assignments = {str(k): str(v) for k, v in (assignments or {}).items()}
    unknown = sorted(set(assignments) - set(ROLES))
    if unknown:
        raise ValueError('Unknown role: ' + ', '.join(unknown))
    bad = sorted(role for role, backend in assignments.items() if backend not in BACKENDS[role])
    if bad:
        raise ValueError('Unknown backend for ' + ', '.join(bad) + ': ' + ', '.join(
            sorted({f'{role}={assignments[role]}' for role in bad})))
    facts = _provider_facts(config, provider)
    jev = bool(os.environ.get(JEV_KEY)) if jev is None else bool(jev)
    if local is None:
        from . import nli
        local = nli.ready()
    rows = [
        _orchestration(config, facts, apple, assignments),
        _generation(config, facts, apple, assignments),
        _validation(config, facts, jev, local, assignments),
    ]
    serving = {}
    for row in rows:
        if row['ready'] and row['backend'] in ('provider', 'local') and row['model']:
            serving.setdefault(row['model'], []).append(row['role'])
    shared = None
    for model, roles in serving.items():
        if len(roles) > 1:
            shared = {'model': model, 'roles': roles}
            break
    # Distinct local models the resolution actually loads -- the downloaded provider model and the
    # entailment judge are two different loads, and the judge is used even under Jev when the
    # cascade is on. Counting only the provider model is what made a local judge vanish from the
    # resource report (the first gate round's second blocking finding).
    validation = rows[2]
    local_models = set()
    if facts['backend'] == 'local' and facts['configured'] and any(
            row['backend'] == 'local' and row['ready'] for row in rows[:2]):
        local_models.add('provider-model')
    if local and (validation['backend'] == 'local' or
                  (validation['backend'] == 'jev' and config.verifier_cascade)):
        local_models.add('local-entailment')
    local_models = len(local_models)
    notes = []
    if shared:
        notes.append('one model (' + shared['model'] + ') serves ' + ' and '.join(shared['roles']) +
                     '; no role needs a model process of its own')
    unavailable = [row['role'] for row in rows if not row['ready'] and not row['fallback']]
    if unavailable:
        notes.append('nothing can serve: ' + ', '.join(unavailable))
    limited = [row['role'] for row in rows if row['limits']]
    if limited:
        notes.append('limited, and says so: ' + ', '.join(limited))
    for enabled, name in ((config.apple_goals, 'Goals'), (config.apple_build, 'Auto')):
        if enabled:
            notes.append(name + (' uses Apple Intelligence; the main model is the fallback'
                                 if apple and apple.get('available') else
                                 ' requested Apple Intelligence, which is unavailable; the main model is the fallback'))
    return {'roles': rows, 'shared': shared, 'resident_local_models': local_models,
            'unavailable': unavailable, 'notes': notes}
