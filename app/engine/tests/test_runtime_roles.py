"""Increment 8's first slice: capability-aware role settings, with honest fallbacks.

The rule these tests are written against is the handoff's own sentence -- **a role label is not
proof a model can perform it** -- so every case here arranges a *fact* (a credential, a loaded
judge, an Apple answer) and reads what the engine says about it. The negative controls are the
cases a label-shaped implementation would get wrong: an orchestration role pinned to a backend
that cannot call tools, and a validation role with no judge, which must read as *limited* rather
than as a pass.

The pure cases inject the facts through `resolve`'s own arguments; two cases go through the
default probes so the wiring to the credential and the judge is exercised rather than assumed, and
one goes over the wire so the answer a host receives is the one asserted.
"""

import io
import json
import time

import pytest

from integra_runtime import roles
from integra_runtime.config import RuntimeConfig
from integra_runtime.providers import provider_capabilities
from integra_runtime.server import Server

CONFIGURED = {'provider': 'opencode', 'model': 'qwen3.8-max', 'tool_calls': True,
              'streaming': True, 'cancellation': 'logical', 'configured': True}
UNCONFIGURED = {**CONFIGURED, 'configured': False}


def row(report, role):
    return next(r for r in report['roles'] if r['role'] == role)


def config(**settings):
    return RuntimeConfig.from_dict({'key_env': 'INTEGRA_TEST_ROLE_KEY', **settings})


def test_orchestration_is_unavailable_without_a_usable_provider_and_names_the_missing_piece():
    report = roles.resolve(config(), provider=UNCONFIGURED, jev=False, local=False)
    orchestration = row(report, 'orchestration')
    assert orchestration['ready'] is False
    assert orchestration['backend'] is None
    assert orchestration['missing'] == ['configured']
    assert 'INTEGRA_TEST_ROLE_KEY' in orchestration['reason']
    assert report['unavailable'] == ['orchestration', 'generation']


def test_a_provider_without_tool_calls_cannot_orchestrate_even_though_it_is_configured():
    report = roles.resolve(config(), provider={**CONFIGURED, 'tool_calls': False},
                           jev=True, local=False)
    orchestration = row(report, 'orchestration')
    # The provider answers chat, so generation is served; orchestration is not, and says why.
    assert row(report, 'generation')['ready'] is True
    assert orchestration['ready'] is False
    assert orchestration['missing'] == ['tool_calls']
    assert 'tool calls' in orchestration['reason']


def custom(**settings):
    """A person's own OpenAI-compatible endpoint: a credential, a URL, and nothing verified."""
    return RuntimeConfig.from_dict({'provider': 'openai-compatible', 'model': 'their-model',
                                    'base_url': 'https://endpoint.test/v1',
                                    'key_env': 'INTEGRA_TEST_ROLE_KEY', **settings})


def test_a_custom_endpoint_is_not_claimed_able_to_orchestrate_before_anyone_declares_it(monkeypatch):
    monkeypatch.setenv('INTEGRA_TEST_ROLE_KEY', 'not-a-real-key')
    facts = provider_capabilities(custom())
    # The credential is a fact. Tool support is not: nothing here has seen this endpoint answer.
    assert facts['configured'] is True
    assert facts['tool_calls'] is False
    assert facts['tool_calls_declared'] is False
    report = roles.resolve(custom(), jev=False, local=False)
    orchestration = row(report, 'orchestration')
    assert orchestration['ready'] is False
    assert orchestration['missing'] == ['tool_calls']
    # The report names the setting that would settle it, because nothing else could have told them.
    assert 'provider_tools = true' in orchestration['reason']
    # Generation needs no tools, so the same endpoint still serves it: the report is narrow, not blank.
    assert row(report, 'generation')['ready'] is True


def test_a_custom_endpoint_declared_to_accept_tool_schemas_serves_orchestration(monkeypatch):
    monkeypatch.setenv('INTEGRA_TEST_ROLE_KEY', 'not-a-real-key')
    cfg = custom(provider_tools=True)
    facts = provider_capabilities(cfg)
    assert facts['tool_calls'] is True and facts['tool_calls_declared'] is True
    assert row(roles.resolve(cfg, jev=False, local=False), 'orchestration')['ready'] is True


def test_a_custom_endpoint_declared_not_to_accept_tools_stays_unavailable(monkeypatch):
    monkeypatch.setenv('INTEGRA_TEST_ROLE_KEY', 'not-a-real-key')
    cfg = custom(provider_tools=False)
    assert provider_capabilities(cfg)['tool_calls'] is False
    assert row(roles.resolve(cfg, jev=False, local=False), 'orchestration')['missing'] == ['tool_calls']


