#!/bin/sh
printf '%s\n' "$CLAUDE_PROJECT_DIR" "$CLAUDECODE" "$PAPERTIGER_DRILL" "$(pwd)" "$@" > "$PAPERTIGER_TEST_OUT"
