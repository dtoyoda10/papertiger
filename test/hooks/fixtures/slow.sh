#!/bin/sh
# Records its process group when asked, so a test can check that nothing in it survives a timeout.
if [ -n "$PAPERTIGER_TEST_OUT" ]; then
  ps -o pgid= -p $$ > "$PAPERTIGER_TEST_OUT"
fi
sleep 30
