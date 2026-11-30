#!/bin/sh
case "${EPISKO_URL:-}" in
  http://127.0.0.1:*)
    if [ -n "${EPISKO_TOKEN:-}" ]; then
      /usr/bin/curl -s -o /dev/null --max-time 1 -X POST "${EPISKO_URL}&kind=hook" \
        -H "Authorization: Bearer ${EPISKO_TOKEN}" --data-binary @- >/dev/null 2>&1 || true
    fi
    ;;
esac
printf '{}\n'
exit 0
