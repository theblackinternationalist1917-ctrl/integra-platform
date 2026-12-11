# Upstream key probe — 2026-09-18 07:06:55Z

**Question:** can this lane launch the Q22 clean M4 re-run? (`bench/run.py` needs
`OPENCODE_GO_API_KEY`; the lane's `.env` was created for the *Jev* key, not the bench's.)

**Answer: no.** The provider credential is present in neither `.env` nor this lane's
environment, so the probe could not make a single live call — 0/4 on both providers of record.

## The probe

`/tmp/q22_probe.py`, written `07:06:55Z` and run immediately after (its own mtime is the
observation time; the probe writes nothing into the repository):

```python
import sys, time
sys.path.insert(0, "src")
from decision_plane.env import load_dotenv
from demo_agent.providers import OpenCodeGoProvider

print("env keys loaded:", len(load_dotenv()))
N = 4
for model in ("qwen3.8-max", "glm-5.3"):
    p = OpenCodeGoProvider(model)
    ok = 0
    for i in range(N):
        try:
            p.complete([{"role": "user", "content": "Reply with the single word: ok"}])
            ok += 1
        except Exception as exc:
            print(f"  {model} call {i}: FAIL {type(exc).__name__}: {str(exc)[:140]}")
    print(f"{model}: {ok}/{N} ok")
```

Run as `PYTHONPATH=src .venv/bin/python /tmp/q22_probe.py`.

## Output, verbatim

```text
env keys loaded: 1
  qwen3.8-max call 0: FAIL RuntimeError: OPENCODE_GO_API_KEY is not set and no api_key was passed. The provider is live-only; tests must inject `http_post` and never reach this path
  qwen3.8-max call 1: FAIL RuntimeError: OPENCODE_GO_API_KEY is not set and no api_key was passed. ...
  qwen3.8-max call 2: FAIL RuntimeError: OPENCODE_GO_API_KEY is not set and no api_key was passed. ...
  qwen3.8-max call 3: FAIL RuntimeError: OPENCODE_GO_API_KEY is not set and no api_key was passed. ...
qwen3.8-max: 0/4 ok, 0.0s total
  glm-5.3 call 0: FAIL RuntimeError: OPENCODE_GO_API_KEY is not set and no api_key was passed. ...
  glm-5.3 call 1: FAIL RuntimeError: OPENCODE_GO_API_KEY is not set and no api_key was passed. ...
  glm-5.3 call 2: FAIL RuntimeError: OPENCODE_GO_API_KEY is not set and no api_key was passed. ...
  glm-5.3 call 3: FAIL RuntimeError: OPENCODE_GO_API_KEY is not set and no api_key was passed. ...
glm-5.3: 0/4 ok, 0.0s total
```

`loaded 1` is `load_dotenv()`'s count of the names it set from `.env`: the file holds exactly
one key, `TYPESAFE_API_KEY`. None of the eight attempts reached the network — each raised before
the request — so this probe says nothing at all about upstream *health*, only that the lane has
no credential to reach it with.

## The half anyone can re-check offline (no key needed)

- `grep -c '=' .env` → `1`; `sed 's/=.*/=<redacted>/' .env` → `TYPESAFE_API_KEY=<redacted>`.
- `src/demo_agent/providers.py:50` — `KEY_ENV = "OPENCODE_GO_API_KEY"`, read at
  `OpenCodeGoProvider.__init__` from `os.environ.get(KEY_ENV, "")` (`:185`), so an exported
  key would win over the file; neither source has it here.
- `env | grep -i 'opencode'` → nothing (the environment carries `TYPESAFE_API_KEY`,
  `NOUS_API_KEY`, `VENICE_API_KEY`, `CHEAPER_INFERENCE_API_KEY` — none of them this one).
- `bench/run.py:308` already takes `--env-file` for exactly this case.

**Consequence:** Q22 cannot be started by this lane. One line — `OPENCODE_GO_API_KEY=…` in
`.env` (mode 600, gitignored) — unblocks it; the 20:32Z and 01:35Z M4 runs had it exported in
the shell that launched them.
