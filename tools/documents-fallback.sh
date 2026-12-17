#!/usr/bin/env bash
# 実装者の gate が取る「対象の文書」（官公庁の書類。pdf-editor の packages/core/test/corpus/documents.json、管理下）の
# 元の所が止まっているときに、写し（実装者が pdf-editor の documents-mirror ブランチに置いたもの、または Internet Archive
# の Wayback Machine のもの）のうち、一覧の sha256 と同じものを置く。
#   bash tools/documents-fallback.sh <pdf-editor>      … ${PDF_CORPUS_DIR:-<pdf-editor>/.corpus}/documents/ に置く
# gate を弱めない：置くのは一覧の sha256 とバイト列まで同じファイルだけ（実装者の scripts/documents.mts は、あるファイルを
# sha256 で確かめてから使い、合わなければ元の所から取り直す）。元の所から取れるものは元の所から取る。
# きっかけ：2026-12-09 から国税庁のホームページが止まり（不審な通信を検知したため）、2026-12-11 の gate が、その3つの文書を
# 取れずに落ちた。どれも取れなくても、この手順は失敗にしない（取れない文書は、実装者の gate がそのまま落とす）。
set -uo pipefail
target="$(cd "${1:?pdf-editor のパス}" && pwd)"
manifest="$target/packages/core/test/corpus/documents.json"
dir="${PDF_CORPUS_DIR:-$target/.corpus}/documents"
mkdir -p "$dir"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
sha() { sha256sum "$1" | cut -d' ' -f1; }
got=0; mirrored=0; missing=0
later=()
while IFS=$'\t' read -r file url want; do
  path="$dir/$file"
  if [ -f "$path" ] && [ "$(sha "$path")" = "$want" ]; then got=$((got + 1)); continue; fi
  if curl -sSfL --retry 2 --max-time 120 -A "pdf-editor test corpus" -o "$tmp/f" "$url" 2>/dev/null && [ "$(sha "$tmp/f")" = "$want" ]; then
    mv "$tmp/f" "$path"; got=$((got + 1)); continue
  fi
  # 元の所から取れない：実装者が置いた写し（pdf-editor の documents-mirror ブランチの直下。2026-12-11 に #27 で頼んだ）
  mirror="https://raw.githubusercontent.com/shutsuruwork-afk/pdf-editor/documents-mirror/$file"
  if curl -sSfL --retry 2 --max-time 120 -o "$tmp/f" "$mirror" 2>/dev/null && [ "$(sha "$tmp/f")" = "$want" ]; then
    mv "$tmp/f" "$path"; mirrored=$((mirrored + 1)); echo "写しから置いた：$file（$mirror。sha256 $want）"; continue
  fi
  # Wayback の写し（中身の違うものごとに1つ）を新しい順に見て、sha256 の合うものを置く
  found=""
  stamps=$(curl -sSf --retry 2 --max-time 60 "https://web.archive.org/cdx/search/cdx?url=$url&output=json&filter=statuscode:200&collapse=digest" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{for(const r of JSON.parse(s).slice(1).reverse())console.log(r[1])}catch{}})')
  echo "写しを探す：$file（Wayback の中身の違う写し $(echo $stamps | wc -w) 個）"
  for ts in $stamps; do
    if curl -sSfL --retry 2 --max-time 180 -o "$tmp/f" "https://web.archive.org/web/${ts}id_/$url" 2>"$tmp/err"; then
      s=$(sha "$tmp/f")
      [ "$s" = "$want" ] && { mv "$tmp/f" "$path"; found="$ts"; break; }
      echo "  $ts：sha256 が違う（$s、$(stat -c %s "$tmp/f") バイト）"
    else
      echo "  $ts：取れない（$(head -c 200 "$tmp/err")）"
    fi
  done
  if [ -n "$found" ]; then
    mirrored=$((mirrored + 1)); echo "写しから置いた：$file（$url の $found の写し。sha256 $want）"
  else
    later+=("$file"$'\t'"$url"$'\t'"$want"); echo "まだ取れない：$file（$url。元の所にも、sha256 の合う写しにもない）"
  fi
done < <(node -e 'for (const d of require(process.argv[1]).documents) console.log([d.file, d.url, d.sha256].join("\t"))' "$manifest")
# 元の所が少しのあいだだけ 404 などを返すことがある（2026-12-18 05時 JST、デジタル庁の7つが GitHub の機械から 404 で、
# 数分後には全部取れた）。取れなかったものは、間を置いて元の所から3回まで取り直す（1・2・3 分おき）
for round in 1 2 3; do
  [ ${#later[@]} -eq 0 ] && break
  sleep $((60 * round))
  left=()
  for entry in "${later[@]}"; do
    IFS=$'\t' read -r file url want <<<"$entry"
    if curl -sSfL --retry 2 --max-time 120 -A "pdf-editor test corpus" -o "$tmp/f" "$url" 2>/dev/null && [ "$(sha "$tmp/f")" = "$want" ]; then
      mv "$tmp/f" "$dir/$file"; got=$((got + 1)); echo "間を置いて元の所から取れた：$file（$round 回目）"
    else
      left+=("$entry")
    fi
  done
  later=("${left[@]}")
done
for entry in "${later[@]}"; do
  IFS=$'\t' read -r file url want <<<"$entry"
  missing=$((missing + 1)); echo "取れない：$file（$url。元の所にも、sha256 の合う写しにもない。間を置いて3回取り直した）"
done
echo "対象の文書：元の所・置いてあったもの $got、写し $mirrored、取れない $missing"
exit 0
