#!/bin/sh
# ops/pace_run.sh -- run a benchmark pass through OpenCode Go's rolling 5-hour usage window.
#
# Why this exists: the provider enforces a 5-hour usage limit per workspace and states the reset in
# the 429 body ("GoUsageLimitError ... 5-hour usage limit reached. Resets in 1hr 46min."). The two
# second-pass artifacts lost 97 and 126 rows to it; even the clean pass lost 15. Retrying through it
# burns the window, so this fills a window, sleeps out the reset, and resumes the errored pairs with
# --retry-errors until the pass is complete.
#
#   sh ops/pace_run.sh <provider> <output.jsonl> [max_windows]
#   DRY=1 sh ops/pace_run.sh <provider> <output.jsonl>    # detect + plan only: no run, no sleep
#   SELFTEST=1 sh ops/pace_run.sh                         # exercise the parser; costs nothing
#
# Never sleeps more than CAP_MIN minutes (default 300) per window, never runs more than max_windows
# windows (default 12), and logs one line per window.

set -u
CAP_MIN="${CAP_MIN:-300}"
PATTERN='GoUsageLimitError|usage limit reached|5-hour usage limit'
BENCH="bench/run.py"

throttled_rows() {  # one row per line in a JSONL artifact, so a line count is a row count
    n=$(grep -acE "$PATTERN" "$1" 2>/dev/null || true)
    echo "${n:-0}"
}

reset_minutes() {   # "Resets in 1hr 46min" -> 107; absent or unparseable -> 0
    raw=$(grep -aoE 'Resets in [^"]*' "$1" 2>/dev/null | head -1 | sed 's/Resets in *//')
    [ -n "$raw" ] || { echo 0; return; }
    h=$(printf '%s' "$raw" | sed -n 's/^\([0-9][0-9]*\)hr.*/\1/p'); [ -n "$h" ] || h=0
    m=$(printf '%s' "$raw" | sed -n 's/.*[^0-9]\([0-9][0-9]*\)min.*/\1/p'); [ -n "$m" ] || m=0
    echo $((h * 60 + m + 1))          # a minute of slack, so we never wake exactly on the boundary
}

if [ "${SELFTEST:-0}" = "1" ]; then
    tmp=$(mktemp -d)
    printf '%s\n' '{"record":{"error":"ProviderError: HTTP 429 from glm-5.3: {\"error\":{\"type\":\"GoUsageLimitError\",\"message\":\"5-hour usage limit reached. Resets in 1hr 46min."}}}' > "$tmp/hot.jsonl"
    printf '%s\n' '{"record":{"error":null}}' > "$tmp/cold.jsonl"
    h=$(throttled_rows "$tmp/hot.jsonl"); c=$(throttled_rows "$tmp/cold.jsonl"); r=$(reset_minutes "$tmp/hot.jsonl")
    echo "selftest: throttled(hot)=$h throttled(cold)=$c reset_minutes=$r"
    [ "$h" = "1" ] && [ "$c" = "0" ] && [ "$r" = "107" ] && echo "SELFTEST OK" || { echo "SELFTEST FAILED"; exit 1; }
    rm -rf "$tmp"; exit 0
fi

PROVIDER="${1:?provider, e.g. glm-5.3}"; OUTPUT="${2:?output jsonl path}"; MAX="${3:-12}"
window=0
while [ "$window" -lt "$MAX" ]; do
    window=$((window + 1))
    n=$(throttled_rows "$OUTPUT")
    [ "$window" -gt 1 ] || [ "$DRY" = "1" ] || n=0
    if [ "${DRY:-0}" = "1" ]; then
        echo "DRY: throttled rows in $OUTPUT = $n; reset would be $(reset_minutes "$OUTPUT") min"
        exit 0
    fi
    if [ "$window" = "1" ]; then
        echo "[window $window] starting $PROVIDER -> $OUTPUT"
        PYTHONPATH=src .venv/bin/python "$BENCH" --providers "$PROVIDER" --output "$OUTPUT" || true
    else
        wait_min=$(reset_minutes "$OUTPUT")
        [ "$wait_min" -gt 0 ] || break            # nothing throttled remains: done
        [ "$wait_min" -gt "$CAP_MIN" ] && wait_min="$CAP_MIN"
        echo "[window $window] $n throttled rows; sleeping ${wait_min}min for the 5-hour reset"
        sleep $((wait_min * 60))
        echo "[window $window] resuming errored pairs"
        PYTHONPATH=src .venv/bin/python "$BENCH" --providers "$PROVIDER" --output "$OUTPUT" --resume --retry-errors || true
    fi
done
echo "pace_run: finished after $window window(s); throttled rows still present: $(throttled_rows "$OUTPUT")"
