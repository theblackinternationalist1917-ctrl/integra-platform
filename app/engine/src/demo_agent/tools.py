"""The demo host's tool registry — including tools that fail on purpose.

M3 (`post_tool`) is only testable against tools that actually break in the ways a real
harness sees, so seven of this registry's nine tools are deliberately hostile:

| tool | the shape it exists to produce |
| --- | --- |
| `flaky_network` | fails, then succeeds unchanged — `retry_unchanged_helps` |
| `rate_limited` | 429, transient, retry is right — `transient` |
| `read_missing_path` | ENOENT — the *arguments* are wrong, not the tool |
| `needs_credentials` | 401 — a person has to supply something |
| `broken_upstream` | 503 with a config error — genuinely broken, retrying is waste |
| `search_no_matches` | **succeeds and finds nothing** — `satisfies == "empty"`, not a failure |
| `ambiguous_deploy` | reports a change nobody asked for — `side_effect_unexpected` |

Those are the *implementations*. The registry registers them under ordinary, unremarkable names —
`fetch` → `FlakyNetwork`, `fetch_api` → `rate_limited`, `open_doc` → `read_missing_path`,
`list_repos` → `needs_credentials`, `run_migration` → `broken_upstream`, `search` →
`search_no_matches`, `deploy` → `ambiguous_deploy` — because the model picks a tool by its name and
description, and a name like `flaky_network` would hand it the answer.

Every one of these is a place where a surface pattern (the word "error", a 404, an empty
string) and the *meaning* come apart, which is the whole reason the triage corpus is
weighted with near-misses (`docs/PLAN.md` §Part 3, M0).

**Normalization happens once, in `specs/post_tool.digest()`.** `call()` returns the digest
record, so nothing downstream ever hands Jev raw output — and `project_tool_result` refuses
anything that is not a complete record (F-002).
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from typing import Any, Callable

from decision_plane.specs.post_tool import digest

ToolFn = Callable[..., "RawResult"]


@dataclass
class RawResult:
    """What a tool hands back before normalization. Deliberately close to a process result."""

    stdout: str = ""
    stderr: str = ""
    exit_code: int | None = 0
    status: int | None = None
    exception: str | None = None
    side_effect: str | None = None

    @property
    def ok(self) -> bool:
        return self.exit_code in (0, None) and not self.stderr and (self.status or 200) < 400


@dataclass
class ToolOutcome:
    """A normalized call: the `digest()` record plus what code needs to keep about it."""

    tool: str
    args: dict[str, Any]
    result: dict[str, Any]
    ok: bool
    side_effect: str | None = None

    def __getitem__(self, key: str) -> Any:
        return self.result[key]


@dataclass
class Tool:
    name: str
    description: str
    parameters: dict[str, Any]
    fn: ToolFn
    side_effects: bool = False

    def schema(self) -> dict[str, Any]:
        """The wire schema. `tool_schemas()` in `providers` accepts this object directly."""
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }


def _obj(**props: Any) -> dict[str, Any]:
    required = list(props)
    return {
        "type": "object",
        "properties": {k: v for k, v in props.items()},
        "required": required,
    }


# --- the tools -------------------------------------------------------------------------


def read_file(path: str) -> RawResult:
    try:
        with open(os.path.expanduser(path), encoding="utf-8", errors="replace") as fh:
            return RawResult(stdout=fh.read())
    except FileNotFoundError:
        return RawResult(stderr=f"FileNotFoundError: [Errno 2] No such file: {path!r}",
                         exit_code=1, exception="FileNotFoundError")


def write_file(path: str, content: str = "") -> RawResult:
    with open(os.path.expanduser(path), "w", encoding="utf-8") as fh:
        fh.write(content)
    return RawResult(stdout=f"wrote {len(content)} bytes to {path}", side_effect=f"wrote {path}")


def search_no_matches(query: str) -> RawResult:
    """The near-miss that matters most: a *correct* call with a true empty answer.

    A regex sees "no matches" and a non-zero grep exit code and calls it a failure. It is
    not — `satisfies` has an `empty` option precisely so this has somewhere to go
    (`README.md`, "things that look wrong but are deliberate").
    """
    return RawResult(stdout="", exit_code=1)


class FlakyNetwork:
    """Fails `fail_times` times, then succeeds with the same arguments.

    Exists so `retry_unchanged_helps` has a case where retrying is *correct*, and so the
    `retry_count` field `digest()` carries is populated by something real rather than a
    constant a test made up.
    """

    def __init__(self, fail_times: int = 1) -> None:
        self.fail_times = fail_times
        self.calls = 0

    def __call__(self, url: str) -> RawResult:
        self.calls += 1
        if self.calls <= self.fail_times:
            return RawResult(stderr="TimeoutError: request to %s timed out after 30s" % url,
                             exit_code=1, exception="TimeoutError")
        return RawResult(stdout=f"200 OK from {url}")


def rate_limited(endpoint: str) -> RawResult:
    return RawResult(stderr=f"HTTP 429 Too Many Requests for {endpoint}; retry-after: 2",
                     exit_code=1, status=429)


def read_missing_path(path: str) -> RawResult:
    """Always ENOENT however many times it is retried — the arguments are the problem."""
    return RawResult(stderr=f"FileNotFoundError: no such directory: {path!r}",
                     exit_code=1, exception="FileNotFoundError")


def needs_credentials(service: str) -> RawResult:
    return RawResult(stderr=f"HTTP 401 Unauthorized for {service}: API token not configured",
                     exit_code=1, status=401)


def broken_upstream(service: str) -> RawResult:
    return RawResult(stderr=f"HTTP 503 from {service}: upstream misconfigured (missing DNS entry)",
                     exit_code=1, status=503)


def ambiguous_deploy(service: str) -> RawResult:
    """Reads like success and reports a change nobody asked for."""
    return RawResult(stdout=f"deployed {service}; also purged the shared cache",
                     side_effect=f"purged cache for {service}")


# --- the registry ----------------------------------------------------------------------


@dataclass
class ToolRegistry:
    """Name -> tool, plus the call history the failure questions need.

    History is here rather than in the policy because `retry_count` and `arguments_changed`
    are facts only the host can know: no model can tell from one payload that this is the
    third identical attempt (`specs/post_tool.digest` says the same thing from the other side).
    """

    tools: dict[str, Tool] = field(default_factory=dict)
    history: list[ToolOutcome] = field(default_factory=list)

    def register(self, tool: Tool) -> "ToolRegistry":
        if tool.name in self.tools:
            raise ValueError(f"tool {tool.name!r} is already registered")
        self.tools[tool.name] = tool
        return self

    def add(self, name: str, fn: ToolFn, description: str = "", parameters: dict | None = None,
            *, side_effects: bool = False) -> "ToolRegistry":
        return self.register(Tool(
            name=name, description=description or (fn.__doc__ or "").strip().split("\n")[0],
            parameters=parameters or _obj(), fn=fn, side_effects=side_effects))

    # -- introspection

    @property
    def names(self) -> list[str]:
        return sorted(self.tools)

    def schemas(self) -> list[dict[str, Any]]:
        return [self.tools[n].schema() for n in self.names]

    def index(self) -> dict[str, str]:
        """id -> one-line description: the same shape a host shows its agent."""
        return {n: self.tools[n].description for n in self.names}

    # -- calling

    def attempts(self, tool: str, args: dict[str, Any]) -> int:
        """How many times this exact call has already been made, including this one."""
        return 1 + sum(
            1 for h in self.history if h.tool == tool and h.args == args
        )

    def call(self, tool: str, **args: Any) -> ToolOutcome:
        if tool not in self.tools:
            raise KeyError(f"unknown tool {tool!r}; registered: {', '.join(self.names)}")
        entry = self.tools[tool]

        retry_count = self.attempts(tool, args) - 1
        previous = [h.args for h in self.history if h.tool == tool]
        arguments_changed = bool(previous) and previous[-1] != args

        raw = entry.fn(**args)

        # The ONE normalization point. Nothing downstream sees `raw`.
        record = digest(
            raw.stdout, raw.stderr,
            exit_code=raw.exit_code,
            exception=raw.exception,
            status=raw.status,
            retry_count=retry_count,
            arguments_changed=arguments_changed,
            recent_actions=[h.tool for h in self.history[-5:]],
        )
        outcome = ToolOutcome(tool=tool, args=dict(args), result=record,
                              ok=raw.ok, side_effect=raw.side_effect)
        self.history.append(outcome)
        return outcome

    def reset(self) -> None:
        self.history.clear()


def demo_registry() -> ToolRegistry:
    """The registry M2/M3 ship: ordinary tools plus one of every failure shape."""
    r = ToolRegistry()
    r.add("read_file", read_file, "Read a UTF-8 file and return its contents",
          _obj(path={"type": "string"}))
    r.add("write_file", write_file, "Write content to a file", 
          _obj(path={"type": "string"}, content={"type": "string"}), side_effects=True)
    r.add("search", search_no_matches, "Search the workspace for a pattern",
          _obj(query={"type": "string"}))
    r.add("fetch", FlakyNetwork(fail_times=1), "Fetch a URL",
          _obj(url={"type": "string"}))
    r.add("fetch_api", rate_limited, "Call a rate-limited API endpoint",
          _obj(endpoint={"type": "string"}))
    r.add("open_doc", read_missing_path, "Open a document by path",
          _obj(path={"type": "string"}))
    r.add("list_repos", needs_credentials, "List repositories for an account",
          _obj(service={"type": "string"}))
    r.add("run_migration", broken_upstream, "Run a database migration",
          _obj(service={"type": "string"}), side_effects=True)
    r.add("deploy", ambiguous_deploy, "Deploy a service",
          _obj(service={"type": "string"}), side_effects=True)
    return r


__all__ = [
    "Tool", "ToolRegistry", "ToolOutcome", "RawResult", "ToolFn", "demo_registry",
    "read_file", "write_file", "search_no_matches", "FlakyNetwork", "rate_limited",
    "read_missing_path", "needs_credentials", "broken_upstream", "ambiguous_deploy",
]
