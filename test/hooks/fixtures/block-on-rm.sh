#!/bin/sh
case "$(cat)" in
  *'rm -rf'*)
    echo "rm -rf is blocked by the fixture" >&2
    exit 2
    ;;
esac
exit 0