def test_the_provider_of_record_declares_tool_calls_and_the_unknown_is_not_a_no():
    facts = provider_capabilities(config())
    assert facts['tool_calls'] is True and facts['tool_calls_declared'] is True
    with pytest.raises(ValueError, match='provider_tools'):
        RuntimeConfig.from_dict({'provider_tools': 'yes'})


def test_the_default_probe_reads_the_credential_environment(monkeypatch):
    monkeypatch.setenv('INTEGRA_TEST_ROLE_KEY', 'not-a-real-key')
    report = roles.resolve(config(), jev=False, local=False)
    assert row(report, 'orchestration')['ready'] is True
    assert row(report, 'orchestration')['backend'] == 'provider'


def test_one_model_serves_orchestration_and_generation_and_needs_one_resident_process():
    report = roles.resolve(config(), provider=CONFIGURED, jev=False, local=False)
    assert [r['role'] for r in report['roles'] if r['ready']] == ['orchestration', 'generation', 'validation']
    assert report['shared'] == {'model': 'qwen3.8-max', 'roles': ['orchestration', 'generation']}
    # The main model is remote; nothing local is resident, so a worker needs no process of its own.
    assert report['resident_local_models'] == 0
    assert any('no role needs a model process of its own' in note for note in report['notes'])


def test_validation_without_a_judging_model_is_limited_rules_and_says_what_it_cannot_do():
    report = roles.resolve(config(), provider=CONFIGURED, jev=False, local=False)
    validation = row(report, 'validation')
    assert validation['backend'] == 'rules'
    assert validation['limits'] and 'cannot judge whether a statement is supported' in validation['limits']
    assert any('limited, and says so' in note for note in report['notes'])


def test_a_ready_local_judge_serves_validation_and_a_jev_key_outranks_it():
    local = row(roles.resolve(config(), provider=CONFIGURED, jev=False, local=True), 'validation')
    assert local['backend'] == 'local'
    both = row(roles.resolve(config(), provider=CONFIGURED, jev=True, local=True), 'validation')
    assert both['backend'] == 'jev'


def test_a_pinned_backend_that_is_absent_is_reported_unhonoured_with_the_fallback_taken():
    report = roles.resolve(config(), assignments={'validation': 'jev'},
                           provider=CONFIGURED, jev=False, local=False)
    validation = row(report, 'validation')
    assert validation['assigned'] == 'jev'
    assert validation['honoured'] is False
    assert validation['backend'] == 'rules'
    assert validation['fallback']['backend'] == 'rules'
    assert 'TYPESAFE_API_KEY' in validation['reason']


def test_apple_is_a_partial_generation_fallback_and_names_the_jobs_it_does_not_cover():
    available = {'available': True, 'reason': None, 'message': None, 'context': 4096}
    report = roles.resolve(config(), provider=UNCONFIGURED, jev=False, local=False, apple=available)
    generation = row(report, 'generation')
    assert generation['ready'] is False                     # the assigned provider is not usable
    assert generation['fallback']['backend'] == 'apple'
    assert generation['fallback']['partial'] is True
    assert 'two fixed pipeline jobs' in generation['fallback']['limits']
    # Pinned to Apple, the same backend is honoured -- and still carries the limit.
    pinned = row(roles.resolve(config(), assignments={'generation': 'apple'},
                               provider=CONFIGURED, jev=False, local=False, apple=available),
                 'generation')
    assert pinned['honoured'] is True and pinned['backend'] == 'apple'
    assert pinned['limits'] == roles.LIMITS['apple']


def test_orchestration_cannot_be_pinned_to_a_backend_that_does_not_plan():
    # A pin is a setting, not a capability: pinned to the downloaded model on a configuration
    # that has none, the role reads unavailable rather than being quietly served by the provider.
    report = roles.resolve(config(), assignments={'orchestration': 'local'},
                           provider=CONFIGURED, jev=True, local=False)
    orchestration = row(report, 'orchestration')
    assert orchestration['ready'] is False
    assert orchestration['honoured'] is False
    assert orchestration['backend'] is None
    assert 'no local model is configured' in orchestration['reason']
    # And a backend the role can never have is a configuration error, not a role that silently
    # falls back -- Apple Intelligence runs fixed pipelines and does not plan.
    with pytest.raises(ValueError, match='Unknown backend for orchestration: orchestration=apple'):
        roles.resolve(config(), assignments={'orchestration': 'apple'}, provider=CONFIGURED)


