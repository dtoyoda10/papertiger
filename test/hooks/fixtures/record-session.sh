#!/bin/sh
# Appends the payload this hook received as one line to $PAPERTIGER_TEST_OUT.
payload=$(cat)
printf '%s\n' "$payload" >> "$PAPERTIGER_TEST_OUT"
