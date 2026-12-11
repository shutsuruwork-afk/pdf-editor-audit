// 実在のPDFのコーパス（pdf.js のテスト用PDF。tests/corpus）で、行の中の編集が要件を満たすかを、独立した実装で判定する。
// 実装者の gate の「ファイルごとの今日の結果」の表（edit-N.tsv）の置き換え（2026-12-07 ユーザー：「Gateを緩められるなら、
// それは意味がない」、#6 の提案 C）。表と違い、結果の数や形は覚えない。覚えるのは、要件を満たさなかったファイルと、その理由の
// 種類だけ（tests/corpus/known.ts）。満たすようになったものは、承認なしにそのまま通る。
//
// 根拠：requirements.md の条件1・2（1-2・1-3・2-1・2-2）、独立した実装（MuPDF の trace・pdf.js・poppler の pdftotext と
// 5つの描画系・qpdf）。どの行を直すかは、実装者の答えではなく、MuPDF が描く字から監査役が決める。
//
// 1ファイルの手順：
//   1. 最初の3ページのうち、pdf.js が語を読むページで、MuPDF が描く正立した字を、ベースラインごとの「行」にまとめる
//      （字の間が字の大きさの 1.5 倍を超えたら別の行、0.15 倍を超えたら語の切れ目）。行の中の、ラテン・ギリシャ・キリル・
//      漢字・かな・ハングルの字 4〜20 個からなる語のうち、ページにちょうど1つで、pdf.js・pdftotext も同じ帯の中にちょうど
//      1つ読むものを、決まった種の乱数の順に選ぶ（ベースラインの離れた別々の行から最多3つ。合字・組み合わせの記号のある
//      行は使わない）。
//   2. 実装者の公開された入口で開き、画面と同じ入口（DocumentEditor・PageEditor.edit）で、選んだ語に、入れ替え（隣の
//      異なる2字）・1字消す・1字重ねる、を行う。入れる字はどれも、その語にある字（元のフォントに字形がある）。字数の
//      変わる編集は段落の終わりの行だけ、1字重ねるのは段の右の端まで余る行だけ（自然な組みでも、ほかの行が動かない）。
//   3. 保存したものを、次で確かめる：
//      1-3 字：MuPDF が描く字のうち、変わったもの（位置・字形・フォント・色・大きさ）は、直した行のベースラインの上だけ
//      1-3 画素：5つの描画系で、直した行の帯（変わった字を囲む範囲を字の大きさで広げたもの）の外が、元と1画素も違わない
//      2-1 MuPDF・pdf.js・pdftotext のどれで読んでも、元の行の範囲の字は、元の字を同じように直した文字列（空白は比べない。
//          pdftotext が元の行の字の幅を測れない（語の幅が0）ときは、pdftotext では判定しない）
//      2-2 直した行の字は、元の行の字のどれかと同じフォント・大きさ・色・描き方
//      qpdf --check の判定が元より悪くならない
//      1-2 取り消せるだけ取り消して保存したものは、そのページの描画が、5つの描画系で元と1画素も違わない
// 結果は「満たす」「対象外（監査役が直す語を選べない）」「断った（実装者が直さなかった）」「不一致（要件を満たさない）」。
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lineText, type DocumentEditor, type EditableLine } from "@pdf-editor/core";
import { openForEdit, stopAt } from "./editing";
import { difference, MEMORY_LIMIT, RENDERERS, type PixelBox, type Raster, type Renderer } from "./render";
import { fixedRandom, rng } from "./util";

/** pdf.js のテスト用PDF（run.sh が tests/corpus/sources.json の版で取る） */
export const CORPUS = process.env.AUDIT_CORPUS ?? resolve(fileURLToPath(new URL("../../.tmp/corpus/pdfjs", import.meta.url)));
const PDFS = join(CORPUS, "test", "pdfs");

/** コーパスのファイル（名前の順）。shard 番目（0 から）の分 */
export function corpusFiles(shard = 0, shards = 1): string[] {
  if (!existsSync(PDFS)) throw new Error(`コーパスがない：${PDFS}（run.sh が取る）`);
  return readdirSync(PDFS)
    .filter((f) => f.endsWith(".pdf"))
    .sort()
    .filter((_, i) => i % shards === shard);
}

