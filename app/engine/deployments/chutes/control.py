"""Explicit private-chute on/off control. No deletion or redeployment fees.

Use a management key through CHUTES_MANAGEMENT_KEY and a UUID through CHUTES_ID.
The session command disables the chute on exit, including Ctrl-C. Remote idle
shutdown is the fallback if this local process is killed or loses connectivity.
"""
import argparse
import json
import os
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

PRIVATE_STATE = Path.home() / '.local/share/integra-chutes'


def request(method, payload=None, *, warmup=False):
    chute_id = str(uuid.UUID(os.environ.get("CHUTES_ID") or
                            json.loads((PRIVATE_STATE / 'deployment.json').read_text())['chute_id']))
    key = os.environ.get("CHUTES_MANAGEMENT_KEY") or (PRIVATE_STATE / 'management.key').read_text().strip()
    req = urllib.request.Request(
        ("https://api.chutes.ai/chutes/warmup/" + chute_id + "?quick=true") if warmup
        else "https://api.chutes.ai/chutes/" + chute_id,
        data=json.dumps(payload).encode() if payload is not None else None,
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        method=method,
    )
    # Do not follow redirects with an administrative credential.
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    with urllib.request.build_opener(NoRedirect).open(req, timeout=30) as response:
        return json.load(response)


def set_enabled(enabled):
    data = request("PUT", {"disabled": not enabled, "max_instances": 1,
                           "shutdown_after_seconds": 60})
    if data.get("disabled") is not (not enabled):
        raise RuntimeError("Chutes did not confirm the requested disabled state")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["status", "on", "off", "session"])
    parser.add_argument("--minutes", type=int, default=5,
                        help="session duration including cold start, 1–10 minutes (default 5)")
    args = parser.parse_args()
    if not 1 <= args.minutes <= 10:
        parser.error("--minutes must be between 1 and 10")
    try:
        if args.action == "status":
            data = request("GET")
            print(json.dumps({k: data.get(k) for k in
                              ["chute_id", "name", "disabled", "hot", "max_instances",
                               "shutdown_after_seconds"]}, indent=2))
        elif args.action == "off":
            set_enabled(False)
            print("Disabled. Chutes accepted the stop request; verify status before leaving.")
        elif args.action == "on":
            set_enabled(True)
            state = request('GET', warmup=True)
            print("Remote startup requested:", state.get('status', 'unknown'))
            print("Idle timeout: 60 seconds. Cold starts may need time/capacity.")
            print("Run off to block further requests, or use session for a timed window.")
        else:
            # Include enable in try/finally: even an uncertain enable response merits a stop.
            try:
                set_enabled(True)
                state = request('GET', warmup=True)
                print("Remote startup requested:", state.get('status', 'unknown'))
                print(f"Enabled for {args.minutes} minutes. Use Integra now; Ctrl-C stops early.", flush=True)
                end = time.monotonic() + args.minutes * 60
                while time.monotonic() < end:
                    time.sleep(min(1, max(0, end - time.monotonic())))
            finally:
                set_enabled(False)
                print("Disabled.")
    except KeyboardInterrupt:
        return
    except urllib.error.HTTPError as exc:
        raise SystemExit(f"Chutes returned HTTP {exc.code}. No credentials or response body logged.")
    except (KeyError, ValueError) as exc:
        raise SystemExit("Set CHUTES_ID to the deployment UUID and CHUTES_MANAGEMENT_KEY to a management key.") from exc
    except Exception:
        raise SystemExit("Could not confirm Chutes state. Check connectivity and disable in My Chutes if needed.")


if __name__ == "__main__":
    main()
