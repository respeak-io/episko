#!/bin/sh
# Episko's agy hook: forwards the payload to the pane's loopback route, and outside an Episko pane
# does nothing. Always answers `{}` and never fails, since agy waits on every hook.
case "${EPISKO_URL:-}" in
  http://127.0.0.1:*)
    if [ -r "${EPISKO_AUTH:-}" ]; then
      /usr/bin/curl -s -o /dev/null --max-time 1 -X POST "${EPISKO_URL}&kind=hook" \
        -H @"${EPISKO_AUTH}" --data-binary @- >/dev/null 2>&1 || true
    fi
    ;;
esac
printf '{}\n'
exit 0
