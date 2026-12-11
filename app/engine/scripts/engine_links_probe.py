"""Drive a built engine over the v2 JSONL contract as a host, keyless, to read whether it offers and
calls the vault's own link graph (`note_links` -> `vault.links`). Preserved from tick W6.3 (where it
lived in /tmp) as the half of queue row W6.6 that owed the probe under the repo.

    .venv/bin/python scripts/engine_links_probe.py <engine> <vault> [--no-links] [--assert]

  <engine>   path to an integra-engine binary (a build, or the installed app's copy)
  <vault>    a fixture vault directory (Index.md and Notes/Other.md are what the fixture answers)
  --no-links the host does NOT declare `vault.links` (the capability-gate reading)
  --assert   exit non-zero unless the engine offers note_links exactly when the host declares it, calls
             `vault.links` exactly then, completes the turn, answers with non-blank text, raises no
             error other than the expected refusal, and — when links are required — returns the
             reference host's own link row for Index.md:2

The provider is a local OpenAI-compatible fixture on 127.0.0.1 that refuses streaming and returns one
`note_links` tool call then a final text; the host answers the engine's callbacks against <vault>.
Never scanned with `strings`: a PyInstaller binary archives the literal as bytecode, so the only reading
is the engine being called. Cleanup (engine terminated and waited for, server shut down) runs in a
`finally`, so a failed assertion or an exception leaves no process behind. Re-run lines:
`ops/probes/2026-10-17-built-engine-notelinks-w63.md` and `ops/probes/2026-10-17-note-links-screen-w66.md`.
"""

import json, os, subprocess, sys, threading, http.server, socketserver, time, hashlib

ENGINE = sys.argv[1]
VAULT = sys.argv[2]
WITH_LINKS = "--no-links" not in sys.argv

seen_requests = []
host_calls = []
#: The reference host's own answer to `vault.links`, so the positive assertion can require the row the
#: fixture says exists rather than any row at all.
LINK_PAYLOAD = {"path": "Index.md", "total_outgoing": 2, "total_incoming": 1, "unresolved": 1, "links": [
    {"other": "Notes/Other.md", "path": "Notes/Other.md", "direction": "out", "line": 2,
     "text": "See [[Other]]", "targets": [{"note": "Notes/Other.md"}]},
    {"other": None, "path": None, "direction": "out", "line": 2,
     "text": "and [[Missing]]", "targets": []}]}


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        body = json.loads(raw)
        seen_requests.append(body)
        if body.get("stream"):
            self.send_response(400); self.end_headers(); self.wfile.write(b"{}"); return
        if len([r for r in seen_requests if not r.get("stream")]) == 1:
            msg = {"role": "assistant", "content": None, "tool_calls": [
                {"id": "call_1", "type": "function",
                 "function": {"name": "note_links", "arguments": json.dumps({"path": "Index.md"})}}]}
        else:
            msg = {"role": "assistant", "content": "Linked from the index."}
        out = {"id": "fix", "choices": [{"message": msg, "finish_reason": "stop"}],
               "usage": {"prompt_tokens": 50, "completion_tokens": 10}}
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
        self.wfile.write(json.dumps(out).encode())


srv = socketserver.TCPServer(("127.0.0.1", 0), Handler)
port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

