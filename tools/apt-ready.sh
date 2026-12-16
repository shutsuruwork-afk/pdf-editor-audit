#!/usr/bin/env bash
# apt-get update を通す。apt の元のうち Ubuntu のもの以外（packages.microsoft.com など、GitHub の機械に初めから入っている元）が
# 止まると、update が失敗して道具を入れられず、gate が落ちて promote の枝が消える（2026-12-16、packages.microsoft.com が
# 403 で「署名がない」と出た）。そのときは Ubuntu のもの以外の元を外して、もう一度 update する。入れる道具とその版は変えない
# （版は既知の記録の鍵と tests で確かめる）。Ubuntu の元が止まっていれば、ここでそのまま落ちる。
set -uo pipefail
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
update() { as_root timeout 1800 apt-get -o Acquire::Retries=3 -o DPkg::Lock::Timeout=300 update -qq; }
update && exit 0
echo "::warning::apt-get update が失敗した。Ubuntu のもの以外の apt の元を外して、もう一度" >&2
for f in /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
  [ -f "$f" ] || continue
  grep -qE '(archive|security|ports)\.ubuntu\.com|azure\.archive\.ubuntu\.com|ppa\.launchpadcontent\.net' "$f" && continue
  echo "外す：$f" >&2
  as_root mv "$f" "$f.disabled"
done
update
