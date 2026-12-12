#!/bin/sh
# Records how many copies of this hook are alive at once, one number per line in $PAPERTIGER_TEST_OUT/log.
cat > /dev/null
mkdir "$PAPERTIGER_TEST_OUT/alive.$$"
ls -d "$PAPERTIGER_TEST_OUT"/alive.* | wc -l >> "$PAPERTIGER_TEST_OUT/log"
sleep 0.3
rmdir "$PAPERTIGER_TEST_OUT/alive.$$"
