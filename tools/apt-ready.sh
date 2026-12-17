#!/usr/bin/env bash
# apt-get update を通す。apt の元のうち Ubuntu のもの以外（packages.microsoft.com など、GitHub の機械に初めから入っている元）が
# 止まると、update が失敗して道具を入れられず、gate が落ちて promote の枝が消える（2026-12-16、packages.microsoft.com が
# 403 で「署名がない」と出た）。そのときは、取れなかった元のうち Ubuntu のもの以外を外して、もう一度 update する。
# 入れる道具とその版は変えない（版は既知の記録の鍵と tests で確かめる）。Ubuntu の元が止まっていれば、ここでそのまま落ちる。
# 2026-12-17：GitHub の機械の Ubuntu の元（ubuntu.sources）は URIs が mirror+file:/etc/apt/apt-mirrors.txt で ubuntu.com の名を
# 含まないため、前の版（ubuntu.com の名で Ubuntu の元を見分けた）がそれまで外し、道具が入らず gate が落ちた。
# 今は、取れなかった元の名を含むファイルだけを外し、Ubuntu の元（ubuntu.sources・apt-mirrors・ubuntu.com）は外さない。
set -uo pipefail
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
log=$(mktemp)
update() { as_root timeout 1800 apt-get -o Acquire::Retries=3 -o DPkg::Lock::Timeout=300 update -qq 2>&1 | tee "$log"; }
update && { rm -f "$log"; exit 0; }
echo "::warning::apt-get update が失敗した。取れなかった Ubuntu のもの以外の apt の元を外して、もう一度" >&2
# 取れなかった元の名（「Failed to fetch <URL>」「The repository '<URL> ...'」から）。Ubuntu の名は除く
hosts=$(grep -oE "(Failed to fetch|The repository ')[[:space:]]*[a-z+]*https?://[^/ ']+" "$log" | sed -E 's#.*://##' | grep -vE '(^|\.)ubuntu\.com$' | sort -u)
rm -f "$log"
is_ubuntu() {
  [ "$(basename "$1")" = ubuntu.sources ] && return 0
  grep -qE 'apt-mirrors\.txt|https?://([a-z0-9-]+\.)*ubuntu\.com' "$1"
}
for f in /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
  [ -f "$f" ] || continue
  is_ubuntu "$f" && continue
  for h in $hosts; do
    if grep -qF "$h" "$f"; then
      echo "外す：$f（$h が取れない）" >&2
      as_root mv "$f" "$f.disabled"
      break
    fi
  done
done
update