child = None
code = 0
try:
    env = {**os.environ, "FIXTURE_API_KEY": "fixture-only-no-secret"}
    child = subprocess.Popen([ENGINE], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True, env=env)
    msgs = []
    def reader():
        for line in child.stdout:
            try: msgs.append(json.loads(line))
            except Exception: pass
    threading.Thread(target=reader, daemon=True).start()

    def send(obj):
        child.stdin.write(json.dumps(obj) + "\n"); child.stdin.flush()

    caps = ["vault.search", "vault.read", "vault.apply"] + (["vault.links"] if WITH_LINKS else [])
    send({"v": 2, "op": "hello", "id": "1"})
    time.sleep(1.5)
    hello = [m for m in msgs if m.get("id") == "1"]
    send({"v": 2, "op": "session.open", "id": "2", "capabilities": caps, "vault": VAULT,
          "settings": {"provider": "openai-compatible", "base_url": "http://127.0.0.1:%d/v1" % port,
                       "key_env": "FIXTURE_API_KEY", "model": "links-fixture", "verifier": "rules"}})
    time.sleep(2.0)
    opened = [m for m in msgs if m.get("id") == "2"]
    sid = (opened[0].get("result") or {}).get("session_id") if opened and opened[0].get("ok") else None
    if sid:
        send({"v": 2, "op": "turn", "id": "3", "session_id": sid, "message": "What links around Index.md?"})
    deadline = time.time() + 25
    answered = set()
    while time.time() < deadline:
        for m in list(msgs):
            if m.get("type") == "host_request" and m.get("call_id") not in answered:
                answered.add(m.get("call_id")); host_calls.append(m.get("name"))
                name = m.get("name"); args = m.get("arguments") or {}
                if name == "vault.search": result = []
                elif name == "vault.list": result = {"notes": ["Index.md", "Notes/Other.md"]}
                elif name == "vault.grep": result = {"matches": []}
                elif name == "vault.read":
                    try:
                        text = open(os.path.join(VAULT, args.get("path", "")), encoding="utf-8").read()
                    except Exception:
                        text = ""
                    result = {"path": args.get("path"), "content": text, "exists": True,
                              "editor_revision": None, "author": "unknown",
                              "revision": hashlib.sha256(text.encode()).hexdigest()}
                elif name == "vault.links":
                    result = LINK_PAYLOAD
                else: result = {}
                send({"v": 2, "op": "host_response", "id": "h" + str(len(host_calls)),
                      "session_id": sid, "call_id": m.get("call_id"), "result": result})
        if any(m.get("type") == "event" and m.get("event") in ("answer", "final", "turn_end", "done") for m in msgs):
            break
        time.sleep(0.3)
    time.sleep(1.0)

    offered = []
    for r in seen_requests:
        for t in (r.get("tools") or []):
            n = (t.get("function") or {}).get("name")
            if n and n not in offered: offered.append(n)
    hello_caps = ((hello[0].get("result") if hello else {}) or {}).get("capabilities")
    if os.environ.get("DEBUG"):
        for _m in msgs:
            if _m.get("type") in ("error", "answer", "done", "progress") or _m.get("error"):
                print("DBG " + json.dumps(_m)[:800])
    completion_status = next((m.get("status") for m in reversed(msgs) if m.get("type") == "done"), None)
    answer_texts = [m.get("text") for m in msgs if m.get("type") == "answer"]
    tool_events = [m.get("name") for m in msgs if m.get("type") == "tool"]
    # The tool result the engine handed the model: the reference host's own link row, read back out of
    # the request the fixture was sent, so the positive claim is about what was really returned.
    link_rows = []
    for r in seen_requests:
        for m in (r.get("messages") or []):
            if m.get("role") == "tool":
                try: payload = json.loads(m.get("content") or "{}")
                except Exception: continue
                for row in (payload.get("evidence") or []):
                    link_rows.append(row)
    summary = {
        "completion_status": completion_status,
        "answer_texts": answer_texts,
        "tool_events": tool_events,
        "engine": ENGINE,
        "with_vault_links_capability": WITH_LINKS,
        "hello_ok": bool(hello and hello[0].get("ok")),
        "session_opened": bool(sid),
        "provider_requests": len(seen_requests),
        "offers_note_links": "note_links" in offered,
        "offered_tool_count": len(offered),
        "note_links_in_offered": [t for t in offered if t == "note_links"],
        "host_calls_received": host_calls,
        "link_rows": [{"path": row.get("path"), "start_line": row.get("start_line"),
                       "text": row.get("text")} for row in link_rows],
        "message_types": sorted({(m.get("type") or m.get("op") or "?") for m in msgs}),
        "events": [m.get("event") for m in msgs if m.get("type") == "event"][:12],
        "final_texts": [m.get("text") for m in msgs if m.get("type") == "event" and m.get("text")][:4],
        "errors": [m.get("error") for m in msgs if m.get("error")],
        "tool_refusals": [m.get("error") for m in msgs if m.get("error") and "unavailable in this session" in str(m.get("error"))],
    }
    print(json.dumps(summary, indent=1))
    if "--assert" in sys.argv:
        want_links = WITH_LINKS
        answers = [a for a in summary["answer_texts"] if isinstance(a, str) and a.strip()]
        refusals = list(summary["tool_refusals"])
        other_errors = [e for e in summary["errors"] if "unavailable in this session" not in str(e)]
        rows = [row for row in summary["link_rows"]
                if row.get("path") == "Index.md" and row.get("start_line") == 2]
        ok = (summary["session_opened"]
              and summary["offers_note_links"] == want_links
              and summary["completion_status"] == "completed"
              and bool(answers)
              and not other_errors)
        if want_links:
            # The positive case: the op was really called, the engine did not refuse the tool, and the
            # model was handed the reference row (Index.md:2) rather than any row at all.
            ok = (ok and "vault.links" in summary["host_calls_received"] and not refusals
                  and len(rows) >= 1 and "[[Other]]" in str(rows[0].get("text") or ""))
        else:
            # The capability-gate control: the tool is not offered, not called, and the engine's refusal
            # for the call the fixture still makes is the expected reading — not an allowed error.
            ok = (ok and "vault.links" not in summary["host_calls_received"]
                  and summary["offers_note_links"] is False and bool(refusals))
        print("ASSERT", "PASS" if ok else "FAIL", json.dumps({
            "session_opened": summary["session_opened"],
            "offers_note_links": summary["offers_note_links"], "want": want_links,
            "called_vault_links": "vault.links" in summary["host_calls_received"],
            "completion_status": summary["completion_status"],
            "nonblank_answers": answers, "refusals": refusals,
            "link_rows": rows, "errors": summary["errors"]}))
        code = 0 if ok else 1
finally:
    if child is not None:
        try: child.stdin.close()
        except Exception: pass
        child.terminate()
        try: child.wait(timeout=5)
        except Exception:
            try: child.kill()
            except Exception: pass
    try: srv.shutdown()
    except Exception: pass
sys.exit(code)
