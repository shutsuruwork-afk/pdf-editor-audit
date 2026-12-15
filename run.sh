#!/usr/bin/env bash
# 監査テスト。使い方：run.sh <pdf-editor のパス>。終了コード0で合格。
# pdf-editor の gate が毎回これを実行する。必要な外部ツールの準備もここで行う（GitHub Actions の ubuntu-latest で動く）。
set -euo pipefail

if [ $# -ne 1 ] || [ ! -d "$1" ]; then
  echo "使い方: run.sh <pdf-editor のパス>" >&2
  exit 2
fi

AUDIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET="$(cd "$1" && pwd)"

if [ ! -f "$TARGET/packages/core/src/index.ts" ]; then
  echo "監査対象が見つからない: $TARGET/packages/core/src/index.ts" >&2
  exit 2
fi

as_root() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

# 準備の段ごとに、時刻を出す（どこで止まったかが分かるように）。ネットワークを使う段は時間を限る（止まらずに失敗する）。
# apt は GitHub の機械で20分かかったことがある（2026-12-09）ので、30分まで待つ
step() { echo "== $(date -u +%H:%M:%S) $*"; }

# --- 外部ツールの準備 ---------------------------------------------------------
# Node.js（22 以上）
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js がない。22 以上を用意すること。" >&2
  exit 2
fi
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  echo "Node.js 22 以上が必要（今は $(node -v)）。" >&2
  exit 2
fi

# pnpm（監査役のリポジトリの packageManager に合わせる）
if ! command -v pnpm >/dev/null 2>&1; then
  step "pnpm を入れる"
  timeout 600 npm install -g "pnpm@10.28.0" >/dev/null
fi

# 独立した実装との突き合わせに使う道具（ない場合は入れる。入らなければ不合格）
#   qpdf：構造・暗号・ストリーム。poppler-utils（pdftotext・pdftoppm）と poppler-data（CJK の CMap）：文字の取り出しと描画。
#   mupdf-tools（mutool）・ghostscript（gs）：描画と、描かれる字の読み取り（requirements.md の条件1・2）。
#   python3-venv：PDFium（Chrome の描画）を入れる仮想環境。
#   openssl・pdfsig（poppler-utils）：署名の確かめ（tests/crosscheck/signature.test.ts）。
missing=()
command -v qpdf >/dev/null 2>&1 || missing+=(qpdf)
command -v pdftotext >/dev/null 2>&1 || missing+=(poppler-utils)
command -v pdftoppm >/dev/null 2>&1 || missing+=(poppler-utils)
command -v pdfsig >/dev/null 2>&1 || missing+=(poppler-utils)
command -v openssl >/dev/null 2>&1 || missing+=(openssl)
[ -d /usr/share/poppler/cMap ] || missing+=(poppler-data)
command -v mutool >/dev/null 2>&1 || missing+=(mupdf-tools)
command -v gs >/dev/null 2>&1 || missing+=(ghostscript)
python3 -c "import ensurepip, venv" >/dev/null 2>&1 || missing+=(python3-venv)
command -v prlimit >/dev/null 2>&1 || missing+=(util-linux)  # 描画系・読み手のメモリを限る（tests/lib/render.ts）
if [ ${#missing[@]} -gt 0 ]; then
  step "apt：${missing[*]}"
  as_root timeout 1800 apt-get -o Acquire::Retries=3 -o DPkg::Lock::Timeout=300 update -qq
  as_root env DEBIAN_FRONTEND=noninteractive timeout 1800 apt-get -o Acquire::Retries=3 -o DPkg::Lock::Timeout=300 install -y -qq --no-install-recommends "${missing[@]}" >/dev/null
fi

# qpdf の JSON v2 出力を使うので 11 以上。版による出力の違いは tests/lib/qpdf.ts で仕様に基づいて揃える。
if [ "$(qpdf --version | head -1 | sed -E 's/^qpdf version ([0-9]+).*/\1/')" -lt 11 ]; then
  echo "qpdf 11 以上が必要（今は $(qpdf --version | head -1)）。" >&2
  exit 2
fi

# 監査テスト自身の依存（実装者の node_modules は使わない）。
# 監査役が pdf-editor の中に置かれても、その workspace に取り込まれないよう --ignore-workspace を付ける。
step "監査役の依存"
timeout 900 pnpm install --dir "$AUDIT_DIR" --ignore-workspace --frozen-lockfile --silent
VITEST="$AUDIT_DIR/node_modules/.bin/vitest"
if [ ! -x "$VITEST" ]; then
  echo "監査役の vitest が入っていない: $VITEST" >&2
  exit 2
fi

# PDFium（Chrome の描画）：監査役の仮想環境に、版とハッシュを固定して入れる（python-requirements.txt）
VENV="$AUDIT_DIR/.tmp/venv"
if [ ! -x "$VENV/bin/python" ]; then
  python3 -m venv "$VENV"
fi
step "PDFium"
timeout 600 "$VENV/bin/python" -m pip install --quiet --disable-pip-version-check --no-deps --require-hashes -r "$AUDIT_DIR/python-requirements.txt"
export AUDIT_PYTHON="$VENV/bin/python"

# 画面（apps/web）を開くブラウザ：監査役の lockfile の Playwright に合う Chromium（なければ入れる）
cd "$AUDIT_DIR"
if ! node -e 'const p=require("playwright").chromium.executablePath(); process.exit(require("fs").existsSync(p)?0:1)' 2>/dev/null; then
  step "Chromium"
  timeout 900 "$AUDIT_DIR/node_modules/.bin/playwright" install chromium
  as_root env "PATH=$PATH" timeout 900 "$AUDIT_DIR/node_modules/.bin/playwright" install-deps chromium
fi

# 監査対象の依存（画面を組み立てるのに要る。lockfile どおり）
if [ -f "$TARGET/pnpm-lock.yaml" ]; then
  step "監査対象の依存"
  timeout 900 pnpm install --dir "$TARGET" --frozen-lockfile --silent
fi

# 実在のPDF（根拠4）：pdf.js のテスト用PDF。版は tests/corpus/sources.json で固定する（このリポジトリには入れない）
CORPUS_DIR="$AUDIT_DIR/.tmp/corpus/pdfjs"
CORPUS_REPO="$(node -p 'require("./tests/corpus/sources.json").pdfjs.repo')"
CORPUS_COMMIT="$(node -p 'require("./tests/corpus/sources.json").pdfjs.commit')"
if [ "$(git -C "$CORPUS_DIR" rev-parse HEAD 2>/dev/null)" != "$CORPUS_COMMIT" ]; then
  rm -rf "$CORPUS_DIR"
  mkdir -p "$CORPUS_DIR"
  git -C "$CORPUS_DIR" init -q
  git -C "$CORPUS_DIR" remote add origin "$CORPUS_REPO"
  git -C "$CORPUS_DIR" sparse-checkout set --no-cone 'test/pdfs/*.pdf' 'test/test_manifest.json'
  for i in 1 2 3 4; do
    step "実在のPDFを取る（$i 回目）"
    timeout 600 git -C "$CORPUS_DIR" fetch -q --depth 1 --filter=blob:none origin "$CORPUS_COMMIT" && break
    [ "$i" -eq 4 ] && { echo "実在のPDF（$CORPUS_REPO $CORPUS_COMMIT）を取れない" >&2; exit 2; }
    sleep $((i * 10))
  done
  timeout 900 git -C "$CORPUS_DIR" -c advice.detachedHead=false checkout -q FETCH_HEAD
fi
export AUDIT_CORPUS="$CORPUS_DIR"

# --- 実行 ---------------------------------------------------------------------
echo "監査役: $(git -C "$AUDIT_DIR" rev-parse --short HEAD 2>/dev/null || echo '?')"
echo "監査対象: $TARGET ($(git -C "$TARGET" rev-parse --short HEAD 2>/dev/null || echo '?'))"
echo "Node $(node -v) / $(qpdf --version | head -1) / $(pdftotext -v 2>&1 | head -1)"
echo "実在のPDF: pdf.js $CORPUS_COMMIT（$(ls "$CORPUS_DIR/test/pdfs" | grep -c '\.pdf$') 本）"
echo "mutool $(mutool -v 2>&1 | sed -E 's/.*version //' | head -1) / Ghostscript $(gs --version) / pdf.js $(node -p 'require("pdfjs-dist/package.json").version') / $("$AUDIT_PYTHON" -c 'import pypdfium2.version as v; print("PDFium", v.PDFIUM_INFO)') / Playwright $(node -p 'require("playwright/package.json").version')"

# 1. 時間を測らない検査（並列に回す）
# 2. 条件4（tests/comfort：画面の待つ時間・固まる時間）は、ほかの検査が終わってから単独で回す（CPU の取り合いで遅く測らない）
# gate は機械を分けて同時に回す（.github/workflows/gate.yml、割り振りは tools/gate-shards.ts）：
#   AUDIT_FILES="<ファイル> ..."：1 だけを、そのファイルに限って回す
#   AUDIT_PART=comfort：2 だけを回す（その機械ではほかの検査を回さないので、CPU を取り合わない）
# どちらもなければ、1 と 2 を順に回す。
status=0
if [ -n "${AUDIT_FILES:-}" ]; then
  read -ra files <<<"$AUDIT_FILES"
  PDF_EDITOR="$TARGET" "$VITEST" run "${files[@]}" --exclude "tests/comfort/**" || status=$?
elif [ "${AUDIT_PART:-}" = comfort ]; then
  PDF_EDITOR="$TARGET" "$VITEST" run tests/comfort --no-file-parallelism || status=$?
else
  PDF_EDITOR="$TARGET" "$VITEST" run --exclude "tests/comfort/**" || status=$?
  PDF_EDITOR="$TARGET" "$VITEST" run tests/comfort --no-file-parallelism || status=$?
fi
exit "$status"
