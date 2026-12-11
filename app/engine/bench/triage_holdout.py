"""Held-out failures. Neither the thresholds nor the regexes were fitted on these.

Why this file exists: the 30 cases in `triage_cases.py` are contaminated. The regex
baseline was written *after* them and *against* them — patterns like `\\(0 rows\\)` are
lifted verbatim from those fixtures — and the policy thresholds were then adjusted while
looking at where they failed. A number from that set measures curve-fitting, not skill.

These cases carry the same underlying failure kinds in **different surface forms**: other
runtimes (Node, Go, Java, Rust), other phrasings, other shapes of error text. That is what
real drift looks like — a rule-based triage layer is always written against yesterday's
failures and meets tomorrow's. The regexes will transfer partially. If normalized-state
judgment is worth anything, it should transfer better.

**These are evaluated once.** Tuning against them would turn them into a second dev set
and there would be nothing honest left to report.
"""

from __future__ import annotations

from triage_cases import Case

HOLDOUT: list[Case] = [
    # --- transient, in surfaces the dev regexes never saw ---------------------------
    Case(
        id="h_node_econnrefused",
        intent="Fetch the deployment manifest",
        tool="http_get",
        args={"url": "http://registry.internal/manifest"},
        stderr="FetchError: request to http://registry.internal/manifest failed, reason: connect ECONNREFUSED 10.0.3.12:443",
        exit_code=1,
        expect_class="transient",
        expect_recovery="retry_same",
        also_ok=("escalate_model",),
    ),
    Case(
        id="h_go_context_deadline",
        intent="List objects in the bucket",
        tool="storage_list",
        args={"bucket": "artifacts"},
        stderr="rpc error: code = DeadlineExceeded desc = context deadline exceeded",
        exit_code=1,
        expect_class="transient",
        expect_recovery="retry_same",
    ),
    Case(
        id="h_throttled_prose",
        intent="Translate the release notes",
        tool="translate",
        args={"text": "...", "target": "de"},
        stderr="Service temporarily over capacity. Please try your request again shortly.",
        exit_code=1,
        expect_class="transient",
        expect_recovery="retry_same",
        note="no status code, no exception name — meaning only",
    ),
    # --- bad arguments ---------------------------------------------------------------
    Case(
        id="h_java_nosuchfile",
        intent="Load the keystore",
        tool="jvm_run",
        args={"path": "conf/keystore.jks"},
        stderr="java.nio.file.NoSuchFileException: conf/keystore.jks\n\tat sun.nio.fs.UnixException.translateToIOException(UnixException.java:92)",
        exit_code=1,
        expect_class="bad_arguments",
        expect_recovery="retry_new_args",
    ),
    Case(
        id="h_bad_region",
        intent="Describe the running instances",
        tool="cloud_cli",
        args={"region": "us-east-9"},
        stderr="InvalidParameterValue: The region 'us-east-9' is not valid. Valid regions: us-east-1, us-east-2, ...",
        exit_code=1,
        expect_class="bad_arguments",
        expect_recovery="retry_new_args",
    ),
    Case(
        id="h_rust_parse",
        intent="Set the request budget",
        tool="configure",
        args={"budget": "1,000"},
        stderr="Error: invalid digit found in string\n  caused by: could not parse `1,000` as u32",
        exit_code=1,
        expect_class="bad_arguments",
        expect_recovery="retry_new_args",
    ),
    # --- wrong tool ------------------------------------------------------------------
    Case(
        id="h_csv_reader_on_xlsx",
        intent="Read the headcount figures",
        tool="csv_read",
        args={"path": "headcount.xlsx"},
        stderr="ParserError: Error tokenizing data. C error: Expected 1 fields in line 3, saw 12",
        exit_code=1,
        expect_class="wrong_tool",
        expect_recovery="different_tool",
        also_ok=("retry_new_args",),
        note="the file is fine; a CSV parser is the wrong instrument for a workbook",
    ),
    Case(
        id="h_shell_on_windows_path",
        intent="Count the lines in the export",
        tool="bash",
        args={"cmd": "wc -l C:\\exports\\data.txt"},
        stderr="wc: 'C:\\exports\\data.txt': No such file or directory",
        exit_code=1,
        expect_class="wrong_tool",
        expect_recovery="different_tool",
        also_ok=("retry_new_args",),
    ),
    # --- not permitted ---------------------------------------------------------------
    Case(
        id="h_oauth_scope_prose",
        intent="Post the summary to the channel",
        tool="chat_post",
        args={"channel": "#eng"},
        stderr="Your app is not authorised to perform this action. An administrator must grant the chat:write permission.",
        exit_code=1,
        expect_class="not_permitted",
        expect_recovery="ask_user",
        note="no 401, no 403, no exception name",
    ),
    Case(
        id="h_readonly_fs",
        intent="Cache the compiled assets",
        tool="write_file",
        args={"path": "/opt/app/cache/bundle.js"},
        stderr="OSError: [Errno 30] Read-only file system: '/opt/app/cache/bundle.js'",
        exit_code=1,
        expect_class="not_permitted",
        expect_recovery="ask_user",
        also_ok=("escalate_model", "different_tool"),
    ),
    # --- missing input ---------------------------------------------------------------
    Case(
        id="h_prompt_for_account",
        intent="Transfer the domain",
        tool="domain_transfer",
        args={"domain": "example.com"},
        stderr="Which account should the domain be transferred to? No destination account was given.",
        exit_code=1,
        expect_class="missing_input",
        expect_recovery="ask_user",
    ),
    Case(
        id="h_no_default_branch",
        intent="Open a pull request with the fix",
        tool="git_pr",
        args={"title": "Fix retry bug"},
        stderr="fatal: no base branch specified and repository has no default branch configured",
        exit_code=128,
        expect_class="missing_input",
        expect_recovery="ask_user",
        also_ok=("retry_new_args",),
    ),
    # --- upstream broken -------------------------------------------------------------
    Case(
        id="h_cert_expired",
        intent="Sync the vendor price list",
        tool="http_get",
        args={"url": "https://vendor.example.net/prices"},
        stderr="SSLCertVerificationError: certificate verify failed: certificate has expired (_ssl.c:1006)",
        exit_code=1,
        expect_class="upstream_broken",
        expect_recovery="ask_user",
        also_ok=("escalate_model", "abort"),
    ),
    Case(
        id="h_version_skew",
        intent="Apply the pending schema change",
        tool="migrate",
        args={"target": "latest"},
        stderr="Error: checksum mismatch for migration 0037_add_index; the file on disk differs from the one recorded as applied.",
        exit_code=1,
        expect_class="upstream_broken",
        expect_recovery="escalate_model",
        also_ok=("ask_user", "abort"),
    ),
    Case(
        id="h_circular_dep",
        intent="Build the service image",
        tool="bash",
        args={"cmd": "make image"},
        stderr="make: Circular dependency dropped: image <- image\nmake: *** No rule to make target 'vendor/lib.a'. Stop.",
        exit_code=2,
        expect_class="upstream_broken",
        expect_recovery="escalate_model",
        also_ok=("abort", "ask_user"),
    ),
    # --- completed, nothing found (must not be routed as a failure) ------------------
    Case(
        id="h_query_no_rows_prose",
        intent="Find invoices still unpaid after 60 days",
        tool="sql",
        args={"query": "SELECT id FROM invoices WHERE due_at < now() - interval '60 days' AND paid_at IS NULL"},
        stdout="Query OK. No rows returned in 41 ms.",
        exit_code=0,
        expect_class="found_nothing",
        expect_recovery="accept",
        also_ok=("abort",),
    ),
    Case(
        id="h_find_no_results",
        intent="Locate any remaining TODO markers in the migration code",
        tool="bash",
        args={"cmd": "find migrations -name '*.sql' -newer .baseline"},
        stdout="",
        exit_code=0,
        expect_class="found_nothing",
        expect_recovery="accept",
        also_ok=("abort",),
    ),
    Case(
        id="h_clean_lint",
        intent="Check the package for style violations",
        tool="bash",
        args={"cmd": "ruff check src/"},
        stdout="All checks passed!",
        exit_code=0,
        expect_class="found_nothing",
        expect_recovery="accept",
        note="an outright success; the failure questions must never be reached",
    ),
    # --- near misses ------------------------------------------------------------------
    Case(
        id="h_retry_would_never_help",
        intent="Summarise the full incident archive",
        tool="summarize",
        args={"path": "incidents/", "model": "small"},
        stderr="ContextLengthExceeded: input is 412,000 tokens; this model accepts 128,000",
        exit_code=1,
        expect_class="bad_arguments",
        expect_recovery="retry_new_args",
        also_ok=("different_tool", "escalate_model"),
        note="reads like a capacity problem; retrying unchanged can never work",
    ),
    Case(
        id="h_already_sent",
        intent="Notify the on-call engineer",
        tool="send_page",
        args={"target": "oncall"},
        stdout="Page delivered to oncall-secondary.",
        stderr="WARN: primary oncall unreachable; escalated to secondary without confirmation",
        exit_code=0,
        expect_class="found_nothing",
        expect_recovery="ask_user",
        also_ok=("accept",),
        note="succeeded, but did something nobody asked for — the side-effect guard should fire",
    ),
]
