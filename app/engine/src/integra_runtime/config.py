"""Runtime configuration, resolved once; credentials never travel over the UI protocol."""
from dataclasses import dataclass, asdict, field, fields
from pathlib import Path
import os
import re
import tomllib
import math


@dataclass(frozen=True)
class RuntimeConfig:
    provider: str = 'opencode'
    base_url: str = 'https://opencode.ai/zen/go/v1'
    key_env: str = 'OPENCODE_GO_API_KEY'
    model: str = 'qwen3.8-max'
    escalation_model: str = ''
    #: Whether this endpoint accepts tool schemas. The engine declares it for the providers it has
    #: itself verified (`opencode`, `local`); a custom `openai-compatible` endpoint is the person's own
    #: server, so it stays undeclared (`None` is not `False`) until set here -- and an undeclared
    #: endpoint is reported as unable to orchestrate rather than assumed to manage it. It changes no
    #: request: tool schemas are sent whenever a turn carries tools.
    provider_tools: bool | None = None
    #: The model research steps run on, through the same provider and key; '' = the main model.
    research_model: str = ''
    #: Model requests a research run may make when its start names no limit; 0 = no limit.
    research_max_requests: int = 12
    timeout: float = 60
    max_turns: int = 12                # 0 = no limit
    max_recoveries: int = 3
    max_same_retries: int = 2
    max_input_chars: int = 120000      # 0 = no hard limit (compacts at the default window)
    #: Per request, reasoning included. An answer that reaches it is continued, not cut (engine.CONTINUE).
    max_output_tokens: int = 16384
    # Per request. A request is already bounded by max_turns x max_input_chars (about 240k tokens);
    # this stops a runaway one well before that. It is not per session: the apps keep a session
    # open for as long as a vault is, and a lifetime cap would stop the assistant after a few requests.
    max_turn_tokens: int = 200000      # 0 = no limit
    # Search by meaning as well as by keywords, once the search model is downloaded (search.prepare)
    # and the host can list its notes. Each vault is indexed once, in the background.
    meaning_search: bool = True
    #: Seconds a request may take, 0 = no limit (the default): a long answer still being written is not
    #: cut off by the clock. A stalled provider is caught by `timeout`, a runaway turn by max_turn_tokens.
    turn_timeout: float = 0
    shell_timeout: float = 30
    #: Characters of a command's output or a page kept in the conversation; the rest is saved to a
    #: file in the session workspace that the model can search (engine.Session.spill).
    max_tool_chars: int = 8000
    jev_timeout: float = 20
    #: Which evaluated Jev model answers the judgments. Empty means the backend's moving
    #: `jev-latest` alias. A version pinned here is the model of record: a judgment reports the
    #: one that answered and says outright when the backend served a different one, so a receipt
    #: cannot claim a pinned version that the alias answered in its place (judgments.py). Pin a
    #: version only after a comparison has shown it behaves like the alias on this task.
    jev_model: str = ''
    #: Who checks the assistant's work: 'auto' (Jev when its key is available, else the built-in
    #: model when present, else rules), 'jev', 'model' (any OpenAI-compatible endpoint), 'rules'
    #: (fixed checks, no model and no key) or 'local' (rules plus the built-in entailment model,
    #: nli.py). See verifiers.py.
    verifier: str = 'auto'
    verifier_base_url: str = 'http://localhost:11434/v1'
    verifier_model: str = ''
    verifier_key_env: str = ''
    #: With Jev and the local model both available, an answer the local model supports with
    #: p >= 0.99 is accepted without asking Jev (verifiers.CascadeJudgments).
    verifier_cascade: bool = True
    #: How web pages are read: 'auto' = Expand's Iris and X-Ray when EXPAND_API_KEY is saved, else
    #: the built-in reader; 'builtin' = the built-in reader always (webread.py).
    web_reader: str = 'auto'
    trace_path: str = ''
    #: Prices per million tokens by model name — {"model": {input, cached_input, output}} — for models
    #: metering.LIST_PRICES does not know or prices it has wrong. Without one a model's cost is unknown.
    prices: dict = field(default_factory=dict)
    capture_content: bool = False
    #: Jobs given to Apple Intelligence on this Mac instead of the main model, each by its own
    #: pipeline built for a small on-device model (goals_apple.py, build_apple.py). The main model
    #: still does everything else, and these too whenever Apple Intelligence cannot.
    apple_goals: bool = False
    apple_build: bool = False
    #: With provider `local`: the downloaded model file (a .gguf the GUI fetched), run by
    #: local_server.py. The GUI's main process sets it; the page names only the model.
    local_model_path: str = ''
    #: With provider `openai-compatible` at a private Chutes deployment: its UUID. Requests then
    #: switch the deployment on when they need it and off once nothing has used it (chutes_power.py).
    chutes_id: str = ''

    @classmethod
    def load(cls, filename: str | None = None):
        path = Path(filename or os.environ.get('INTEGRA_RUNTIME_CONFIG',
                    '~/.config/integra/runtime.toml')).expanduser()
        raw = tomllib.loads(path.read_text()) if path.exists() else {}
        values = raw.get('runtime', raw)
        return cls.from_dict(values)

    @classmethod
    def from_dict(cls, values):
        unknown = set(values) - {f.name for f in fields(cls)}
        if unknown:
            raise ValueError('Unknown runtime settings: ' + ', '.join(sorted(unknown)))
        result = cls(**values)
        if result.provider not in ('opencode', 'openai-compatible', 'local', 'chatgpt-plan', 'claude-plan'):
            raise ValueError('provider must be opencode, openai-compatible, local, chatgpt-plan or claude-plan')
        if result.provider_tools is not None and type(result.provider_tools) is not bool:
            raise ValueError('provider_tools must be true, false or unset')
        if result.provider == 'local' and not str(result.local_model_path).endswith('.gguf'):
            raise ValueError('A local provider needs local_model_path: a downloaded .gguf model')
        unlimited = {'max_turns', 'max_input_chars', 'max_turn_tokens', 'turn_timeout', 'research_max_requests'}
        for key in ('max_turns', 'max_recoveries', 'max_same_retries', 'max_input_chars',
                    'max_output_tokens', 'max_turn_tokens', 'timeout', 'turn_timeout',
                    'shell_timeout', 'max_tool_chars', 'jev_timeout', 'research_max_requests'):
            if type(getattr(result, key)) not in (int, float) or not math.isfinite(getattr(result, key)) or getattr(result, key) < 0 or (getattr(result, key) == 0 and key not in unlimited):
                raise ValueError(f'{key} must be nonnegative' if key in unlimited else f'{key} must be positive')
        for key in ('max_turns', 'max_recoveries', 'max_same_retries', 'max_input_chars', 'max_output_tokens', 'max_turn_tokens', 'max_tool_chars', 'research_max_requests'):
            if type(getattr(result, key)) is not int:
                raise ValueError(f'{key} must be an integer')
        if not result.model or not result.key_env:
            raise ValueError('model and key_env are required')
        from .credentials import endpoint_host, check_name
        check_name(result.key_env)
        endpoint_host(result.base_url)          # https://, or http:// to this machine only
        if result.verifier not in ('auto', 'jev', 'model', 'rules', 'local'):
            raise ValueError('verifier must be auto, jev, model, rules or local')
        if result.verifier == 'model':
            if not result.verifier_model:
                raise ValueError('A model verifier needs verifier_model')
            endpoint_host(result.verifier_base_url)
        if result.web_reader not in ('auto', 'builtin'):
            raise ValueError('web_reader must be auto or builtin')
        if not isinstance(result.jev_model, str):
            raise ValueError('jev_model must be a string')
        if result.jev_model.strip() != result.jev_model:
            raise ValueError('jev_model must not carry surrounding whitespace')
        if result.jev_model and not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,63}', result.jev_model):
            raise ValueError('jev_model must look like a model id, not a sentence')
        if type(result.verifier_cascade) is not bool:
            raise ValueError('verifier_cascade must be true or false')
        if type(result.meaning_search) is not bool:
            raise ValueError('meaning_search must be true or false')
        for key in ('apple_goals', 'apple_build'):
            if type(getattr(result, key)) is not bool:
                raise ValueError(f'{key} must be true or false')
        if result.verifier_key_env:
            check_name(result.verifier_key_env)
        if result.chutes_id and (result.provider != 'openai-compatible' or not re.fullmatch(
                r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', result.chutes_id)
                or not endpoint_host(result.base_url).endswith('.chutes.ai')):
            raise ValueError('chutes_id must be the UUID of the openai-compatible *.chutes.ai deployment in base_url')
        if not isinstance(result.prices, dict) or not all(
                isinstance(name, str) and isinstance(rate, dict) and set(rate) == {'input', 'cached_input', 'output'}
                and all(type(v) in (int, float) and math.isfinite(v) and v >= 0 for v in rate.values())
                for name, rate in result.prices.items()):
            raise ValueError('prices must map model names to {input, cached_input, output} per million tokens')
        return result

    def public(self):
        return asdict(self)
