#!/usr/bin/env bash
set -euo pipefail
shared="${BASH_SOURCE[0]%/*}/../../fhold-admin/scripts/session.sh"
action=${1:?Use start, link, submit, verify, cancel or clean}
# The image's shared native account check: a claude.ai subscription sign-in.
signed_in() {
  [ "$(bun -e 'const { remoteAccount } = await import(process.argv[1]); console.log(remoteAccount("claude", { workdir: process.cwd() }))' "$(command -v fhold-remote.mjs)")" = signed-in ]
}
case "$action" in
  start)
    command -v claude >/dev/null || { echo "Claude Code is not included in this Assistant edition. Select AIO or Claude on the host." >&2; exit 1; }
    if signed_in; then
      echo '{"signedIn":true,"note":"Existing Claude subscription sign-in preserved."}'
    else exec bash "$shared" start claude-login "${2:-900}"; fi
    exit 0
    ;;
  cancel|clean) exec bash "$shared" "$action" "${2:?}" ;;
esac
dir=${2:?Provide the session directory returned by start}
[[ "$dir" =~ ^/tmp/fhold-claude-login\.[A-Za-z0-9]{8}$ ]] || exit 1
[ -d "$dir" ] && [ ! -L "$dir" ] && [ "$(stat -c %u "$dir")" = "$(id -u)" ] || exit 1
case "$action" in
  link) grep -oE 'https://[^[:space:]]+' "$dir/output.log" ;;
  submit)
    [ ! -f "$dir/exit" ] && [ -p "$dir/input" ] && [ ! -L "$dir/input" ] || exit 1
    IFS= read -r callback
    case "$callback" in ?*#?*) ;; *) echo 'Paste the full code#state value, not a bare code.' >&2; exit 1 ;; esac
    mkdir "$dir/submitted"
    printf '%s\n' "$callback" | timeout 5s tee "$dir/input" >/dev/null
    ;;
  verify)
    [ -f "$dir/exit" ] || { echo 'Login is still waiting.'; exit 1; }
    [ "$(<"$dir/exit")" = 0 ] || { echo 'Login failed or expired; start a fresh attempt.'; exit 1; }
    signed_in || { echo 'Native Claude subscription sign-in is not verified.' >&2; exit 1; }
    echo '{"loggedIn":true,"authMethod":"claude.ai"}'
    ;;
  *) exit 64 ;;
esac
