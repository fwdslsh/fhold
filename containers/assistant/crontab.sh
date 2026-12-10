#!/usr/bin/env sh
# AKM's native cron backend writes the file watched by Supercronic.
# Replace it atomically: supercronic -inotify reloads on the old inode's
# removal (IN_DELETE_SELF) and re-adds its watch on the new file.
set -eu
dir=/tmp/fhold-crontabs
file="$dir/fhold"
write() {
  [ -d "$dir" ] || { echo "crontab: $dir is missing; the Assistant scheduler is not running" >&2; exit 1; }
  temporary=$(mktemp "$dir/.fhold.XXXXXXXX")
  if cat "$@" >"$temporary" && mv -f "$temporary" "$file"; then return 0; fi
  rm -f "$temporary"
  exit 1
}
case "${1:--}" in
  -l) cat "$file" 2>/dev/null ;;
  -r) rm -f "$file" ;;
  -) write ;;
  -*) echo "crontab: unsupported option: $1" >&2; exit 1 ;;
  *) write "$1" ;;
esac