let manifestPasswords: Map<string, string> | null = null;
/** pdf.js の test_manifest.json に載ったパスワード（ファイル名 → パスワード） */
export function passwordOf(file: string): string | undefined {
  if (!manifestPasswords) {
    manifestPasswords = new Map();
    const path = join(CORPUS, "test", "test_manifest.json");
    for (const e of JSON.parse(readFileSync(path, "utf8")) as { file?: string; password?: string }[]) {
      if (e.file && e.password !== undefined) manifestPasswords.set(e.file.replace(/^pdfs\//, ""), e.password);
    }
  }
  return manifestPasswords.get(file);
}

// ---- 独立した読み取り ------------------------------------------------------------------------------------------

/** MuPDF が描く字（表示の座標：ページの左上が原点、y は下向き、1 = 1/72 インチ。ページの回転を含む） */
export interface DeviceGlyph {
  readonly kind: string;
  readonly font: string;
  readonly color: string;
  readonly glyph: string;
  readonly unicode: string;
  readonly x: number;
  readonly y: number;
  /** 字の大きさ（表示の座標で） */
  readonly size: number;
  /** 送り（表示の座標で） */
  readonly adv: number;
  /** 正立して左から右へ並ぶ字か */
  readonly upright: boolean;
}

const attr = (line: string, name: string): string | null => new RegExp(`\\s${name}="([^"]*)"`).exec(line)?.[1] ?? null;
const nums = (s: string | null): number[] | null => (s === null ? null : s.trim().split(/\s+/).map(Number));
const unescape = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" } as Record<string, string>)[e]!,
  );

/**
 * 独立した実装を1回動かす。メモリは描画系と同じく MEMORY_LIMIT まで（MuPDF の trace には、十数 GB を使うファイルがある）：
 * node（pdf.js）は JS のヒープを、ほかはアドレス空間を限る。
 */
function exec(cmd: string, args: string[], timeout = 120_000): Promise<string> {
  const [c, a] = cmd === process.execPath ? [cmd, [`--max-old-space-size=${MEMORY_LIMIT / 2 ** 20}`, ...args]] : ["prlimit", [`--as=${MEMORY_LIMIT}`, "--", cmd, ...args]];
  return new Promise((ok, fail) =>
    execFile(c, a, { encoding: "utf8", maxBuffer: 256 << 20, timeout }, (e, out, err) => (e ? fail(new Error(`${cmd}: ${(e as { code?: unknown }).code ?? e.message} ${String(err).slice(0, 300)}`)) : ok(out))),
  );
}

/** mutool trace で、ページ（1 から）に描かれる字 */
export async function traceGlyphs(file: string, page: number, password?: string): Promise<DeviceGlyph[]> {
  return (await tracePage(file, page, password)).glyphs;
}

/** mutool trace で、ページ（1 から）に描かれる字と、ページの大きさ（表示の座標。MuPDF のページの範囲：CropBox と回転） */
export async function tracePage(file: string, page: number, password?: string): Promise<{ glyphs: DeviceGlyph[]; width: number; height: number }> {
  const xml = await exec("mutool", ["trace", ...(password !== undefined ? ["-p", password] : []), file, String(page)]);
  const out: DeviceGlyph[] = [];
  let origin = [0, 0];
  let size = [0, 0];
  const stack: { kind: string; color: string; ctm: number[] }[] = [];
  let font = "";
  let trm = [1, 0, 0, 1];
  for (const raw of xml.split("\n")) {
    const line = raw.trim();
    let m: RegExpExecArray | null;
    if (/^<page\b/.test(line)) {
      const box = nums(attr(line, "mediabox")) ?? [0, 0, 0, 0];
      origin = [box[0]!, box[1]!];
      size = [(box[2] ?? 0) - box[0]!, (box[3] ?? 0) - box[1]!];
    } else if ((m = /^<(fill_text|stroke_text|clip_text|clip_stroke_text|ignore_text)\b/.exec(line))) {
      stack.push({ kind: m[1]!, color: `${attr(line, "colorspace") ?? ""} ${attr(line, "color") ?? ""}`, ctm: nums(attr(line, "transform")) ?? [1, 0, 0, 1, 0, 0] });
    } else if (/^<\/(fill_text|stroke_text|clip_text|clip_stroke_text|ignore_text)>/.test(line)) {
      stack.pop();
    } else if (line.startsWith("<span ")) {
      font = attr(line, "font") ?? "";
      trm = nums(attr(line, "trm")) ?? [1, 0, 0, 1];
    } else if (line.startsWith("<g ")) {
      const top = stack[stack.length - 1];
      if (!top) continue;
      const [ca, cb, cc, cd, ce, cf] = top.ctm as [number, number, number, number, number, number];
      const gx = Number(attr(line, "x"));
      const gy = Number(attr(line, "y"));
      // 字の大きさと向き：Trm を表示の座標へ（Trm × CTM の拡大・回転の部分）
      const [ta, tb, tc, td] = trm as [number, number, number, number];
      const a = ta * ca + tb * cc;
      const b = ta * cb + tb * cd;
      const c = tc * ca + td * cc;
      const d = tc * cb + td * cd;
      const size = Math.hypot(c, d);
      out.push({
        kind: top.kind,
        font,
        color: top.color,
        glyph: attr(line, "glyph") ?? "",
        unicode: unescape(attr(line, "unicode") ?? ""),
        x: ca * gx + cc * gy + ce - origin[0]!,
        y: cb * gx + cd * gy + cf - origin[1]!,
        size,
        adv: Number(attr(line, "adv") ?? "0") * Math.hypot(a, b),
        upright: size > 0 && Math.abs(b) < 1e-6 * size && Math.abs(c) < 1e-6 * size && a > 0 && d < 0,
      });
    }
  }
  return { glyphs: out, width: size[0]!, height: size[1]! };
}

/** pdf.js の getTextContent（表示の座標） */
export interface PdfjsItem {
  readonly str: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly upright: boolean;
}
/** pdf.js が読むページ（表示の大きさと字のまとまり） */
export async function pdfjsPageInfo(file: string, pages: readonly number[], password?: string): Promise<Map<number, { width: number; height: number; items: PdfjsItem[] }>> {
  const script = fileURLToPath(new URL("./render/pdfjs-page-text.mjs", import.meta.url));
  const json = await exec(process.execPath, [script, file, pages.join(","), ...(password !== undefined ? [password] : [])]);
  const out = JSON.parse(json) as { pages: Record<string, { width: number; height: number; items: PdfjsItem[] }> };
  return new Map(Object.entries(out.pages).map(([n, p]) => [Number(n), p]));
}
export async function pdfjsPages(file: string, pages: readonly number[], password?: string): Promise<Map<number, PdfjsItem[]>> {
  return new Map([...(await pdfjsPageInfo(file, pages, password))].map(([n, p]) => [n, p.items]));
}
export async function pdfjsItems(file: string, page: number, password?: string): Promise<PdfjsItem[]> {
  const items = (await pdfjsPages(file, [page], password)).get(page);
  if (!items) throw new Error(`pdf.js が ${page} ページを読めない`);
  return items;
}

/** pdftotext -bbox の語（表示の座標） */
export interface PopplerWord {
  readonly text: string;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
export async function popplerWords(file: string, page: number, password?: string): Promise<PopplerWord[]> {
  const html = await exec("pdftotext", ["-f", String(page), "-l", String(page), "-bbox", "-enc", "UTF-8", ...(password !== undefined ? ["-upw", password] : []), file, "-"]);
  const out: PopplerWord[] = [];
  for (const m of html.matchAll(/<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([^<]*)<\/word>/g)) {
    out.push({ x0: Number(m[1]), y0: Number(m[2]), x1: Number(m[3]), y1: Number(m[4]), text: unescape(m[5]!) });
  }
  return out;
}

/** qpdf --check の終了コード（0 よい・3 警告・2 誤り） */
export async function qpdfCheck(file: string, password?: string): Promise<number> {
  return new Promise((ok) =>
    execFile("qpdf", ["--check", ...(password !== undefined ? [`--password=${password}`] : []), file], { maxBuffer: 64 << 20, timeout: 120_000 }, (e) => ok(e ? ((e as { code?: number }).code ?? 2) : 0)),
  );
}
/** qpdf の判定の悪さ（大きいほど悪い） */
export const badness = (code: number) => (code === 0 ? 0 : code === 3 ? 1 : 2);

/** pdffonts（poppler）で、ページの書体のうち、ファイルに埋め込まれたもの（emb が yes）の名前 */
export async function embeddedFonts(file: string, page: number, password?: string): Promise<Set<string>> {
  const out = await exec("pdffonts", ["-f", String(page), "-l", String(page), ...(password !== undefined ? ["-upw", password] : []), file]);
  const lines = out.split("\n");
  const dashes = lines.findIndex((l) => /^-+( -+)+\s*$/.test(l));
  if (dashes < 1) return new Set();
  // 欄の範囲は、見出しの下の「---」の並びで決まる（名前に空白があっても切れない）
  const cols: [number, number][] = [];
  for (const m of lines[dashes]!.matchAll(/-+/g)) cols.push([m.index, m.index + m[0].length]);
  const emb = lines[dashes - 1]!.indexOf("emb");
  const ei = cols.findIndex(([a, b]) => emb >= a && emb < b);
  const names = new Set<string>();
  for (const l of lines.slice(dashes + 1)) {
    if (l.trim() === "" || ei < 0) continue;
    if (l.slice(cols[ei]![0], cols[ei]![1]).trim() === "yes") names.add(l.slice(cols[0]![0], cols[0]![1]).trim());
  }
  return names;
}

// ---- 行と語 ---------------------------------------------------------------------------------------------------

/** MuPDF が描く字を、ベースライン・大きさ・字の間でまとめた行 */
export interface TracedLine {
  readonly y: number;
  readonly size: number;
  readonly glyphs: readonly DeviceGlyph[];
  readonly text: string;
  readonly x0: number;
  readonly x1: number;
}

/** 同じ行の字か：ベースラインの差が字の大きさの 0.05 倍まで、大きさの差が 1% まで */
export const sameRow = (a: { y: number; size: number }, b: { y: number; size: number }) => Math.abs(a.y - b.y) < 0.05 * a.size && Math.abs(a.size - b.size) < 0.01 * a.size;

/** 正立した、見える字（fill・stroke）を行にまとめる。字の間が字の大きさの 1.5 倍を超えたら、別の行（段・欄） */
export function tracedLines(glyphs: readonly DeviceGlyph[]): TracedLine[] {
  const visible = glyphs.filter((g) => g.upright && (g.kind === "fill_text" || g.kind === "stroke_text") && g.unicode.length > 0);
  const rows: DeviceGlyph[][] = [];
  for (const g of [...visible].sort((a, b) => a.y - b.y)) {
    let row: DeviceGlyph[] | undefined;
    for (let i = rows.length - 1; i >= 0 && rows[i]![0]!.y > g.y - g.size; i--) if (sameRow(rows[i]![0]!, g)) row = rows[i];
    if (row) row.push(g);
    else rows.push([g]);
  }
  const out: TracedLine[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let cur: DeviceGlyph[] = [];
    const flush = () => {
      if (cur.length === 0) return;
      const last = cur[cur.length - 1]!;
      // 空白の字がなくても、字の間が字の大きさの 0.15 倍を超えたら語の切れ目（読み手が空白を補う所）
      const text = cur.map((g, i) => (i > 0 && g.x - (cur[i - 1]!.x + cur[i - 1]!.adv) > 0.15 * g.size && !/\s/u.test(cur[i - 1]!.unicode) ? " " : "") + g.unicode).join("");
      out.push({ y: cur[0]!.y, size: cur[0]!.size, glyphs: cur, text, x0: cur[0]!.x, x1: last.x + last.adv });
      cur = [];
    };
    for (const g of row) {
      const prev = cur[cur.length - 1];
      if (prev && g.x - (prev.x + prev.adv) > 1.5 * g.size) flush();
      cur.push(g);
    }
    flush();
  }
  return out.sort((a, b) => a.y - b.y || a.x0 - b.x0);
}

/** 行の帯（表示の座標 [x0, y0, x1, y1]）：字の大きさで、上に 1.3 倍・下に 0.7 倍・左右に広げる */
export function band(l: { y: number; size: number }, x0: number, x1: number): [number, number, number, number] {
  return [x0 - l.size, l.y - 1.3 * l.size, x1 + 2.5 * l.size, l.y + 0.7 * l.size];
}

/** pdf.js が帯の中に読む字（空白を除く。左から） */
export function pdfjsIn(items: readonly PdfjsItem[], l: { y: number; size: number; x0: number; x1: number }): string {
  return items
    .filter((i) => i.upright && Math.abs(i.y - l.y) < 0.3 * l.size && i.x >= l.x0 - l.size && i.x < l.x1 + l.size)
    .sort((a, b) => a.x - b.x)
    .map((i) => i.str)
    .join("")
    .replace(/\s+/gu, "");
}
/** pdftotext が帯の中に読む語（空白を除く。左から） */
export function popplerIn(words: readonly PopplerWord[], l: { y: number; size: number; x0: number; x1: number }): string {
  return words
    .filter((w) => Math.abs((w.y0 + w.y1) / 2 - (l.y - 0.3 * l.size)) < 0.5 * l.size && w.x0 >= l.x0 - l.size && w.x1 <= l.x1 + 2 * l.size)
    .sort((a, b) => a.x0 - b.x0)
    .map((w) => w.text)
    .join("")
    .replace(/\s+/gu, "");
}

/**
 * pdftotext が帯の中の字の幅を測れているか：帯の中の語に、幅が0のものがない。poppler が書体の幅を読めないと、字をみな
 * 幅0で同じ所に置き、同じ所に重ねて描いた字として捨てる（issue11740_reduced、poppler 26.01）。字の位置を読めない読み手の
 * 読みは 2-1 の判定に使えないので、その行の 2-1 は MuPDF・pdf.js で判定する（ほかの確かめはそのまま）
 */
export function popplerMeasured(words: readonly PopplerWord[], l: { y: number; size: number; x0: number; x1: number }): boolean {
  return words
    .filter((w) => Math.abs((w.y0 + w.y1) / 2 - (l.y - 0.3 * l.size)) < 0.5 * l.size && w.x0 >= l.x0 - l.size && w.x1 <= l.x1 + 2 * l.size)
    .every((w) => w.x1 - w.x0 > 0.01 * l.size);
}

/** w が s に現れる数（重なって現れるものも数える） */
export const count = (s: string, w: string) => {
  let n = 0;
  for (let i = s.indexOf(w); w !== "" && i >= 0; i = s.indexOf(w, i + 1)) n++;
  return n;
};
/** 直す語に使う字：1字が1文字で、組み合わせの記号（\p{M}）の付かない文字の書記体系だけ */
export const WORD = /(?<![\p{L}\p{M}])[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{4,20}(?![\p{L}\p{M}])/gu;

/** 直す語の候補：字（文字）4〜20個、字ごとに1文字の字形 */
interface Candidate {
  readonly line: TracedLine;
  readonly word: string;
}

/** 編集：語の k 字目から */
export type Change = "swap" | "delete" | "double";
interface Planned {
  readonly line: TracedLine;
  readonly word: string;
  readonly change: Change;
  readonly k: number;
  readonly edited: string;
}
const apply = (word: string, change: Change, k: number): string =>
  change === "swap" ? word.slice(0, k) + word[k + 1] + word[k] + word.slice(k + 2) : change === "delete" ? word.slice(0, k) + word.slice(k + 1) : word.slice(0, k + 1) + word.slice(k);

// ---- 判定 -----------------------------------------------------------------------------------------------------

export type Status = "満たす" | "対象外" | "断った" | "不一致";
export interface Outcome {
  readonly file: string;
  readonly status: Status;
  /** 理由の種類（既知の記録と比べる。満たすときは空） */
  readonly reason: string;
  /** 手がかり（記録とは比べない） */
  readonly detail: string;
}

/** 監査の解像度（dpi）。全画素を比べる */
export const CORPUS_DPI = 72;

export function withTmp<T>(f: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "audit-corpus-"));
  return f(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/** 編集の前に、画面と同じく行を探す：行の文字列が word をちょうど1つ含む行（ページにちょうど1つ） */
function productLine(editor: DocumentEditor, page: number, word: string): { index: number; line: EditableLine } | null {
  const lines = editor.page(page).lines;
  const hits = lines.map((l, i) => [i, l] as const).filter(([, l]) => count(lineText(l), word) === 1);
  const all = lines.reduce((n, l) => n + count(lineText(l), word), 0);
  return hits.length === 1 && all === 1 ? { index: hits[0]![0], line: hits[0]![1] } : null;
}

/** 1つのファイルを監査する */
export async function auditFile(file: string, seed: number): Promise<Outcome> {
  const path = join(PDFS, file);
  const password = passwordOf(file);
  const data = new Uint8Array(readFileSync(path));
  const out = (status: Status, reason: string, detail = ""): Outcome => ({ file, status, reason, detail });

  // 1. 直す語を、MuPDF の字から選ぶ（pdf.js・pdftotext も帯の中にちょうど1つ読むもの）。実装者の答えによらない
  const random = rng(seed);
  let chosen: { page: number; plans: Planned[]; traced: DeviceGlyph[]; items: PdfjsItem[]; words: PopplerWord[] } | null = null;
  // ページは実装者の答え（ページの数）によらず、独立した実装が読める最初の3ページから選ぶ
  // pdf.js が直せる語を1つも読まないページは、ほかの読み手を待たずに飛ばす（画像だけのページ・壊れたページで時間を使わない）
  const first = await pdfjsPages(path, [1, 2, 3], password).catch(() => new Map<number, PdfjsItem[]>());
  for (let p = 0; p < 3 && !chosen; p++) {
    let traced: DeviceGlyph[];
    let words: PopplerWord[];
    const items = first.get(p + 1);
    if (!items || !new RegExp(WORD.source, "u").test(items.map((i) => i.str).join(""))) continue;
    try {
      [traced, words] = await Promise.all([traceGlyphs(path, p + 1, password), popplerWords(path, p + 1, password)]);
    } catch {
      continue; // 独立した実装が読めないページは選ばない
    }
    const lines = tracedLines(traced);
    const pageText = lines.map((l) => l.text).join("\n");
    const candidates: Candidate[] = [];
    for (const l of lines) {
      if (l.glyphs.some((g) => [...g.unicode].length !== 1)) continue; // 合字などは字と文字が合わない
      if (/\p{M}/u.test(l.text)) continue; // 組み合わせの記号（⃝ など）は、字の左右の順が読み手で揺れる
      for (const m of l.text.matchAll(WORD)) {
        const word = m[0];
        if (count(pageText, word) !== 1) continue;
        if (count(pdfjsIn(items, l), word) !== 1 || count(popplerIn(words, l), word) !== 1) continue;
        candidates.push({ line: l, word });
      }
    }
    // 決まった種の順に並べ、異なる行から最多3つ
    const order = candidates.map((c) => [random(), c] as const).sort((a, b) => a[0] - b[0]).map(([, c]) => c);
    const plans: Planned[] = [];
    const changes: Change[] = ["swap", "delete", "double"];
    // 段（欄）の右の端：同じ大きさで、左の端が字の大きさの範囲でそろう行の、右の端のいちばん右
    const right = (l: TracedLine) => Math.max(...lines.filter((m) => Math.abs(m.size - l.size) < 0.01 * l.size && Math.abs(m.x0 - l.x0) < l.size).map((m) => m.x1));
    // 段落の終わりの行：下に、字の大きさの 2.2 倍の内に、同じ大きさで左右の重なる行がない（字を消しても、次の行の字が
    // 上がってこない。和文はどの字の間でも行を分けられるので、途中の行で消すと、次の行の初めの字が上がるのが自然な組み）
    const last = (l: TracedLine) => !lines.some((m) => m !== l && m.y > l.y + 0.5 * l.size && m.y - l.y < 2.2 * l.size && Math.abs(m.size - l.size) < 0.01 * l.size && m.x0 < l.x1 && m.x1 > l.x0);
    for (const c of order) {
      if (plans.length === changes.length) break;
      // 直す行は、ベースラインが字の大きさより離れた、別々の行（同じ行の2か所を直すと、読む範囲が重なる）
      if (plans.some((q) => Math.abs(q.line.y - c.line.y) < Math.max(q.line.size, c.line.size))) continue;
      const change = changes[plans.length]!;
      // 字数の変わる編集は、段落の終わりの行だけ。1字重ねるのは、さらに段の右の端まで字の大きさの3倍より余る行だけ
      // （自然な組みでも、ほかの行が動かない。ほかの行が動く場面は、段落の組み直しの監査で見る）
      if (change !== "swap" && !last(c.line)) continue;
      if (change === "double" && c.line.x1 + 3 * c.line.size > right(c.line)) continue;
      const ks = [...c.word.slice(0, change === "swap" ? -1 : undefined)].map((_, k) => k).filter((k) => change !== "swap" || c.word[k] !== c.word[k + 1]);
      if (ks.length === 0) continue;
      const k = ks[Math.floor(random() * ks.length)]!;
      const edited = apply(c.word, change, k);
      if (count(pageText, edited) > 0) continue; // 直した語が、ページのほかの所にある語と同じにならない
      plans.push({ line: c.line, word: c.word, change, k, edited });
    }
    if (plans.length > 0) chosen = { page: p, plans, traced, items, words };
  }
  if (!chosen) return out("対象外", "直す語がない");
  const { page, plans } = chosen;

  // 2. 実装者の入口で開く（開けなければ断った）
  let opened: Awaited<ReturnType<typeof openForEdit>>;
  try {
    opened = await openForEdit(data, password);
  } catch (e) {
    return out("断った", "開けない", String((e as Error).message).slice(0, 200));
  }

  // 3. 画面と同じ入口で直す
  const { doc, editor } = opened;
  for (const plan of plans) {
    const found = productLine(editor, page, plan.word);
    if (!found) return out("断った", "行がない", `「${plan.word}」を含む行が、実装者の行の中にちょうど1つない`);
    const text = lineText(found.line);
    const at = text.indexOf(plan.word) + plan.k;
    const [start, end, insert] = plan.change === "swap" ? [at, at + 2, plan.word[plan.k + 1]! + plan.word[plan.k]!] : plan.change === "delete" ? [at, at + 1, ""] : [at, at, plan.word[plan.k]!];
    let from: number;
    let to: number;
    try {
      from = stopAt(found.line, start);
      to = stopAt(found.line, end);
    } catch {
      return out("断った", "字の境目でない", `「${text}」の ${start}〜${end}`);
    }
    try {
      const r = editor.page(page).edit({ line: found.index, index: from }, { line: found.index, index: to }, insert);
      if (!r.changed || r.rejected.length > 0 || r.refused) return out("断った", "直さない", JSON.stringify({ changed: r.changed, rejected: r.rejected, refused: r.refused }).slice(0, 300));
    } catch (e) {
      const name = (e as Error).name;
      return name === "EditError" || name === "PdfError" ? out("断った", `例外 ${name}`, String((e as Error).message).slice(0, 200)) : out("不一致", "例外", String((e as Error).stack).slice(0, 400));
    }
  }
  // 直したもの（手がかりに書く）
  const what = plans.map((q) => `${q.change} ${q.word}→${q.edited} y=${q.line.y.toFixed(1)}`).join("・");
  const bad = (reason: string, detail: string) => out("不一致", reason, `${detail}［${page + 1} ページ：${what}］`);
  const saved = doc.save({ randomBytes: fixedRandom(41) });

  // 1-2 のため：取り消せるだけ取り消して保存したもの
  while (editor.canUndo) editor.undo();
  const undone = doc.save({ randomBytes: fixedRandom(41) });

  return withTmp(async (dir) => {
    const after = join(dir, "after.pdf");
    writeFileSync(after, saved);
    const back = join(dir, "undone.pdf");
    writeFileSync(back, undone);
    // 監査役が調べるとき（AUDIT_CORPUS_KEEP=<フォルダ>）：直したもの・取り消したものを残す
    const keep = process.env.AUDIT_CORPUS_KEEP;
    if (keep) (writeFileSync(join(keep, `${file}.after.pdf`), saved), writeFileSync(join(keep, `${file}.undone.pdf`), undone));

    // qpdf の判定が悪くならない
    const [q0, q1] = await Promise.all([qpdfCheck(path, password), qpdfCheck(after, password)]);
    if (badness(q1) > badness(q0)) return bad("qpdf", `qpdf --check：元 ${q0}、直したもの ${q1}`);

    // 1-3 字・2-1・2-2：MuPDF の字
    // 元を読めた独立した実装が、直したものを読めなければ不一致
    let traced1: DeviceGlyph[];
    try {
      traced1 = await traceGlyphs(after, page + 1, password);
    } catch (e) {
      return bad("2-1 MuPDF", `直したものを読めない（${String((e as Error).message).slice(0, 200)}）`);
    }
    const sig = (g: DeviceGlyph) => `${g.kind}|${g.font}|${g.color}|${g.glyph}|${g.unicode}|${g.x.toFixed(2)}|${g.y.toFixed(2)}|${g.size.toFixed(3)}`;
    const before = new Map<string, number>();
    for (const g of chosen!.traced) before.set(sig(g), (before.get(sig(g)) ?? 0) + 1);
    const changed: DeviceGlyph[] = [];
    for (const g of traced1) {
      const n = before.get(sig(g)) ?? 0;
      if (n > 0) before.set(sig(g), n - 1);
      else changed.push(g);
    }
    for (const g of chosen!.traced) if ((before.get(sig(g)) ?? 0) > 0) (before.set(sig(g), before.get(sig(g))! - 1), changed.push(g));
    // 同じ見た目の行（目次の点線・上付きの字のように、ベースラインが少しずれた字も含む）：ベースラインの差が字の大きさの 0.6 倍まで
    const near = (g: DeviceGlyph, q: Planned) => Math.abs(g.y - q.line.y) < 0.6 * q.line.size;
    const onEdited = (g: DeviceGlyph) => plans.some((q) => near(g, q));
    const stray = changed.filter((g) => !onEdited(g));
    if (stray.length > 0) {
      const ys = [...new Set(stray.map((g) => g.y.toFixed(1)))].slice(0, 6).join(",");
      return bad("1-3 字", `直した行の外で ${stray.length} 字が変わった（y=${ys}。初め：${JSON.stringify(stray[0])}）`);
    }

    let items1: PdfjsItem[];
    let words1: PopplerWord[];
    try {
      items1 = await pdfjsItems(after, page + 1, password);
    } catch (e) {
      return bad("2-1 pdf.js", `直したものを読めない（${String((e as Error).message).slice(0, 200)}）`);
    }
    try {
      words1 = await popplerWords(after, page + 1, password);
    } catch (e) {
      return bad("2-1 pdftotext", `直したものを読めない（${String((e as Error).message).slice(0, 200)}）`);
    }
    for (const q of plans) {
      // 読む範囲：元の行の字の範囲（1字重ねる分と、字の縁を含めて広げる）。隣の段の字は入れない
      const range = { ...q.line, x0: q.line.x0 - 0.5 * q.line.size, x1: q.line.x1 + 1.5 * q.line.size };
      const inRange = (g: DeviceGlyph) => g.upright && (g.kind === "fill_text" || g.kind === "stroke_text") && sameRow(q.line, g) && g.x >= range.x0 && g.x < range.x1;
      const on = traced1.filter(inRange).sort((a, b) => a.x - b.x);
      // 直す語はページにちょうど1つなので、読んだ字の中の語を直したものが、期待する字（空白は比べない）
      const edit = (t: string) => t.replace(/\s+/gu, "").replace(q.word, q.edited);
      const mu0 = edit(chosen!.traced.filter(inRange).sort((a, b) => a.x - b.x).map((g) => g.unicode).join(""));
      const mu1 = on.map((g) => g.unicode).join("").replace(/\s+/gu, "");
      if (mu1 !== mu0) return bad("2-1 MuPDF", `「${mu0}」のはずが「${mu1}」`);
      const pj0 = edit(pdfjsIn(chosen!.items, range));
      const pj1 = pdfjsIn(items1, range);
      if (pj1 !== pj0) return bad("2-1 pdf.js", `「${pj0}」のはずが「${pj1}」`);
      const pt0 = edit(popplerIn(chosen!.words, range));
      const pt1 = popplerIn(words1, range);
      if (pt1 !== pt0 && popplerMeasured(chosen!.words, range)) return bad("2-1 pdftotext", `「${pt0}」のはずが「${pt1}」`);
      const styles = new Set(q.line.glyphs.map((g) => `${g.kind}|${g.font}|${g.color}|${g.size.toFixed(3)}`));
      const odd = on.find((g) => !styles.has(`${g.kind}|${g.font}|${g.color}|${g.size.toFixed(3)}`));
      if (odd) return bad("2-2 字の形", `「${odd.unicode}」が元の行にないフォント・色・大きさ・描き方（${odd.font} ${odd.color} ${odd.size.toFixed(2)} ${odd.kind}）`);
    }

    // 1-3 画素：直した行の帯の外は、5つの描画系で元と1画素も違わない。1-2：取り消したものは、ページ全体が元と同じ
    const s = CORPUS_DPI / 72;
    // 埋め込まれていない書体の字は、描画系がその機械にある代わりの書体で描く（字の幅・位置が MuPDF と違い、機械でも
    // 変わる）。そういう字のある行は、行の帯をページの幅いっぱいにとる（行の外＝上下の行は、同じく1画素も違わない）
    const embedded = await embeddedFonts(path, page + 1, password).catch(() => new Set<string>());
    const except: PixelBox[] = plans.map((q) => {
      const xs = changed.filter((g) => near(g, q)).flatMap((g) => [g.x, g.x + g.adv]);
      const wide = q.line.glyphs.some((g) => !embedded.has(g.font));
      const [x0, y0, x1, y1] = band(q.line, wide ? -1e6 : Math.min(q.line.x0, ...xs), wide ? 1e6 : Math.max(q.line.x1, ...xs));
      return [Math.floor(x0 * s) - 2, Math.floor(y0 * s) - 2, Math.ceil(x1 * s) + 2, Math.ceil(y1 * s) + 2];
    });
    const renders = await Promise.all(
      RENDERERS.map(async (r): Promise<[Renderer, Raster | null, Raster | null, Raster | null]> => {
        const a = await r.renderPage(path, page + 1, CORPUS_DPI, password).catch(() => null);
        if (!a) return [r, null, null, null];
        const [b, c] = await Promise.all([r.renderPage(after, page + 1, CORPUS_DPI, password).catch(() => null), r.renderPage(back, page + 1, CORPUS_DPI, password).catch(() => null)]);
        return [r, a, b, c];
      }),
    );
    for (const [r, a, b, c] of renders) {
      if (!a) continue; // 元を描けない描画系は比べられない（元の文書の性質）
      if (!b) return bad(`1-3 ${r.name}`, "直したものを描けない");
      const d = difference(a, b, except);
      if (d.pixels > 0) return bad(`1-3 ${r.name}`, `直した行の外で ${d.pixels} 画素が違う（${d.box?.join(",")}）`);
      if (!c) return bad(`1-2 ${r.name}`, "取り消したものを描けない");
      const u = difference(a, c);
      if (u.pixels > 0) return bad(`1-2 ${r.name}`, `取り消したもので ${u.pixels} 画素が違う（${u.box?.join(",")}）`);
    }
    return out("満たす", "", what);
  });
}

/** コーパスの版（tests/corpus/sources.json） */
export function corpusSource(): { repo: string; commit: string } {
  return JSON.parse(readFileSync(fileURLToPath(new URL("../corpus/sources.json", import.meta.url)), "utf8")).pdfjs;
}

/**
 * 判定に使う独立した実装のうち、OS から入れるもの（MuPDF・poppler・Ghostscript・qpdf）の版。選ぶ語と読み方・描き方が
 * 版で変わるので、既知の記録（tests/corpus/known.ts）は、この版ごとに持つ（pdf.js・PDFium は lockfile で固定）。
 */
export function toolVersions(): string {
  // mutool -v・pdftotext -v は版を標準エラーに書く
  const v = (cmd: string, arg: string, re: RegExp) => {
    const r = spawnSync(cmd, [arg], { encoding: "utf8" });
    return re.exec(`${r.stdout}${r.stderr}`)?.[1] ?? "?";
  };
  const n = /([0-9]+(?:\.[0-9]+)+)/;
  return `MuPDF ${v("mutool", "-v", n)}・poppler ${v("pdftotext", "-v", n)}・Ghostscript ${v("gs", "--version", n)}・qpdf ${v("qpdf", "--version", n)}`;
}