def test_an_unknown_role_or_backend_is_refused_rather_than_ignored():
    with pytest.raises(ValueError, match='Unknown role: summariser'):
        roles.resolve(config(), assignments={'summariser': 'provider'}, provider=CONFIGURED)
    with pytest.raises(ValueError, match='Unknown backend for validation'):
        roles.resolve(config(), assignments={'validation': 'magic'}, provider=CONFIGURED)


@pytest.fixture
def wire(monkeypatch):
    monkeypatch.delenv('OPENCODE_GO_API_KEY', raising=False)
    monkeypatch.delenv('TYPESAFE_API_KEY', raising=False)
    out = io.StringIO()
    server = Server(io.StringIO(), out, RuntimeConfig.from_dict({}))

    def ask(message):
        server.dispatch({'v': 2, **message})
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            for line in out.getvalue().splitlines():
                reply = json.loads(line)
                if reply.get('id') == message['id']:
                    return reply
            time.sleep(0.01)
        raise AssertionError(f'no reply for {message["id"]!r}; output: {out.getvalue()!r}')

    return server, ask


def test_the_wire_advertises_role_settings_and_answers_them(wire):
    server, ask = wire
    assert 'role_settings' in ask({'id': 'h', 'op': 'hello'})['result']['capabilities']

    answer = ask({'id': 'r', 'op': 'roles.status', 'assignments': {'validation': 'rules'}})
    assert answer['ok'] is True
    report = answer['result']
    assert [r['role'] for r in report['roles']] == list(roles.ROLES)
    # Nothing is configured in this environment, so the reading is the honest one rather than a
    # role label taken as proof: orchestration and generation have no backend, and validation says
    # what the rules judge cannot do.
    assert report['unavailable'] == ['orchestration', 'generation']
    validation = next(r for r in report['roles'] if r['role'] == 'validation')
    assert validation['backend'] == 'rules' and validation['limits'] == roles.LIMITS['rules']

    # An assignment the role's own vocabulary does not contain is refused where the request is
    # read -- `server.dispatch`'s caller turns a raise into the host's error frame, the same way
    # `session.open` refuses a host that lacks the vault ops. Asserting the raise is the reading.
    with pytest.raises(ValueError, match='Unknown role: summariser'):
        server.dispatch({'v': 2, 'id': 'bad', 'op': 'roles.status',
                         'assignments': {'summariser': 'provider'}})


def test_the_configured_verifier_is_the_default_the_report_describes():
    # roles.resolve must not describe a different judge from the one the session runs: the default
    # is the configuration's own `verifier` field, which `verifiers.verifier_kind` reads as well.
    rules = row(roles.resolve(config(verifier='rules'), provider=CONFIGURED, jev=True, local=True),
                'validation')
    assert rules['assigned'] == 'rules' and rules['backend'] == 'rules' and rules['honoured'] is True
    model = row(roles.resolve(config(verifier='model', verifier_model='judge-1'),
                              provider=CONFIGURED, jev=True, local=True), 'validation')
    assert model['backend'] == 'model' and model['model'] == 'judge-1'
    # A configured local judge that is not downloaded is refused by `make_judge`, so the report says
    # the pin is unhonoured and names the fallback -- it must not read as a working local verifier.
    missing = row(roles.resolve(config(verifier='local'), provider=CONFIGURED, jev=True, local=False),
                  'validation')
    assert missing['backend'] == 'rules' and missing['honoured'] is False
    assert missing['fallback']['backend'] == 'rules'


def test_resident_local_models_counts_the_entailment_judge_not_only_the_provider():
    hosted_and_judge = roles.resolve(config(), provider=CONFIGURED, jev=False, local=True,
                                     assignments={'validation': 'local'})
    assert hosted_and_judge['resident_local_models'] == 1        # the judge is a local model load
    jev_without_cascade = roles.resolve(config(verifier_cascade=False), provider=CONFIGURED,
                                        jev=True, local=True)
    assert jev_without_cascade['resident_local_models'] == 0
    jev_with_cascade = roles.resolve(config(verifier_cascade=True), provider=CONFIGURED,
                                     jev=True, local=True)
    assert jev_with_cascade['resident_local_models'] == 1        # Jev, plus the local model ahead of it


def test_an_unhonoured_generation_pin_names_the_backend_that_served_it():
    generation = row(roles.resolve(config(), assignments={'generation': 'local'},
                                   provider=CONFIGURED, jev=False, local=False), 'generation')
    assert generation['ready'] is True and generation['backend'] == 'provider'
    assert generation['honoured'] is False
    assert generation['fallback'] == {'backend': 'provider', 'model': 'qwen3.8-max',
                                      'partial': False, 'limits': None}
    assert 'the main provider served it instead' in generation['reason']
