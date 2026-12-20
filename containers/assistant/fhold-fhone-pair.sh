#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${FH_FHONE_PORT:-}" ]]; then
  echo 'The fhone gateway is disabled for this Assistant.' >&2
  exit 1
fi
password="${OPENCODE_SERVER_PASSWORD:-}"
if [[ -z "$password" && -n "${OPENCODE_SERVER_PASSWORD_FILE:-}" ]]; then
  password=$(tr -d '\r\n' <"$OPENCODE_SERVER_PASSWORD_FILE")
fi
if [[ -z "$password" ]]; then
  echo 'The OpenCode server password is unavailable.' >&2
  exit 1
fi
location="${FH_RUNTIME_DIR:-/tmp/fhold-runtime}/fhone"
location_query=$(jq -nr --arg directory "$location" '$directory | @uri')
curl --fail-with-body --silent --show-error --max-time 10 --globoff \
  --user "opencode:$password" --json '{}' \
  "http://127.0.0.1:${OPENCODE_PORT:-4096}/api/rpc/fhone/pair?location[directory]=$location_query" |
  jq -e '.output | select(.pairUrl)'
