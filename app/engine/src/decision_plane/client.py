"""The reference client for the stdio contract — the host's half, kept here so the contract
has an executable second side rather than one implementation and a description.

A host does not have to use this: it is 60 lines of `subprocess`, and Integra will write its
own so the contract is proven by two independent readers rather than by one shared import.
What this is *for* is the conformance test and the "does the plane work as a subprocess"
question, and it is deliberately dumb — spawn, send one line, read one line back — so that
nothing in it can be mistaken for the contract itself. The contract is `wire.py`.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from . import wire

ROOT = Path(__file__).resolve().parents[2]
SERVE = ROOT / "serve.py"


class ServeError(RuntimeError):
    """The server answered with `ok: false`. Carries the plane's own error type and text."""

    def __init__(self, error_type: str, message: str) -> None:
        super().__init__(f"{error_type}: {message}")
        self.type = error_type
        self.message = message


class DecisionPlaneClient:
    """Spawns `serve.py` and speaks the contract to it, one request per line."""

    def __init__(self, *args: str, python: str | None = None) -> None:
        self.process = subprocess.Popen(
            [python or sys.executable, str(SERVE), *args],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        self._seq = 0

    def ask(self, event: str, state: dict) -> dict:
        """One request, one answer. Raises `ServeError` when the plane refused."""
        self._seq += 1
        req_id = f"c{self._seq}"
        self._write(wire.request(event, state, req_id=req_id))
        answer = self._read()
        if answer.get("id") != req_id:
            raise AssertionError(
                f"asked with id {req_id!r} and got {answer.get('id')!r} back — the server "
                f"is not answering in order, so a pipelined host would mis-attribute a "
                f"verdict to the wrong request"
            )
        if not answer.get("ok"):
            error = answer.get("error") or {}
            raise ServeError(error.get("type", "unknown"), error.get("message", ""))
        return answer

    def _write(self, obj: dict) -> None:
        assert self.process.stdin is not None
        self.process.stdin.write(wire.encode(obj) + "\n")
        self.process.stdin.flush()

    def send_raw(self, line: str) -> dict:
        """Send a line verbatim and read one answer back — the error path's client half.

        A reference client that can only send well-formed requests cannot test what
        happens to a malformed one, and that is the half of the contract a host is most
        likely to trip over: a bad line must come back as a bad line, and the server must
        still be there afterwards.
        """
        assert self.process.stdin is not None
        self.process.stdin.write(line + "\n")
        self.process.stdin.flush()
        return self._read()

    def _read(self) -> dict:
        assert self.process.stdout is not None
        line = self.process.stdout.readline()
        if not line:
            raise AssertionError(
                "the server closed its output without answering — a host must be able to "
                "tell this from a refusal, and it cannot"
            )
        return json.loads(line)

    def close(self) -> int:
        """Close stdin and wait. Returns the server's exit code."""
        if self.process.stdin is not None:
            self.process.stdin.close()
        return self.process.wait(timeout=30)

    def __enter__(self) -> "DecisionPlaneClient":
        return self

    def __exit__(self, *exc) -> None:
        self.close()
