// 実在のPDFのコーパス（pdf.js のテスト用PDF。tests/corpus）で、段落を組み直す編集が要件を満たすかを、独立した実装で判定する。
// 実装者の gate の「ファイルごとの今日の結果」の表（reflow-N.tsv）の置き換え（2026-12-07 ユーザー：「Gateを緩められるなら、
// それは意味がない」、#6 の提案 C）。行の中の編集（tests/lib/corpus.ts）と同じく、覚えるのは要件を満たさなかったファイルと
// 理由の種類だけ（tests/corpus/known.ts）。
//
// 根拠：requirements.md の条件1・2（1-2・1-3・2-1・2-2・2-5・2-6）、独立した実装（MuPDF の trace・pdf.js・poppler の
// pdftotext と5つの描画系・qpdf）。どの段落を、どこで直すかは、実装者の答えではなく、MuPDF が描く字から監査役が決める。
//
// 段落（監査役の見つけ方。MuPDF の字だけから）：
//   同じ大きさ・同じ書体・同じ色・同じ描き方の字だけの行が、同じ行送りで3行以上続き、2行目からの左の端がそろう（1行目は
//   字下げしてよい）。行の終わりにハイフンがない。行の終わりで、次の行の初めの語が、その段の幅（行の右の端のいちばん右）
//   に入るなら、そこで段落が終わる（作者が改行した所）。両端揃えの段落は、終わりの行のほかが、どれも同じ右の端で終わる。
//   段落の帯（読む範囲）に、段落のほかの字がない。pdf.js・pdftotext の読む段落の字が、MuPDF と同じ（空白は比べない）。
// 編集（画面と同じ入口 PageEditor.edit。入れる語は、その段落にある語：元のフォントに字形がある）：
//   1. 行をまたいで消す：k 行目（1 ≦ k ≦ 行の数 − 2）の終わりの語の後ろから、次の行の初めの語の終わりまで（1語消える）
//   2. 語を足す：1行目の、終わりでない語の後ろに、空白と2語を打つ
// 判定（作者が初めからこう書いていたら、の組み：条件2「元の書体・組版のまま自然に直る」）：
//   2-1 MuPDF・pdf.js・pdftotext のどれで読んでも、段落の字は、元の段落を同じように直した文字列（MuPDF は語の並び、
//       ほかは空白を比べない）
//   2-2 段落の字は、元の段落と同じフォント・大きさ・色・描き方
//   2-5 語の中の字の間は、元の段落の語の中の字の間のどれか。両端揃えでない段落の語の間は、元の語の間の範囲
//   2-6 行は、元の段落の行の位置に並ぶ：i 行目のベースラインは元の i 行目と同じ行送りの上、左の端は元の同じ行（2行目
//       からは段の左の端）。段の幅を超えない（元の行が次の語を入れずに終わった所より右へ出ない）。前から詰める（終わり
//       でない行は、次の語が段の幅のうちに入らない）。両端揃えの段落は、終わりでない行が段の右の端で終わる
//   行の数が変わらないとき：
//     1-3 字：MuPDF の字のうち、段落の帯の外のものは、何も変わらない
//     1-3 画素：5つの描画系で、段落の帯の外が、元と1画素も違わない
//   行の数が変わるとき（後ろを送る・上げる。requirements.md 1-3、2026-12-09 ユーザーの決定「形を保って動くならよい」）：
//     1-3 字：MuPDF の字のうち、段落の帯の外のものは、元のままか、段落より下のものが、増えた・減った行の数 × 行送り
//       だけ縦に動いたもの（どれも同じ長さ）。字の数は変わらない。送った字が、動かない字に重ならない（元の文書でも、
//       その動かない字に同じ所で送る側の字が重なっていたなら、作者の文書にあった重なり：数えず、画素はその所を比べない）
//     1-3 画素：5つの描画系で、送った長さがちょうど整数の画素になる解像度で描き、段落の帯の外の物（地でない画素の
//       かたまり）が、元のままか、段落より下のものが形を保ってその画素だけ動いたもので、ほかは1画素も違わない
//       （render.ts の sentDifference。描画系の丸めのため、送る画素の数を3つまで増やした解像度でも見る）。送った部分の
//       地が一様でない（背景の画像の上の字）ページは、画素は段落より上だけ見て「対象外（送り（地））」
//     1-3 ページの外：送った字が、ページ（描画の範囲）の外へ出ない。送ると物がページの外へ出る場面は、ページをまたぐ
//       流れができるまで、断って理由を出すのが要件（2026-12-11 ユーザーの決定）：断れば「断った」（既知の記録と比べる）。
//       字のほかの物（注釈の外観・図形・画像）がページの外へ出ると、画素の判定で、元の所が変わって違う
//   2-6 組みは直したあとの文字列で決まる：足す語を1字ずつ（返るキャレットの位置に）打っても、ページの見える字の組みは
//       まとめて入れたときと同じ。足す語だけを打って、打った所を選んで消すと、ページの見える字の組みは元と同じ
//   qpdf --check の判定が元より悪くならない
//   1-2 取り消せるだけ取り消して保存したものは、そのページの描画が、5つの描画系で元と1画素も違わない
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lineText, type DocumentEditor, type EditResult } from "@pdf-editor/core";
import {
  badness,
  CORPUS,
  CORPUS_DPI,
  embeddedFonts,
  passwordOf,
  pdfjsIn,
  pdfjsItems,
  pdfjsPageInfo,
  popplerIn,
  popplerWords,
  qpdfCheck,
  traceGlyphs,
  tracePage,
  tracedLines,
  withTmp,
  type DeviceGlyph,
  type Outcome,
  type PdfjsItem,
  type PopplerWord,
  type Status,
  type TracedLine,
} from "./corpus";
import { openForEdit, stopAt } from "./editing";
import { addedPages, isProblem, offPage, otherPagesDrawn, pageCount, sameGlyphs, sheetDifference, sheetOffset, sheetShift, visible, withoutAnnots, type TracedPage } from "./flow";

export { offPage } from "./flow";
import { difference, groundShare, RENDERERS, sentDifference, type PixelBox, type Raster, type Renderer } from "./render";
import { addedOutside, columnStrip, editedRegions, glyphsOnStrip, groundOf, itemsOnStrip, phaseDifference, regionOf, regionPixels, stackHeight, stackRasters, stripScales, wordsOnStrip, type Strip } from "./strip";
import { fixedRandom, rng } from "./util";

const PDFS = join(CORPUS, "test", "pdfs");

// ---- 語と段落 ---------------------------------------------------------------------------------------------------

/**
 * 行の中の語（MuPDF の字）：見える字の間が字の大きさの 0.15 倍を超える所で切る。空白の字は見えないので、語の切れ目に
 * 数えない（語の間の空白の字が、次の語の字に重なって描かれても、語は分かれない）
 */
export interface Word {
  readonly text: string;
  readonly x0: number;
  readonly x1: number;
  readonly glyphs: readonly DeviceGlyph[];
}
export function wordsOf(l: TracedLine): Word[] {
  const out: Word[] = [];
  let cur: DeviceGlyph[] = [];
  const flush = () => {
    if (cur.length > 0) out.push({ text: cur.map((g) => g.unicode).join(""), x0: cur[0]!.x, x1: cur[cur.length - 1]!.x + cur[cur.length - 1]!.adv, glyphs: cur });
    cur = [];
  };
  for (const g of l.glyphs) {
    if (/^\s+$/u.test(g.unicode)) continue;
    const prev = cur[cur.length - 1];
    if (prev && g.x - (prev.x + prev.adv) > 0.15 * g.size) flush();
    cur.push(g);
  }
  flush();
  return out;
}

export const style = (g: DeviceGlyph) => `${g.kind}|${g.font}|${g.color}|${g.size.toFixed(3)}`;
/** 語の間（前の語の終わりから次の語の初めまで） */
const gapsOf = (ws: readonly Word[]) => ws.slice(1).map((w, i) => w.x0 - ws[i]!.x1);
/** 語の中の字の間（前の字の送りの終わりから次の字まで） */
const innerGaps = (ws: readonly Word[]) => ws.flatMap((w) => w.glyphs.slice(1).map((g, i) => g.x - (w.glyphs[i]!.x + w.glyphs[i]!.adv)));
/** 語の幅と、語の間 sp で組んだ行の長さ */
const natural = (ws: readonly Word[], sp: number) => ws.reduce((n, w) => n + (w.x1 - w.x0), 0) + Math.max(0, ws.length - 1) * sp;

/** 監査役が MuPDF の字から見つけた段落 */
export interface Paragraph {
  readonly lines: readonly TracedLine[];
  readonly words: readonly (readonly Word[])[];
  readonly size: number;
  /** 行送り（ベースラインの間） */
  readonly pitch: number;
  /** 1行目の左の端・2行目からの左の端 */
  readonly first: number;
  readonly left: number;
  /** 行の右の端のいちばん右（段の幅の下限）と、元の行が次の語を入れずに終わった所（段の幅の上限） */
  readonly right: number;
  readonly upper: number;
  /** 段落の帯の右の端の限り（右の隣の段の手前。なければ Infinity） */
  readonly reach: number;
  readonly justified: boolean;
  /** 行の終わりの見分け（i 行目と i+1 行目の間） */
  readonly breaks: readonly Break[];
  /** 段落の字の書体・大きさ・色・描き方 */
  readonly styles: ReadonlySet<string>;
  /** 自然な語の間の範囲（両端揃えでは終わりの行の。分からなければ null）・語の中の字の間 */
  readonly gaps: readonly [number, number] | null;
  /** 前から詰めたかを見られるか（両端揃えで、元の行が自然な語の間でも次の語を入れられないとき。両端揃えでなければ真） */
  readonly packed: boolean;
  readonly inner: readonly number[];
}

/**
 * 段落の帯（表示の座標 [x0, y0, x1, y1]）：左右は字の大きさだけ広げ、上下は1行目の字の高さ（大きさの 0.9 倍）から
 * 終わりの行の下がり（0.25 倍）まで。lines を与えれば、その行の数の段落の帯
 */
export function box(p: Pick<Paragraph, "size" | "first" | "left" | "upper" | "reach"> & { readonly lines: readonly { readonly y: number }[] }, rows = p.lines.length): [number, number, number, number] {
  const pitch = p.lines.length > 1 ? p.lines[1]!.y - p.lines[0]!.y : 0;
  return [Math.min(p.first, p.left) - p.size, p.lines[0]!.y - 0.9 * p.size, Math.min(p.upper + 1.5 * p.size, p.reach), p.lines[0]!.y + (rows - 1) * pitch + 0.25 * p.size];
}

/** 段落として使わなかった理由（監査役が調べるとき） */
export const rejected = new Map<string, number>();
const why = (r: string): null => (rejected.set(r, (rejected.get(r) ?? 0) + 1), null);

const sameSize = (a: number, b: number) => Math.abs(a - b) < 0.01 * a;

/** ページの段落（監査役の見つけ方。上の説明）。glyphs は MuPDF の trace のすべての字 */
export function paragraphsOf(glyphs: readonly DeviceGlyph[], pageWidth = Infinity): Paragraph[] {
  // 行の左右の端は、語の端（行の初め・終わりの空白の字は含めない）
  const lines = tracedLines(glyphs).flatMap((l) => {
    const ws = wordsOf(l);
    return ws.length === 0 ? [] : [{ ...l, x0: ws[0]!.x0, x1: ws[ws.length - 1]!.x1 }];
  });
  // 段（同じ大きさの行が、同じ行送りで、左右が重なって続く）を、上から辿る
  const next = new Map<TracedLine, TracedLine>();
  for (const l of lines) {
    let best: TracedLine | null = null;
    for (const m of lines) {
      if (m === l || !sameSize(m.size, l.size) || m.y - l.y < 0.9 * l.size || m.y - l.y > 2.2 * l.size || m.x0 >= l.x1 || m.x1 <= l.x0) continue;
      if (!best || m.y < best.y || (m.y === best.y && Math.abs(m.x0 - l.x0) < Math.abs(best.x0 - l.x0))) best = m;
    }
    // 間に、ほかの行（大きさの違う字・上付きの字）がない
    if (best && !lines.some((m) => m !== l && m !== best && m.y > l.y + 0.2 * l.size && m.y < best!.y - 0.2 * l.size && m.x0 < Math.max(l.x1, best!.x1) && m.x1 > Math.min(l.x0, best!.x0))) next.set(l, best);
  }
  const hasPrev = new Set(next.values());
  const out: Paragraph[] = [];
  for (const start of lines) {
    if (hasPrev.has(start)) continue;
    const chain: TracedLine[] = [start];
    for (let l = next.get(start); l && !chain.includes(l); l = next.get(l)) chain.push(l);
    // 行送りと左の端で切る（字下げした行は、段落の初め）
    const runs: TracedLine[][] = [];
    let run: TracedLine[] = [];
    for (const l of chain) {
      const prev = run[run.length - 1];
      if (prev) {
        const pitch = run.length >= 2 ? run[1]!.y - run[0]!.y : null;
        const base = run.length >= 2 ? run[1]!.x0 : null;
        const ok =
          (pitch === null || Math.abs(l.y - prev.y - pitch) < 0.03 * l.size) &&
          (base === null ? l.x0 <= prev.x0 + 0.05 * l.size && prev.x0 - l.x0 < 8 * l.size : Math.abs(l.x0 - base) < 0.05 * l.size);
        if (!ok) (runs.push(run), (run = []));
      }
      run.push(l);
    }
    runs.push(run);
    for (const r of runs) out.push(...split(r, glyphs, lines, pageWidth));
  }
  return out;
}

/** 箇条書きの印・番号（行の初めの語がこれなら、段落の初め） */
const MARKER = /^(?:[•◦▪▫‣⁃∙●○■□–—*>-]|\((?:\d+|[a-zA-Z]|[ivxIVX]+)\)|(?:\d+|[a-zA-Z]|[ivxIVX]+)[.)]|\d+(?:\.\d+)+\.?)$/u;

/** 行の終わり：作者が改行した・入らないので送った・語を分けて送った（ハイフン）・決まらない */
type Break = "hard" | "soft" | "hyphen" | "?";
/** 行の終わりのハイフン（語を分けた印） */
const HYPHEN = /[-\u00ad\u2010]$/u;

/** 行の終わりの見分けの余裕（字の大きさに対して）：これより際どい行の終わりは、作者が改行したかが決まらない */
const MARGIN = 0.3;

/**
 * 続く行の並び（同じ行送り・左の端）を、作者が改行した所で段落に分け、使えるものを返す。
 * 行の終わりは、次の行の初めの語が
 *   - 語の間をいちばん広くとっても、段の右の端（行の右の端のいちばん右）より余裕をもって手前に入る：作者が改行した所
 *   - 語の間をいちばん狭くとっても、段の右の端より余裕をもって先へ出る：入らないので送った所（段落の中）
 *   - どちらでもない：決まらない（その行の終わりを含む段落は使わない。実装者の段の幅の見積もりで、どちらにもなりうる）
 * 次の行が箇条書きの印・番号で始まれば、作者が改行した所。行の終わりがハイフンなら、語を分けて送った所。
 * 段落は、作者が改行した所で分ける。決まらない行の終わりは、段落の中に残し、直したあとは、そこで改行していても
 * よい（実装者が、そこを段落の終わりと見てもよい）とする。
 */
function split(run: readonly TracedLine[], all: readonly DeviceGlyph[], page: readonly TracedLine[], pageWidth: number): Paragraph[] {
  if (run.length < 3) return [];
  const words = run.map(wordsOf);
  const size = run[0]!.size;
  const gaps = words.flatMap(gapsOf);
  if (gaps.length === 0) return [];
  const right = Math.max(...run.map((l) => l.x1));
  const [gmin, gmax] = [Math.min(...gaps), Math.max(...gaps)];
  if (!(gmin > 0.1 * size)) {
    if (process.env.AUDIT_PARA_DEBUG2) {
      const i = words.findIndex((ws) => gapsOf(ws).includes(gmin));
      console.log("語の間", (gmin / size).toFixed(3), JSON.stringify(words[i]!.map((w) => w.text).slice(0, 12)), JSON.stringify(run[i]!.text.slice(0, 80)));
    }
    return (why("語の間"), []);
  }
  const width = (w: Word) => w.x1 - w.x0;
  const kind = (i: number): Break => {
    const next = words[i + 1]![0]!;
    if (MARKER.test(next.text)) return "hard";
    if (HYPHEN.test(words[i]![words[i]!.length - 1]!.text)) return "hyphen";
    if (run[i]!.x1 + gmax + width(next) <= right - MARGIN * size) return "hard";
    if (run[i]!.x1 + gmin + width(next) >= right + MARGIN * size) return "soft";
    return "?";
  };
  const kinds = run.slice(0, -1).map((_, i) => kind(i));
  // 作者が改行した所の次の行が、字下げ・行送り・印のどれでも段落の初めと分からない並び（段落の初めを見た目で示さない文書）
  // では、満ちた行の終わりも、段落の終わりでありうる：入らないので送った所と決められない
  // （その上、作者の改行が、次の語が入るかで決まっていないこともある：前から詰めたかは見ない）
  const unmarked = kinds.some((k, i) => k === "hard" && !MARKER.test(words[i + 1]![0]!.text));
  if (unmarked) for (const [i, k] of kinds.entries()) if (k === "soft") kinds[i] = "?";
  const out: Paragraph[] = [];
  let from = 0;
  for (let e = 0; e < run.length; e++) {
    if (e < run.length - 1 && kinds[e] !== "hard") continue;
    const p = make(run.slice(from, e + 1), words.slice(from, e + 1), kinds.slice(from, e), { right, gmin, gmax, pageWidth, unmarked }, all, page);
    if (p) out.push(p);
    from = e + 1;
  }
  return out;
}

function make(
  lines: readonly TracedLine[],
  words: readonly (readonly Word[])[],
  breaks: readonly Break[],
  col: { readonly right: number; readonly gmin: number; readonly gmax: number; readonly pageWidth: number; readonly unmarked: boolean },
  all: readonly DeviceGlyph[],
  page: readonly TracedLine[],
): Paragraph | null {
  if (lines.length < 3) return null;
  const size = lines[0]!.size;
  // 文章の段落：終わりでない行は4語以上。表の点線（リーダー）のある行はない
  if (words.slice(0, -1).some((ws) => ws.length < 4)) return why("語が少ない");
  if (words.some((ws) => ws.filter((w) => /^[.·…_]+$/u.test(w.text)).length >= 3)) return why("点線");
  const glyphs = lines.flatMap((l) => l.glyphs);
  const styles = new Set(glyphs.map(style));
  // 字と文字が1対1（組み合わせの記号がない）。終わりの行はハイフンで終わらない
  if (glyphs.some((g) => [...g.unicode].length !== 1 || /\p{M}/u.test(g.unicode))) return why("字と文字");
  if (HYPHEN.test(words[words.length - 1]![words[words.length - 1]!.length - 1]!.text)) return why("ハイフン");
  // 語の切れ目がはっきりしている：語の中の字の間は字の大きさの 0.08 倍まで、語の間は 0.2 倍から（その間の字の間は、
  // 語を分けるかが読み方で揺れる）
  if (innerGaps(words.flat()).some((g) => g > 0.08 * size) || col.gmin < 0.2 * size) return why("語の切れ目");
  const pitch = lines[1]!.y - lines[0]!.y;
  const left = lines[1]!.x0;
  const { right, gmin, gmax } = col;
  const last = lines.length - 1;
  const width = (w: Word) => w.x1 - w.x0;
  // 両端揃え：終わりの行のほかが、同じ右の端で終わり、語の間の平均が終わりの行と違う行がある
  const mean = (ws: readonly Word[]) => gapsOf(ws).reduce((a, b) => a + b, 0) / Math.max(1, ws.length - 1);
  const justified = lines.slice(0, last).every((l) => Math.abs(l.x1 - right) < 0.05 * size) && words.slice(0, last).some((ws) => Math.abs(mean(ws) - mean(words[last]!)) > 0.02 * size);
  // 段落の初めと終わりが分かる（段落の続きを、ほかの行と取り違えない）：上の行（字の大きさの 2.2 倍の内で、左右が重なる
  // もの）があれば、この段落が字下げ・印で始まるか、上の行の後ろにこの段落の初めの語が余裕をもって入る（作者が改行した
  // 所）。下の行も同じ
  const near = (y0: number, y1: number) => page.filter((m) => !lines.includes(m) && m.y > y0 && m.y < y1 && m.x0 < right && m.x1 > left);
  const firstWord = (m: TracedLine) => wordsOf(m)[0]!;
  const fitsAfter = (x1: number, w: Word) => x1 + gmax + width(w) <= right - MARGIN * size;
  const opens = (x0: number, w: Word) => x0 > left + 0.5 * size || MARKER.test(w.text);
  for (const m of near(lines[0]!.y - 2.2 * size, lines[0]!.y - 0.3 * size)) if (!opens(lines[0]!.x0, words[0]![0]!) && !fitsAfter(m.x1, words[0]![0]!)) return why("初めが分からない");
  for (const m of near(lines[last]!.y + 0.3 * size, lines[last]!.y + 2.2 * size)) if (!opens(m.x0, firstWord(m)) && !fitsAfter(lines[last]!.x1, firstWord(m))) return why("終わりが分からない");
  // 段の終わり（下に、この段の字がない）なら、段落は次の段へ続くかもしれない：終わりの行が満ちていない（5字ほどの語が入る）こと
  const below = page.some((m) => !lines.includes(m) && m.y > lines[last]!.y + 0.3 * size && m.x0 < right && m.x1 > left);
  if (!below && lines[last]!.x1 + gmax + 3 * size > right) return why("終わりが分からない");
  // 段の幅の上限：入らないので送った行の終わりは、次の語を入れずに終わった（語の間は、いちばん広いものでも）。右に隣の段が
  // あれば、その左の端の手前まで（隣の段に重ならない）。なければ、ページの右の端まで
  const soft = breaks.map((b, i) => (b === "soft" ? lines[i]!.x1 + gmax + width(words[i + 1]![0]!) : Infinity));
  const neighbor = Math.min(col.pageWidth, ...page.filter((m) => m.x0 > right + 0.5 * size && m.y > lines[0]!.y - 0.5 * size && m.y < lines[last]!.y + 0.5 * size).map((m) => m.x0));
  const reach = neighbor - 0.1 * size;
  const upper = Math.min(justified ? right + 0.05 * size : Math.min(...soft), neighbor - 0.25 * size);
  if (!Number.isFinite(upper)) return why("幅が決まらない");
  // 段落の帯に、段落のほかの字がない（見えない字・ほかの向きの字も含めて）
  const mine = new Set(glyphs);
  const [bx0, , bx1] = box({ lines, size, first: lines[0]!.x0, left, upper, reach });
  // ほかの字：ベースラインが、段落の1行目から終わりの行までの間（上下に字の大きさの 0.6 倍まで）にあるもの。上下の行
  // （行送りが詰まっていると、字の高さが段落の帯にかかる）は、ほかの字ではない
  const intruder = all.find((g) => !mine.has(g) && !/^\s*$/u.test(g.unicode) && g.x < bx1 && g.x + Math.max(g.adv, 0) > bx0 && g.y > lines[0]!.y - 0.6 * size && g.y < lines[last]!.y + 0.6 * size);
  if (intruder) {
    if (process.env.AUDIT_PARA_DEBUG2) console.log("帯にほかの字", JSON.stringify(intruder.unicode), intruder.kind, intruder.size.toFixed(2), "段落", size.toFixed(2), "y", (intruder.y - lines[0]!.y).toFixed(2), "/", (lines[last]!.y - lines[0]!.y).toFixed(2), JSON.stringify(lines[0]!.text.slice(0, 50)));
    return why("帯にほかの字");
  }
  // 自然な語の間（両端揃えでは、満ちていない終わりの行の語の間。終わりの行が満ちているか1語なら、分からない）
  const gs = justified ? (lines[last]!.x1 < right - size ? gapsOf(words[last]!) : []) : [gmin, gmax];
  const natural: readonly [number, number] | null = gs.length > 0 ? [Math.min(...gs), Math.max(...gs)] : null;
  // 両端揃えの段落で、前から詰めたかを見られるか：元の終わりでない行が、自然な語の間で組んでも、次の語を入れられない
  const fill = (ws: readonly Word[], g: number) => ws.reduce((n, w) => n + width(w), 0) + (ws.length - 1) * g;
  const packed = col.unmarked ? false : !justified || (natural !== null && lines.slice(0, last).every((l, i) => breaks[i] !== "soft" || l.x0 + fill(words[i]!, natural[1]) + natural[1] + width(words[i + 1]![0]!) > right - 0.05 * size));
  return {
    lines,
    words,
    size,
    pitch,
    first: lines[0]!.x0,
    left,
    right,
    upper,
    reach,
    justified,
    breaks,
    styles,
    gaps: natural,
    packed,
    inner: innerGaps(words.flat()),
  };
}

// ---- 画面と同じ入口で直す -------------------------------------------------------------------------------------

/** 比べる文字列：互換の字を分け（合字など）、空白を除く */
export const squash = (t: string) => t.normalize("NFKC").replace(/\s+/gu, "");

interface Place {
  readonly line: number;
  readonly index: number;
}
/**
 * 実装者の行（読む順）をつないだ文字列（squash）の中で、before + after がちょうど1か所にあるとき、その境目（before の
 * 終わりの字の後ろ）の、行と要素の境目。見つからない・2か所以上・境目が要素の境目でなければ、理由
 */
function locate(editor: DocumentEditor, page: number, before: string, after: string): Place | string {
  const lines = editor.page(page).lines;
  let all = "";
  const at: { line: number; raw: number }[] = []; // all の字ごとに、行と、その字の終わりの元の文字列での位置
  lines.forEach((l, i) => {
    const t = lineText(l);
    for (let r = 0; r < t.length; ) {
      const c = String.fromCodePoint(t.codePointAt(r)!);
      r += c.length;
      for (const ch of squash(c)) (all += ch, at.push({ line: i, raw: r }));
    }
  });
  const want = before + after;
  const first = all.indexOf(want);
  if (first < 0) return `「${before}|${after}」が実装者の行にない`;
  if (all.indexOf(want, first + 1) >= 0) return `「${before}|${after}」が実装者の行に2か所以上ある`;
  const end = at[first + before.length - 1]!;
  try {
    return { line: end.line, index: stopAt(lines[end.line]!, end.raw) };
  } catch {
    return `「${before}|${after}」の境目が字の境目でない`;
  }
}

/**
 * 段落の語（つづき）：行の終わりのハイフンで分けた語は、1つにつなぐ。loose は、決まらない行の終わりの次の行の初めの語
 * （直したあと、その前で改行していてもよい）。chars・styles は字ごと（NFKC）の文字と書体
 */
export interface Token {
  readonly text: string;
  readonly chars: readonly string[];
  readonly styles: readonly string[];
  readonly loose: boolean;
}
const charsOf = (gs: readonly DeviceGlyph[]) => gs.flatMap((g) => [...g.unicode.normalize("NFKC")]);
const stylesOf = (gs: readonly DeviceGlyph[]) => gs.flatMap((g) => [...g.unicode.normalize("NFKC")].map(() => style(g)));
function tokensOf(p: Paragraph): { tokens: Token[]; of: number[] } {
  const tokens: Token[] = [];
  const of: number[] = [];
  p.words.forEach((ws, i) =>
    ws.forEach((w, j) => {
      if (i > 0 && j === 0 && p.breaks[i - 1] === "hyphen") {
        const t = tokens[tokens.length - 1]!;
        tokens[tokens.length - 1] = { ...t, text: t.text + w.text.normalize("NFKC"), chars: [...t.chars, ...charsOf(w.glyphs)], styles: [...t.styles, ...stylesOf(w.glyphs)] };
      } else tokens.push({ text: w.text.normalize("NFKC"), chars: charsOf(w.glyphs), styles: stylesOf(w.glyphs), loose: i > 0 && j === 0 && p.breaks[i - 1] === "?" });
      of.push(tokens.length - 1);
    }),
  );
  return { tokens, of };
}

/** 段落の編集の計画（監査役が MuPDF の字から決める） */
interface Plan {
  readonly paragraph: Paragraph;
  /** 行をまたいで消す：k 行目（入らないので送った行の終わり）の終わりの語の後ろから、次の行の初めの語の終わりまで */
  readonly k: number;
  /** 語を足す：1行目の a 番目の語の後ろに、typed を打つ */
  readonly a: number;
  readonly typed: readonly string[];
  /** 期待する語の並び。足した語は a の語の書体 */
  readonly expected: readonly Token[];
}

/** 語の前後の文脈（squash）：前は語を2つまで、後ろは語を2つまで。flat は段落の語を順に並べたもの */
const context = (flat: readonly Word[], i: number) => ({
  before: flat.slice(Math.max(0, i - 1), i + 1).map((w) => squash(w.text)).join(""),
  after: flat.slice(i + 1, i + 3).map((w) => squash(w.text)).join(""),
});

function plan(p: Paragraph, random: () => number): Plan | null {
  const n = p.lines.length;
  const flat = p.words.flat();
  // 行をまたいで消すのは、入らないので送った行の終わりか、決まらない行の終わり（段落の終わりでも、消せば段落はつながる：
  // 期待する組みは同じ）
  const ks = p.breaks.map((b, i) => i).filter((i) => i >= 1 && i <= n - 2 && (p.breaks[i] === "soft" || p.breaks[i] === "?"));
  if (ks.length === 0) return null;
  const k = ks[Math.floor(random() * ks.length)]!;
  const { tokens, of } = tokensOf(p);
  const gone = of[p.words.slice(0, k + 1).reduce((m, ws) => m + ws.length, 0)]!; // 消す語（k+1 行目の初めの語）
  // 足す所：1行目の、終わりでない語のうち、字の書体が1つのもの
  const as = p.words[0]!.slice(0, -1).map((_, i) => i).filter((i) => new Set(p.words[0]![i]!.glyphs.map(style)).size === 1);
  if (as.length === 0) return null;
  const a = as[Math.floor(random() * as.length)]!;
  const aStyle = style(p.words[0]![a]!.glyphs[0]!);
  // 打つ語：段落にある、文字だけの語で、a と同じ書体のもの（元のフォントに字形がある）
  const pool = flat.filter((w) => /^\p{L}{2,15}$/u.test(w.text) && w.glyphs.every((g) => style(g) === aStyle)).map((w) => w.text);
  if (pool.length === 0) return null;
  const typed = [pool[Math.floor(random() * pool.length)]!, pool[Math.floor(random() * pool.length)]!];
  const expected = [...tokens];
  expected.splice(gone, 1);
  expected.splice(of[a]! + 1, 0, ...typed.map((t) => ({ text: t.normalize("NFKC"), chars: [...t.normalize("NFKC")], styles: [...t.normalize("NFKC")].map(() => aStyle), loose: false })));
  return { paragraph: p, k, a, typed, expected };
}

/** 打ち方：まとめて入れる（batch）か、1字ずつ、前の編集の返すキャレットの位置に打つ（keys：画面で字を打つのと同じ） */
type Typing = "batch" | "keys";
const typedText = (q: Plan) => q.typed.map((w) => ` ${w}`).join("");
/** 編集の答えが「直した」でなければ理由 */
const notDone = (r: EditResult): string | null =>
  !r.changed || r.rejected.length > 0 || r.refused ? `直さない ${JSON.stringify({ changed: r.changed, rejected: r.rejected, refused: r.refused }).slice(0, 300)}` : null;

/** 語を足す所（1行目の a 番目の語の後ろ）。1. の行をまたいで消す編集では、1行目は変わらない（次の行の初めの語は残る） */
function typingPlace(editor: DocumentEditor, page: number, q: Plan): Place | string {
  const t = context(q.paragraph.words.flat(), q.a);
  return locate(editor, page, t.before, t.after);
}

/** 打つ。直せなければ理由、直せば打ち終えたキャレットの位置 */
function type(editor: DocumentEditor, page: number, at: Place, text: string, how: Typing): Place | string {
  if (how === "batch") {
    const r = editor.page(page).edit(at, at, text);
    return notDone(r) ?? r.position ?? "キャレットの位置がない";
  }
  // 文書に書けない空白（空白の字のない書体の、語の後ろの空白など）は、文書を変えずに覚えられる（changed が false で、
  // 断った字も理由もない）：キャレットは、同じ行の返った境目（index）
  let pos = at;
  for (const ch of text) {
    const r = editor.page(page).edit(pos, pos, ch);
    const held = !r.changed && r.rejected.length === 0 && !r.refused;
    const no = held ? null : notDone(r);
    if (no) return `1字ずつ打つと「${ch}」で${no}`;
    const next = r.position ?? (held ? { line: pos.line, index: r.index } : null);
    if (!next) return `1字ずつ打つと「${ch}」のあとキャレットの位置がない`;
    pos = next;
  }
  return pos;
}

/** 段落を画面と同じ入口で直す。直せなければ理由（断った） */
function perform(editor: DocumentEditor, page: number, q: Plan, how: Typing = "batch"): string | null {
  const flat = q.paragraph.words.flat();
  const c = q.paragraph.words.slice(0, q.k + 1).reduce((m, ws) => m + ws.length, 0) - 1; // k 行目の終わりの語
  // 1. 行をまたいで消す
  const s = context(flat, c);
  const e = context(flat, c + 1);
  const from = locate(editor, page, s.before, s.after);
  const to = locate(editor, page, e.before, e.after);
  if (typeof from === "string") return from;
  if (typeof to === "string") return to;
  const r1 = notDone(editor.page(page).edit(from, to, ""));
  if (r1) return r1;
  // 2. 語を足す
  const at = typingPlace(editor, page, q);
  if (typeof at === "string") return at;
  const r2 = type(editor, page, at, typedText(q), how);
  return typeof r2 === "string" ? r2 : null;
}


/** 直す前の文脈が、ページでちょうど1か所（段落の中に1つ、ほかの行にない）か */
function unique(p: Paragraph, others: readonly TracedLine[], flat: readonly Word[], i: number): boolean {
  const { before, after } = context(flat, i);
  const want = before + after;
  const own = squash(flat.map((w) => w.text).join(""));
  const n = (s: string) => s.split(want).length - 1;
  const ok = want.length > 0 && n(own) === 1 && others.every((l) => !l.text.includes(want) && n(squash(l.text)) === 0);
  if (!ok && process.env.AUDIT_PARA_DEBUG) console.log(`  文脈 ${JSON.stringify(want)} 段落に ${n(own)}、ほかの行 ${others.filter((l) => n(squash(l.text)) > 0).map((l) => l.text).join(" / ")}`);
  return ok;
}

/**
 * 1-3（行の数が変わったとき。requirements.md）：段落の外の字（before は元、after は直したもの）は、元のままか、段落より下の字
 * （below）が縦に同じ長さだけ動いたか。動いた長さは、増えた・減った行の数（lines）× 行送り（want）。字の同じは、描き方・
 * 書体・色・字形・文字・横の位置・大きさが同じ（MuPDF の trace）。動いた長さ（動いた字がなければ want）か、理由を返す。
 * 送った字が動かない字に重なるのは満たさない。ただし、元の文書でも、その所（同じベースライン）で、その動かない字に送る側の
 * 字が重なっていたなら、作者の文書にあった重なりで、送って新しくできたものではない（pdf-editor#26 の perf_text_cff：左の段
 * の等幅の行が中の段へはみ出し、中の段の行に重なる）：数えず、その動かない字を inherited に入れる（画素は、その字の所を
 * 比べない。字は、元のままかを MuPDF の字で確かめてある）。
 */
export function sentGlyphs(before: readonly DeviceGlyph[], after: readonly DeviceGlyph[], below: (g: DeviceGlyph) => boolean, want: number, lines: number, inherited?: DeviceGlyph[]): number | string {
  const key = (g: DeviceGlyph) => `${g.kind}|${g.font}|${g.color}|${g.glyph}|${g.unicode}|${g.x.toFixed(2)}|${g.size.toFixed(3)}`;
  const group = (gs: readonly DeviceGlyph[]) => {
    const m = new Map<string, DeviceGlyph[]>();
    for (const g of gs) m.get(key(g))?.push(g) ?? m.set(key(g), [g]);
    return m;
  };
  const o = group(before);
  const e = group(after);
  // 動いた長さ：段落より下の字と、同じ字で、縦に行の数 × 行送りの近く（字の大きさの 0.1 倍）にあるものとの差のうち、いちばん多いもの
  const dys: number[] = [];
  for (const [k, es] of e) for (const g of es) for (const f of o.get(k) ?? []) if (below(f) && Math.abs(g.y - f.y - want) < 0.1 * Math.abs(want / lines)) dys.push(g.y - f.y);
  let dy = want;
  if (dys.length > 0) {
    const bins = new Map<string, number>();
    for (const d of dys) bins.set(d.toFixed(3), (bins.get(d.toFixed(3)) ?? 0) + 1);
    const mode = Number([...bins].sort((x, y) => y[1] - x[1])[0]![0]);
    const near = dys.filter((d) => Math.abs(d - mode) <= 0.002);
    dy = near.reduce((n, d) => n + d, 0) / near.length;
  }
  if (Math.abs(dy - want) > 0.01 * Math.abs(lines)) return `字が ${dy.toFixed(4)} 動いた（行の数 × 行送りは ${want.toFixed(4)}）`;
  // 元の字と直したものの字を1つずつ組にする（同じ字の、元の所か、段落より下から dy 動いた所。組み方は増やせる道を辿って
  // 探す：同じ形が行送りおきに並ぶ段でも、動いた・動かないを取り違えない）
  const stays = (f: DeviceGlyph, g: DeviceGlyph) => Math.abs(g.y - f.y) < 0.01;
  const goes = (f: DeviceGlyph, g: DeviceGlyph) => below(f) && Math.abs(g.y - f.y - dy) < 0.01;
  const sent = new Set<DeviceGlyph>();
  const fixed = new Set<DeviceGlyph>();
  /** 元の字のうち、送られたもの */
  const sentFrom: DeviceGlyph[] = [];
  for (const [k, gs] of e) if (!o.has(k)) return `元にない字 ${JSON.stringify(gs[0]!.unicode)}（${gs[0]!.x.toFixed(2)},${gs[0]!.y.toFixed(2)}）がある`;
  for (const [k, fs] of o) {
    const gs = e.get(k) ?? [];
    const edges = gs.map((g) => fs.flatMap((f, j) => (stays(f, g) ? [j] : [])).concat(fs.flatMap((f, j) => (goes(f, g) ? [j] : []))));
    const owner = new Int32Array(fs.length).fill(-1);
    const augment = (i: number, seen: Uint8Array): boolean => {
      for (const j of edges[i]!) {
        if (seen[j]) continue;
        seen[j] = 1;
        if (owner[j] === -1 || augment(owner[j]!, seen)) return ((owner[j] = i), true);
      }
      return false;
    };
    for (let i = 0; i < gs.length; i++) if (!augment(i, new Uint8Array(fs.length))) return `字 ${JSON.stringify(gs[i]!.unicode)}（${gs[i]!.x.toFixed(2)},${gs[i]!.y.toFixed(2)}）が、元の字が元の所か ${dy.toFixed(4)} 動いた所にあるものでない`;
    const lost = fs.findIndex((_, j) => owner[j] === -1);
    if (lost >= 0) return `字 ${JSON.stringify(fs[lost]!.unicode)}（${fs[lost]!.x.toFixed(2)},${fs[lost]!.y.toFixed(2)}）が、元の所にも、${dy.toFixed(4)} 動いた所にもない`;
    fs.forEach((f, j) => {
      const g = gs[owner[j]!]!;
      if (stays(f, g)) fixed.add(g);
      else (sent.add(g), sentFrom.push(f));
    });
  }
  // 送った字が、動かない字に重ならない（同じベースラインの近くで、左右が重なる）。送る前は重なっていなかった（送る長さは
  // 行送りなので、送る前に同じベースラインの近くにあることはない）。ただし、元の文書でも、その動かない字に、同じベース
  // ラインで送る側の字が重なっていたなら、作者の文書にあった重なり（数えない）
  const visible = (g: DeviceGlyph) => !/^\s*$/u.test(g.unicode) && g.adv > 0;
  const meets = (g: DeviceGlyph, h: DeviceGlyph) => Math.abs(g.y - h.y) < 0.3 * Math.min(g.size, h.size) && Math.min(g.x + g.adv, h.x + h.adv) - Math.max(g.x, h.x) > 0.1 * Math.min(g.size, h.size);
  const stay = after.filter((g) => visible(g) && fixed.has(g)).sort((a, b) => a.y - b.y);
  for (const g of after) {
    if (!visible(g) || !sent.has(g)) continue;
    let i = stay.findIndex((h) => h.y > g.y - 0.3 * g.size);
    for (; i >= 0 && i < stay.length && stay[i]!.y < g.y + 0.3 * g.size; i++) {
      const h = stay[i]!;
      if (!meets(g, h)) continue;
      if (sentFrom.some((f) => visible(f) && meets(f, h))) {
        if (inherited && !inherited.includes(h)) inherited.push(h);
        continue;
      }
      return `送った字 ${JSON.stringify(g.unicode)}（${g.x.toFixed(2)},${g.y.toFixed(2)}）が、動かない字 ${JSON.stringify(h.unicode)}（${h.x.toFixed(2)},${h.y.toFixed(2)}）に重なる`;
    }
  }
  return dy;
}


// ---- 直したあとを読む -----------------------------------------------------------------------------------------

/** i 行目のベースライン：元の段落の行はその行の、その先は終わりの行から行送りごと */
const baseline = (p: Paragraph, i: number) => (i < p.lines.length ? p.lines[i]!.y : p.lines[p.lines.length - 1]!.y + (i - p.lines.length + 1) * p.pitch);

/** 直したあとの段落の行（元の1行目のベースラインから行送りごと）。期待する語（つづき）の数を読み終えるまで */
interface Read {
  readonly rows: { readonly y: number; readonly x0: number; readonly x1: number; readonly words: Word[] }[];
  readonly words: Word[];
}
/** 読んだ行の語を、行の終わりのハイフンでつなぐ。first[i] は i 行目の初めの語のつづきの番号（前の行から続くなら -1） */
function joined(rows: Read["rows"]): { texts: string[]; glyphs: DeviceGlyph[][]; first: number[] } {
  const texts: string[] = [];
  const glyphs: DeviceGlyph[][] = [];
  const first: number[] = [];
  rows.forEach((r, i) => {
    first.push(texts.length);
    r.words.forEach((w, j) => {
      if (i > 0 && j === 0 && HYPHEN.test(texts[texts.length - 1] ?? "")) {
        texts[texts.length - 1] += w.text.normalize("NFKC");
        glyphs[glyphs.length - 1]!.push(...w.glyphs);
        first[i] = -1;
      } else (texts.push(w.text.normalize("NFKC")), glyphs.push([...w.glyphs]));
    });
  });
  return { texts, glyphs, first };
}
function readBack(p: Paragraph, lines: readonly TracedLine[], want: number): Read {
  const [bx0, , bx1] = box(p);
  const rows: Read["rows"] = [];
  const words: Word[] = [];
  for (let i = 0; i < p.lines.length + 4; i++) {
    const j = joined(rows);
    if (j.texts.length >= want && !HYPHEN.test(j.texts[j.texts.length - 1] ?? "")) break;
    const y = baseline(p, i);
    const on = lines.filter((l) => Math.abs(l.y - y) < 0.05 * p.size && sameSize(l.size, p.size) && l.x0 < bx1 && l.x1 > bx0).sort((a, b) => a.x0 - b.x0);
    if (on.length === 0) break;
    // 行の語は、右の隣の段の手前まで（段の幅を超えてはみ出した語も。はみ出しは 2-6 段の幅で見る）
    const ws = on.flatMap(wordsOf).filter((w) => w.x0 < p.reach);
    rows.push({ y: on[0]!.y, x0: ws[0]?.x0 ?? on[0]!.x0, x1: ws[ws.length - 1]?.x1 ?? on[0]!.x1, words: ws });
    words.push(...ws);
  }
  return { rows, words };
}

/** 段落に、ハイフンで分けた語があるか（あれば、語を比べるときにハイフンを除く：組み直すと、分けたり分けなかったりする） */
const hyphenated = (p: Paragraph) => p.breaks.includes("hyphen");
const dehyphen = (t: string) => t.replace(/[-\u00ad\u2010]/gu, "");

/** 2-1・2-2・2-5・2-6 を MuPDF の字で確かめる。満たさなければ [理由, 手がかり] */
function judgeLayout(q: Plan, got: Read): [string, string] | null {
  const p = q.paragraph;
  const tol = 0.02 * p.size + 0.01;
  // 2-6：行の位置（ベースライン・左の端）と段の幅
  const last = got.rows.length - 1;
  for (const [i, r] of got.rows.entries()) {
    const y = baseline(p, i);
    if (Math.abs(r.y - y) > tol) return ["2-6 行の位置", `${i + 1} 行目のベースライン ${r.y.toFixed(2)} が、行送りの上（${y.toFixed(2)}）にない`];
    const x0 = i === 0 ? p.first : p.left;
    if (Math.abs(r.x0 - x0) > tol) return ["2-6 行の位置", `${i + 1} 行目の左の端 ${r.x0.toFixed(2)} が、元の ${x0.toFixed(2)} でない`];
    if (r.x1 > p.upper + tol) return ["2-6 段の幅", `${i + 1} 行目の右の端 ${r.x1.toFixed(2)} が、段の幅（${p.upper.toFixed(2)} まで）を超える`];
  }
  // 2-1：語（つづき）の並び。行の終わりのハイフンの後ろで分けた語（peer-to-peer を peer- と to-peer に）は、つないで比べる。
  // 元の段落にハイフンで分けた語があれば、ハイフンを除いて比べる
  const { texts, glyphs, first } = joined(got.rows);
  const norm = (t: string) => (hyphenated(p) ? dehyphen(t) : t);
  const want = q.expected.map((w) => norm(w.text));
  if (texts.map(norm).join(" ") !== want.join(" ")) {
    const i = Math.max(0, texts.findIndex((t, j) => norm(t) !== want[j]));
    const rows = got.rows.map((r) => r.words.map((w) => w.text).join(" ")).join(" / ");
    return ["2-1 MuPDF", `語の並びが違う（${i + 1} 語目：「${want.slice(Math.max(0, i - 2), i + 3).join(" ")}」のはずが「${texts.slice(Math.max(0, i - 2), i + 3).map(norm).join(" ")}」。読んだ行：${rows}）`];
  }
  // 2-2：語ごとの字の書体（動かした語は元のまま、打った語は打った所の語の書体）。ハイフンを除いて比べるときは、ハイフンの字も除く
  for (const [j, gs] of glyphs.entries()) {
    const keep = (c: string) => !hyphenated(p) || dehyphen(c) !== "";
    const got1 = charsOf(gs).map((c, i) => [c, stylesOf(gs)[i]!] as const).filter(([c]) => keep(c)).map(([, st]) => st);
    const want1 = q.expected[j]!.chars.map((c, i) => [c, q.expected[j]!.styles[i]!] as const).filter(([c]) => keep(c)).map(([, st]) => st);
    if (got1.join("\n") !== want1.join("\n")) return ["2-2 字の形", `「${texts[j]}」の字の書体・大きさ・色・描き方が違う（${[...new Set(got1)].join(" / ")}。期待 ${[...new Set(want1)].join(" / ")}）`];
  }
  // 2-5：語の中の字の間は、元の段落の語の中の字の間のどれか。両端揃えでない行の語の間は、元の語の間の範囲
  for (const g of innerGaps(got.words)) if (!p.inner.some((h) => Math.abs(h - g) <= tol)) return ["2-5 字の送り", `語の中の字の間 ${g.toFixed(3)} が、元の段落にない`];
  const gaps = p.gaps;
  for (const [i, r] of got.rows.entries()) {
    if (!gaps || (p.justified && i < last)) continue;
    for (const g of gapsOf(r.words)) if (g < gaps[0] - tol || g > gaps[1] + tol) return ["2-5 語の間", `${i + 1} 行目の語の間 ${g.toFixed(3)} が、元の語の間（${gaps[0].toFixed(3)}〜${gaps[1].toFixed(3)}）の外`];
  }
  // 2-6：前から詰める・両端揃え
  for (const [i, r] of got.rows.entries()) {
    if (i === last) continue;
    // 次の行の初めの語が、元の決まらない行の終わりの次の語なら、そこでの改行はどちらでもよい（段落の終わりと見てもよい）
    const t = first[i + 1]!;
    if (t >= 0 && q.expected[t]!.loose) continue;
    // 前から詰める：次の行の初めの語が、語の間をいちばん広くとっても段の幅（の下限）に入るなら、改行してはいけない
    // （両端揃えの行は、語の間を自然な語の間に戻した長さで見る。語を分けて送った行は見ない）
    const next = got.rows[i + 1]!.words[0]!;
    const w = next.x1 - next.x0;
    const fits = !p.packed || gaps === null || t < 0 ? false : p.justified ? r.x0 + natural(r.words, gaps[1]) + gaps[1] + w <= p.right - 0.05 * p.size : r.x1 + gaps[1] + w <= p.right - 0.05 * p.size;
    if (fits) return ["2-6 詰める", `${i + 1} 行目（右の端 ${r.x1.toFixed(2)}）の後ろに、次の行の初めの語「${next.text}」が入る（段の右の端 ${p.right.toFixed(2)}）のに、改行している`];
    if (p.justified && Math.abs(r.x1 - p.right) > 0.05 * p.size) return ["2-6 両端揃え", `${i + 1} 行目の右の端 ${r.x1.toFixed(2)} が、段の右の端 ${p.right.toFixed(2)} でない`];
  }
  return null;
}

// ---- 1つのファイル ---------------------------------------------------------------------------------------------

/** pdf.js・pdftotext が、段落の行に読む字（squash）。MuPDF と同じでなければ、その段落は使わない */
const otherReads = (p: Paragraph, rows: readonly number[], items: readonly PdfjsItem[], words: readonly PopplerWord[]) => {
  const [bx0, , bx1] = box(p);
  const range = (y: number) => ({ y, size: p.size, x0: bx0 + p.size, x1: bx1 - p.size });
  return {
    pdfjs: squash(rows.map((y) => pdfjsIn(items, range(y))).join("")),
    poppler: squash(rows.map((y) => popplerIn(words, { ...range(y), x1: bx1 - 2 * p.size })).join("")),
  };
};

/** 監査役が選んだ段落と、直す計画（MuPDF・pdf.js・pdftotext の元の字とともに） */
export interface Chosen {
  readonly page: number;
  readonly q: Plan;
  readonly traced: DeviceGlyph[];
  readonly items: PdfjsItem[];
  readonly words: PopplerWord[];
}

/** 段落を、MuPDF の字から選ぶ（pdf.js・pdftotext も同じ字を読むもの）。実装者の答えによらない。なければ null */
export async function chooseParagraph(file: string, path: string, password: string | undefined, random: () => number): Promise<Chosen | null> {
  let chosen: Chosen | null = null;
  const first = await pdfjsPageInfo(path, [1, 2, 3], password).catch(() => new Map<number, { width: number; items: PdfjsItem[] }>());
  for (let page = 0; page < 3 && !chosen; page++) {
    const info = first.get(page + 1);
    const items = info?.items;
    if (!items || !/\p{L}{2,}(\s+\p{L}{2,}){5}/u.test(items.map((i) => i.str).join(" "))) continue;
    let traced: DeviceGlyph[];
    let words: PopplerWord[];
    try {
      [traced, words] = await Promise.all([traceGlyphs(path, page + 1, password), popplerWords(path, page + 1, password)]);
    } catch {
      continue;
    }
    const lines = tracedLines(traced);
    const order = paragraphsOf(traced, info!.width)
      .map((p) => [random(), p] as const)
      .sort((a, b) => a[0] - b[0])
      .map(([, p]) => p);
    for (const p of order) {
      const mu = squash(p.lines.map((l) => l.text).join(""));
      const o = otherReads(p, p.lines.map((l) => l.y), items, words);
      const dbg = (m: string) => process.env.AUDIT_PARA_DEBUG && console.log(`${file} ${page + 1} y=${p.lines[0]!.y.toFixed(1)}: ${m}`);
      if (o.pdfjs !== mu || o.poppler !== mu) {
        dbg(`読み手が違う\n  mu ${mu}\n  pj ${o.pdfjs}\n  pt ${o.poppler}`);
        continue;
      }
      const q = plan(p, random);
      if (!q) {
        dbg("計画できない");
        continue;
      }
      const flat = p.words.flat();
      const others = lines.filter((l) => !p.lines.some((m) => m.y === l.y && m.x0 === l.x0));
      const c = p.words.slice(0, q.k + 1).reduce((m, ws) => m + ws.length, 0) - 1;
      if (![c, c + 1, q.a].every((i) => unique(p, others, flat, i))) {
        dbg("文脈が1つでない");
        continue;
      }
      chosen = { page, q, traced, items, words };
      break;
    }
  }
  return chosen;
}

/** 1つのファイルを監査する（手順は、このファイルの初めの説明） */
export async function auditParagraph(file: string, seed: number): Promise<Outcome> {
  const path = join(PDFS, file);
  const password = passwordOf(file);
  const data = new Uint8Array(readFileSync(path));
  const out = (status: Status, reason: string, detail = ""): Outcome => ({ file, status, reason, detail });
  const random = rng(seed);

  // 1. 段落を選ぶ
  const chosen = await chooseParagraph(file, path, password, random);
  if (!chosen) return broad(file, path, password, data, random);
  const { page, q } = chosen;
  const p = q.paragraph;

  // 2. 実装者の入口で開き、画面と同じ入口で直す
  let opened: Awaited<ReturnType<typeof openForEdit>>;
  try {
    opened = await openForEdit(data, password);
  } catch (e) {
    return out("断った", "開けない", String((e as Error).message).slice(0, 200));
  }
  const { doc, editor } = opened;
  const what = `${page + 1} ページ y=${p.lines[0]!.y.toFixed(1)} ${p.lines.length} 行${p.justified ? "（両端揃え）" : ""}：${q.k + 1} 行目の終わりから次の行の初めの語まで消し、1 行目の「${p.words[0]![q.a]!.text}」の後ろに「${q.typed.join(" ")}」`;
  try {
    const refused = perform(editor, page, q);
    if (refused) return out("断った", refused.startsWith("直さない") ? "直さない" : "行がない", `${refused}［${what}］`);
  } catch (e) {
    const name = (e as Error).name;
    return name === "EditError" || name === "PdfError" ? out("断った", `例外 ${name}`, `${String((e as Error).message).slice(0, 200)}［${what}］`) : out("不一致", "例外", `${String((e as Error).stack).slice(0, 400)}［${what}］`);
  }
  const saved = doc.save({ randomBytes: fixedRandom(41) });
  while (editor.canUndo) editor.undo();
  const undone = doc.save({ randomBytes: fixedRandom(41) });

  return judgeEdited({ file, path, password, data, chosen, what, retype: true }, saved, undone);
}

/** 直したもの（judgeEdited に渡す） */
export interface Edited {
  readonly file: string;
  readonly path: string;
  readonly password: string | undefined;
  /** 元のバイト列 */
  readonly data: Uint8Array;
  readonly chosen: Chosen;
  /** 何をどう直したか（記録に書く） */
  readonly what: string;
  /** 2-6 打ち方・消して戻るを、実装者の入口で直し直して確かめるか（道具の確かめで、監査役が書いた「作者の文書」を判定するときは false） */
  readonly retype: boolean;
}

/**
 * 直したもの（saved）と、取り消せるだけ取り消したもの（undone）を判定する。ページの上で判定し（judgePage）、満たさず、
 * 直した段落の段から次の段へ文章が続くなら（strip.ts）、段を縦の1本につないだ上でも判定する（judgeStrip。2026-12-19 の
 * 決定：段をまたいで続く段落が段からあふれたら、次の段の頭へ流す）。1本の上で満たせば満たす。満たさなければ、流した
 * （ほかの段・足したページの字が変わった）なら1本の上の理由、流していなければページの上の理由
 */
export async function judgeEdited(e: Edited, saved: Uint8Array, undone: Uint8Array): Promise<Outcome> {
  return withTmp(async (dir) => {
    const after = join(dir, "after.pdf");
    const back = join(dir, "undone.pdf");
    writeFileSync(after, saved);
    writeFileSync(back, undone);
    const keep = process.env.AUDIT_CORPUS_KEEP;
    if (keep) (writeFileSync(join(keep, `${e.file}.para.pdf`), saved), writeFileSync(join(keep, `${e.file}.para-undone.pdf`), undone));
    const byPage = await judgePage(e, dir, after, back);
    if (byPage.status === "断った") return byPage;
    const strip = stripOf(e.chosen);
    if (typeof strip === "string") return byPage;
    if (byPage.status !== "不一致") {
      // 段落が次の段へ続くと決まる段で、段からあふれた行を次の段へ流さず、段の下の端より下へ伸ばしたら、満たさない
      // （2026-12-19 の決定。ページの上の判定は、重ならずページの中なら送りを認めるので、ここで見る）
      if (!strip.sure) return byPage;
      const p = e.chosen.q.paragraph;
      const r = strip.regions[0]!;
      const now = await traceGlyphs(after, e.chosen.page + 1, e.password).catch(() => []);
      const was = new Set(e.chosen.traced.map((g) => `${g.font}|${g.glyph}|${g.unicode}|${g.x.toFixed(2)}|${g.y.toFixed(2)}`));
      const below = now.find((g) => visible(g) && Math.abs(g.size - p.size) < 0.01 * p.size && g.x >= r.x0 && g.x < r.x1 && g.y > strip.bottom + 0.03 * p.size && !was.has(`${g.font}|${g.glyph}|${g.unicode}|${g.x.toFixed(2)}|${g.y.toFixed(2)}`));
      if (!below) return byPage;
      return { file: e.file, status: "不一致", reason: "1-3 段の下の端", detail: `段落が次の段へ続く段で、あふれた行を次の段の頭へ流さず、段の下の端（ベースライン ${strip.bottom.toFixed(2)}）より下に置いた（「${below.unicode}」${below.x.toFixed(2)},${below.y.toFixed(2)}）［${e.what}］` };
    }
    const byStrip = await judgeStrip(e, strip, dir, after, back);
    if (!byStrip) return byPage;
    return byStrip.outcome.status === "満たす" || byStrip.flowed ? byStrip.outcome : byPage;
  });
}

/** ページの上の判定（手順は、このファイルの初めの説明） */
async function judgePage(e: Edited, dir: string, after: string, back: string): Promise<Outcome> {
  const { file, path, password, chosen, what } = e;
  const { page, q } = chosen;
  const p = q.paragraph;
  const out = (status: Status, reason: string, detail = ""): Outcome => ({ file, status, reason, detail });
  const bad = (reason: string, detail: string) => out("不一致", reason, `${detail}［${what}］`);

  const [q0, q1] = await Promise.all([qpdfCheck(path, password), qpdfCheck(after, password)]);
  if (badness(q1) > badness(q0)) return bad("qpdf", `qpdf --check：元 ${q0}、直したもの ${q1}`);

  // 2-1・2-2・2-5・2-6：MuPDF の字
  let traced1: DeviceGlyph[];
  try {
    traced1 = await traceGlyphs(after, page + 1, password);
  } catch (e) {
    return bad("2-1 MuPDF", `直したものを読めない（${String((e as Error).message).slice(0, 200)}）`);
  }
  // ページをまたぐ流れ（flow.ts）：ページが増えたら、縦に続く1枚（直したページの下に、足したページを、ページごとのずれだけ
  // 下げて続けたもの）の上で、これまでと同じ判定をする。ずれは、足したページの字を、元の字か段落の行に組にして求める
  const base = await pageCount(path, password);
  const traceAt = (f: string, i: number) => tracePage(f, i, password);
  let sheets: TracedPage[] = [];
  if (Number.isFinite(base)) {
    const flow = await addedPages(path, after, page, base, await pageCount(after, password), traceAt).catch((e: Error): [string, string] => ["1-3 足したページ", `読めない（${String(e.message).slice(0, 200)}）`]);
    if (isProblem(flow)) return bad(...flow);
    sheets = flow;
  }
  const onPage = traced1;
  // 1枚の上では、直したページのうちページの下の端より下にある字（元から外にある字：見えない）は数えない（足したページの
  // 所に重なるため。直してページの外へ出た字は、下の offPage で数える）
  const inside = (g: DeviceGlyph) => sheets.length === 0 || g.y <= sheets[0]!.height;
  const before = chosen!.traced.filter(inside);
  traced1 = traced1.filter(inside);
  const offsets: number[] = [];
  for (const [i, t] of sheets.entries()) {
    const sofar = readBack(p, tracedLines(traced1), q.expected.length);
    const complete = joined(sofar.rows).texts.length >= q.expected.length && !HYPHEN.test(joined(sofar.rows).texts.at(-1) ?? "");
    const sent0 = (sofar.rows.length - p.lines.length) * p.pitch;
    // 段落が続くなら、足したページのいちばん上の段落の書体の行が、段落の次の行。終わっていれば、元の字（送った長さだけ動いた
    // もの）と組にする
    const head = complete ? null : { style: style(p.lines[0]!.glyphs[0]!), next: baseline(p, sofar.rows.length) };
    const off = sheetOffset(t.glyphs, complete ? before : [], sent0, head, style);
    if (off === null) return t.glyphs.some(visible) ? bad("1-3 足したページ", `足した ${page + 2 + i} ページの字が、元の字にも段落の続きにも組にならない`) : out("対象外", "足したページ（字なし）", `足した ${page + 2 + i} ページに字がない［${what}］`);
    offsets.push(off);
    traced1 = [...traced1, ...t.glyphs.map((g) => ({ ...g, y: g.y + off }))];
  }
  const got = readBack(p, tracedLines(traced1), q.expected.length);
  if (process.env.AUDIT_PARA_DEBUG) {
    const show = (y: number, x0: number, x1: number, ws: readonly Word[]) => `  ${y.toFixed(2)} ${x0.toFixed(2)}-${x1.toFixed(2)} ${ws.map((w) => w.text).join(" ")}  [${gapsOf(ws).map((g) => g.toFixed(2)).join(",")}]`;
    console.log(`${file} 元（右 ${p.right.toFixed(2)} 上限 ${p.upper.toFixed(2)} 語の間 ${p.gaps?.map((g) => g.toFixed(2))}）\n${p.lines.map((l, i) => show(l.y, l.x0, l.x1, p.words[i]!)).join("\n")}\n後\n${got.rows.map((r) => show(r.y, r.x0, r.x1, r.words)).join("\n")}`);
  }
  const layout = judgeLayout(q, got);
  if (layout) return bad(...layout);
  // 2-1：pdf.js・pdftotext
  let items1: PdfjsItem[];
  let words1: PopplerWord[];
  try {
    items1 = await pdfjsItems(after, page + 1, password);
    for (const [i, off] of offsets.entries()) items1 = [...items1, ...(await pdfjsItems(after, page + 2 + i, password)).map((it) => ({ ...it, y: it.y + off }))];
  } catch (e) {
    return bad("2-1 pdf.js", `直したものを読めない（${String((e as Error).message).slice(0, 200)}）`);
  }
  try {
    words1 = await popplerWords(after, page + 1, password);
    for (const [i, off] of offsets.entries()) words1 = [...words1, ...(await popplerWords(after, page + 2 + i, password)).map((w) => ({ ...w, y0: w.y0 + off, y1: w.y1 + off }))];
  } catch (e) {
    return bad("2-1 pdftotext", `直したものを読めない（${String((e as Error).message).slice(0, 200)}）`);
  }
  const norm = (t: string) => (hyphenated(p) ? dehyphen(t) : t);
  const want = norm(squash(q.expected.map((w) => w.text).join("")));
  const o = otherReads(p, got.rows.map((r) => r.y), items1, words1);
  if (norm(o.pdfjs) !== want) return bad("2-1 pdf.js", `「${want}」のはずが「${norm(o.pdfjs)}」`);
  if (norm(o.poppler) !== want) return bad("2-1 pdftotext", `「${want}」のはずが「${norm(o.poppler)}」`);

  // 1-3：行の数が変わらなければ、段落の帯の外の字と画素は変わらない。変われば（後ろを送る・上げる）、段落の外の物は、
  // 元のままか、段落より下の物が、増えた・減った行の数 × 行送りだけ、形を保って縦に動く（requirements.md 1-3）
  const rows = got.rows.length;
  const moved = rows !== p.lines.length;
  // 段落の字：ベースラインが段落の行の間（上下に字の大きさの 0.6 倍まで）で、左右が帯の中
  const [bx0, by0, bx1] = box(p, Math.max(rows, p.lines.length));
  const top = p.lines[0]!.y - 0.6 * p.size;
  const oldBottom = baseline(p, p.lines.length - 1) + 0.6 * p.size;
  const newBottom = baseline(p, rows - 1) + 0.6 * p.size;
  const across = (g: DeviceGlyph) => g.x < bx1 && g.x + Math.max(g.adv, 0) > bx0;
  const sent = (rows - p.lines.length) * p.pitch;
  const inherited: DeviceGlyph[] = [];
  const glyphs = sentGlyphs(
    before.filter((g) => !(across(g) && g.y > top && g.y < oldBottom)),
    traced1.filter((g) => !(across(g) && g.y > top && g.y < newBottom)),
    (g) => g.y >= oldBottom,
    sent,
    rows - p.lines.length,
    inherited,
  );
  if (typeof glyphs === "string") return bad("1-3 字", `段落の外で${glyphs}`);
  // ページをまたぐ流れ：1枚の上で、ページの境は行の間にあり、直したページに残った物（動いた字・段落の字）より前のものが、
  // 足したページに行くことはない。直したページの画素は、境（cut）より下へ動く物が消えてよい（足したページで見る）
  let cut = Infinity;
  if (offsets.length > 0) {
    const key = (g: DeviceGlyph) => `${style(g)}|${g.glyph}|${g.unicode}|${g.x.toFixed(2)}`;
    const still = new Map<string, number[]>();
    for (const f of before) if (visible(f)) still.get(key(f))?.push(f.y) ?? still.set(key(f), [f.y]);
    const kept = onPage.filter((g) => visible(g) && inside(g) && g.y > top && !(still.get(key(g)) ?? []).some((y) => Math.abs(y - g.y) < 0.01));
    const sheetGlyphs = traced1.slice(onPage.filter(inside).length).filter(visible);
    const lastKept = kept.reduce((m, g) => Math.max(m, g.y + 0.25 * g.size), -Infinity);
    const firstSent = sheetGlyphs.reduce((m, g) => Math.min(m, g.y - 0.75 * g.size), Infinity);
    if (lastKept > firstSent + 0.01) return bad("1-3 ページの境", `直したページに残った字（1枚の上の ${lastKept.toFixed(2)} まで）より前の字（${firstSent.toFixed(2)} から）が、足したページへ行った`);
    cut = Number.isFinite(lastKept) ? (lastKept + firstSent) / 2 : firstSent;
  }

  // 画素：行の数が変われば、送った長さ（字の動いた長さ）がちょうど整数の画素になる解像度で描く（形を保って動いたかを、
  // 1画素も違わないかで見るため）
  const embedded = await embeddedFonts(path, page + 1, password).catch(() => new Set<string>());
  // 埋め込まれていない書体の字は、描画系が機械の書体で描く（幅・高さが MuPDF と違う）：帯をページの幅いっぱい・上下に広く
  const wide = p.lines.some((l) => l.glyphs.some((g) => !embedded.has(g.font)));
  const first = moved ? Math.round((glyphs * CORPUS_DPI) / 72) || Math.sign(glyphs) : 0;
  const at = (shift: number) => {
    const dpi = moved ? (72 * shift) / glyphs : CORPUS_DPI;
    const s = dpi / 72;
    const band = (r: number): PixelBox => [
      wide ? -1e6 : Math.floor(bx0 * s) - 2,
      Math.floor((by0 - (wide ? 0.4 : 0.2) * p.size) * s) - 2,
      wide ? 1e6 : Math.ceil(bx1 * s) + 2,
      Math.ceil((box(p, r)[3] + (wide ? 0.45 : 0.2) * p.size) * s) + 2,
    ];
    const aBand = band(p.lines.length);
    // 元の文書にあった重なり（送る側の字が重なっていた、動かない字）の所と、そこから送られた先は比べない（字は MuPDF の
    // 字で確かめてある）
    const skip = inherited.map((h): PixelBox => [Math.floor((h.x - 0.1 * h.size) * s) - 2, Math.floor((h.y - 1.1 * h.size) * s) - 2, Math.ceil((h.x + h.adv + 0.1 * h.size) * s) + 2, Math.ceil((h.y + 0.35 * h.size) * s) + 2]);
    return { shift, dpi, aBand, skip, bBand: (moved ? [aBand[0], aBand[1], aBand[2], aBand[3] + shift] : band(rows)) as PixelBox };
  };
  const one = at(first);
  const renders = await Promise.all(
    RENDERERS.map(async (r): Promise<[Renderer, Raster | null, Raster | null, Raster | null]> => {
      const a = await r.renderPage(path, page + 1, one.dpi, password).catch(() => null);
      if (!a) return [r, null, null, null];
      const [b, c] = await Promise.all([r.renderPage(after, page + 1, one.dpi, password).catch(() => null), r.renderPage(back, page + 1, one.dpi, password).catch(() => null)]);
      return [r, a, b, c];
    }),
  );
  // 送った字が、ページの外へ出ない（ページの高さは、描画の高さから。送ると外へ出る場面は、断って理由を出すのが要件）
  const page0 = renders.find(([, a]) => a !== null)?.[1];
  if (moved && page0) {
    const n = offPage(chosen!.traced, onPage, (page0.height * 72) / one.dpi);
    if (n > 0) return bad("1-3 ページの外", `送ると ${n} 字がページの外へ出た（ページをまたぐ流れができるまでは、断って理由を出す）`);
  }
  // 送った部分の地が一様でない（背景の画像・色の濃淡の上の字）と、送った物の画素を地から分けられない：画素は段落より上だけ見る
  const ground = moved && renders.some(([, a]) => a !== null && groundShare(a, one.aBand[3]) < 0.5);
  /** 描画系ごとに、直したページから消えた物（元のページの表示の座標の矩形） */
  const gone = new Map<string, PixelBox[]>();
  for (const [r, a, b, c] of renders) {
    if (!a) continue;
    if (!b) return bad(`1-3 ${r.name}`, "直したものを描けない");
    if (ground) {
      const d = difference(a, b, [[-1e6, one.aBand[1], 1e6, 1e6]]);
      if (d.pixels > 0) return bad(`1-3 ${r.name}`, `段落より上で ${d.pixels} 画素が違う（${d.box?.join(",")}）`);
    } else if (moved) {
      // 描画系は字の位置を画素や画素の何分の1かに丸める（PDFium は字の縦の位置を画素に、pdf.js は縁の明るさを細かい段に）
      // ので、送った長さがちょうど整数の画素でも、丸めの境に近い行は、送った先で1画素ずれたり縁の明るさが変わったりする
      // （動いていない所では起きない）。送る画素の数を1ずつ増やした解像度で4つまで描き、どれかで1画素も違わなければよい
      // ページを足したなら、送った先の上の端が境（cut）より下の物は、このページから消えてよい（足したページに来たかを下で見る）
      const g0: PixelBox[] = [];
      let d = sentDifference(a, b, one.aBand, one.bBand, one.aBand[3], one.shift, one.skip, (cut * one.dpi) / 72, g0);
      let left = { boxes: g0, s: one.dpi / 72 };
      for (let k = 1; k < 4 && d.pixels > 0; k++) {
        const t = at(first + k * Math.sign(first));
        const [a2, b2] = await Promise.all([r.renderPage(path, page + 1, t.dpi, password), r.renderPage(after, page + 1, t.dpi, password)]);
        const g2: PixelBox[] = [];
        const d2 = sentDifference(a2, b2, t.aBand, t.bBand, t.aBand[3], t.shift, t.skip, (cut * t.dpi) / 72, g2);
        if (d2.pixels === 0) (d = d2, (left = { boxes: g2, s: t.dpi / 72 }));
      }
      gone.set(r.name, left.boxes.map(([x0, y0, x1, y1]): PixelBox => [x0 / left.s, y0 / left.s, x1 / left.s, y1 / left.s]));
      if (d.pixels > 0) return bad(`1-3 ${r.name}`, `段落の帯の外で ${d.pixels} 画素が、後ろを ${one.shift} 画素送った形と違う（${one.dpi.toFixed(3)} dpi。${d.box?.join(",")}。送る画素の数を3つ増やしても同じく違う）`);
    } else {
      const d = difference(a, b, [one.bBand]);
      if (d.pixels > 0) return bad(`1-3 ${r.name}`, `段落の帯の外で ${d.pixels} 画素が違う（${d.box?.join(",")}）`);
    }
    if (!c) return bad(`1-2 ${r.name}`, "取り消したものを描けない");
    const u = difference(a, c);
    if (u.pixels > 0) return bad(`1-2 ${r.name}`, `取り消したもので ${u.pixels} 画素が違う（${u.box?.join(",")}）`);
  }
  if (Number.isFinite(base) && (await pageCount(back, password)) !== base) return bad("1-2 ページ", `取り消したもののページの数が ${await pageCount(back, password)}（元は ${base}）`);
  // 足したページ：ほかのページは並びがずれるだけ。足したページの画素は、直したページから消えた物が、元の所から1枚の上で
  // 送った長さだけ動いた所（足したページの上では、元の所から glyphs − ずれ）に、形を保って来たもの・地・ページの地と枠だけ。
  // 直したページから消えた物は、どれも、どれかの足したページに来ている
  if (offsets.length > 0) {
    const others = await otherPagesDrawn(path, after, page, base, offsets.length, RENDERERS, CORPUS_DPI, password, (a, b) => difference(a, b));
    if (others) return bad(...others);
  }
  if (offsets.length > 0 && !ground) {
    const shifts = sheets.map((t, i) => sheetShift(t.glyphs, before, glyphs - offsets[i]!));
    const pts = (q: readonly number[], s: number, dy = 0): PixelBox => [wide ? -1e6 : Math.floor(q[0]! * s) - 2, Math.floor((q[1]! + dy) * s) - 2, wide ? 1e6 : Math.ceil(q[2]! * s) + 2, Math.ceil((q[3]! + dy) * s) + 2];
    const paraBand = (r: number) => [bx0, by0 - (wide ? 0.4 : 0.2) * p.size, bx1, box(p, r)[3] + (wide ? 0.45 : 0.2) * p.size];
    const neighbor = page + 1 < base ? page + 1 : page - 1 >= 0 ? page - 1 : -1;
    // 比べる元：元のページと、注釈を外した元のページ（flow.ts の withoutAnnots）。どちらかで満たせばよい
    const bare = join(dir, "bare.pdf");
    const refs = [path, ...((await withoutAnnots(path, page + 1, bare, password).catch(() => false)) ? [bare] : [])];
    for (const [r, a0] of renders) {
      if (!a0) continue;
      const arrived: PixelBox[] = [];
      for (const [i, off] of offsets.entries()) {
        const dS = shifts[i]!;
        const m0 = Math.round((dS * CORPUS_DPI) / 72) || Math.sign(dS) || 1;
        let best: { pixels: number; box: readonly number[] | null; dpi: number } | null = null;
        for (let t = 0; t < refs.length * 4 && (best === null || best.pixels > 0); t++) {
          const k = t % 4;
          const m = m0 + k * Math.sign(m0);
          const dpi = (72 * m) / dS;
          const s = dpi / 72;
          const [a, b, f] = await Promise.all([
            r.renderPage(refs[Math.floor(t / 4)]!, page + 1, dpi, password),
            r.renderPage(after, page + 2 + i, dpi, password).catch(() => null),
            neighbor >= 0 ? r.renderPage(path, neighbor + 1, dpi, password).catch(() => null) : Promise.resolve(null),
          ]);
          if (!b) return bad(`1-3 ${r.name}`, `足した ${page + 2 + i} ページを描けない`);
          const d = sheetDifference(a, b, m, Math.floor((cut - glyphs) * s) - 1, pts(paraBand(p.lines.length), s), pts(paraBand(rows), s, -off), f);
          if (best === null || d.pixels < best.pixels) best = { pixels: d.pixels, box: d.box, dpi };
          if (d.pixels === 0) arrived.push(...d.arrived.map(([x0, y0, x1, y1]): PixelBox => [x0 / s, y0 / s, x1 / s, y1 / s]));
        }
        if (best!.pixels > 0) return bad(`1-3 ${r.name}`, `足した ${page + 2 + i} ページで ${best!.pixels} 画素が、直したページから送った物を形を保って描いた形と違う（${best!.dpi.toFixed(3)} dpi。${best!.box?.join(",")}。送る画素の数を3つ増やしても同じく違う）`);
      }
      // 解像度が違うと、つながった画素のかたまりの分かれ方が少し違うので、消えた物の中心が、来た物の矩形（1.5 画素ふくらませる）に入るかで見る
      const tol = 1.5 / (CORPUS_DPI / 72);
      const lost = (gone.get(r.name) ?? []).filter(([x0, y0, x1, y1]) => {
        const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
        return !arrived.some(([u0, v0, u1, v1]) => cx >= u0 - tol && cx <= u1 + tol && cy >= v0 - tol && cy <= v1 + tol);
      });
      if (lost.length > 0) return bad(`1-3 ${r.name}`, `直したページから消えた ${lost.length} の物が、足したページに来ていない（元のページの ${lost[0]!.map((v) => v.toFixed(1)).join(",")} など）`);
    }
  }

  if (e.retype) {
    const r = await retyped(e, dir, base, sheets, onPage);
    if (r) return bad(...r);
  }
  if (ground) return out("対象外", "送り（地）", `行の数が ${p.lines.length} から ${rows} に変わり、後ろを ${glyphs.toFixed(4)} 送った。送った部分の地が一様でなく、送った物の画素の形を確かめられない（字と段落より上の画素は満たす）［${what}］`);
  return out("満たす", "", moved ? `${what}。行の数が ${p.lines.length} から ${rows} に変わり、後ろを ${glyphs.toFixed(4)} 送った` : what);
}

/**
 * 2-6 組みは、直したあとの文字列で決まる（作者が初めからこう書いていたら、の組みは、打ち方によらない）：同じ編集を、
 * 実装者の入口で直し直して確かめる。onPage は、まとめて入れた直したページの字、sheets は足したページ。満たさなければ [理由, 手がかり]
 */
async function retyped(edited: Edited, dir: string, base: number, sheets: readonly TracedPage[], onPage: readonly DeviceGlyph[]): Promise<[string, string] | null> {
  const { file, password, data, chosen } = edited;
  const { page, q } = chosen;
  const p = q.paragraph;
  const keep = process.env.AUDIT_CORPUS_KEEP;
  // 2-6 組みは、直したあとの文字列で決まる（作者が初めからこう書いていたら、の組みは、打ち方によらない）：
  //   打ち方：同じ編集で、足す語を1字ずつ（前の編集が返すキャレットの位置に）打っても、ページの見える字の組みは同じ
  //   消して戻る：足す語だけを打ち、打った所を選んで消すと（文字列は元のまま）、ページの見える字の組みは元と同じ
  const again = async (name: string, act: (editor: DocumentEditor) => string | null, pages?: number): Promise<DeviceGlyph[] | string> => {
    const o2 = await openForEdit(data, password);
    let why: string | null;
    try {
      why = act(o2.editor);
    } catch (e) {
      why = `例外 ${(e as Error).name}：${String((e as Error).message).slice(0, 200)}`;
    }
    if (why) return why;
    const f = join(dir, `${name}.pdf`);
    const bytes = o2.doc.save({ randomBytes: fixedRandom(41) });
    writeFileSync(f, bytes);
    if (keep) writeFileSync(join(keep, `${file}.${name}.pdf`), bytes);
    // ページの数も同じ（足したページの字も、まとめて入れたときと同じ）
    if (pages !== undefined && Number.isFinite(base)) {
      const n = await pageCount(f, password);
      if (n !== pages) return `ページの数が ${n}（まとめて入れたもの・元は ${pages}）`;
      if (name === "para-keys") {
        for (const [i, t] of sheets.entries()) {
          const u = await tracePage(f, page + 2 + i, password).catch(() => null);
          const d = u ? sameGlyphs(t.glyphs, u.glyphs) : "足したページを読めない";
          if (d) return `足した ${page + 2 + i} ページの字が違う（${d}）`;
        }
      }
    }
    return traceGlyphs(f, page + 1, password).catch((e: Error) => `MuPDF が読めない（${String(e.message).slice(0, 200)}）`);
  };
  const keys = await again("para-keys", (ed) => perform(ed, page, q, "keys"), base + sheets.length);
  if (typeof keys === "string") return ["2-6 打ち方", `1字ずつ打つと、まとめて入れたときと違う：${keys}`];
  const k = sameGlyphs(onPage, keys);
  if (k) return ["2-6 打ち方", `1字ずつ打つと、まとめて入れたときと組みが違う（${k}）`];
  const erased = await again("para-erased", (ed) => {
    const at = typingPlace(ed, page, q);
    if (typeof at === "string") return at;
    const end = type(ed, page, at, typedText(q), "batch");
    if (typeof end === "string") return end;
    const t = context(p.words.flat(), q.a);
    const from = locate(ed, page, t.before, squash(typedText(q)));
    if (typeof from === "string") return from;
    return notDone(ed.page(page).edit(from, end, ""));
  }, base);
  if (typeof erased === "string") return ["2-6 消して戻る", `打った語を消せない：${erased}`];
  const back = sameGlyphs(chosen.traced, erased);
  if (back) return ["2-6 消して戻る", `打った語を消すと、元の組みに戻らない（${back}）`];
  return null;
}

/** 直した段落の段を、次の段と縦の1本につなぐ（strip.ts）。つなげなければ理由 */
function stripOf(c: Chosen): Strip | string {
  const p = c.q.paragraph;
  const rows = tracedLines(c.traced).map((l) => ({ y: l.y, size: l.size, words: wordsOf(l) }));
  const gaps = p.words.flatMap(gapsOf);
  return columnStrip(rows, c.traced, { size: p.size, pitch: p.pitch, left: p.left, lines: p.lines, gmin: Math.min(...gaps), gmax: Math.max(...gaps) });
}

/**
 * 段を縦の1本につないだ上での判定（2026-12-19 の決定。読み方は strip.ts の初め）。ページの上の判定（judgePage）と同じことを
 * 1本の上で見る：2-1・2-2・2-5・2-6 は1本の上の MuPDF・pdf.js・pdftotext の字で、1-3 は、1本の上で段落の外の字・物が元の
 * ままか、段落より下のものが増えた行の数 × 行送りだけ形を保って動いたか（字は MuPDF、画素は5つの描画系で、1本の矩形の
 * 動きと送った長さがどれもちょうど整数の画素になる解像度で描いて並べたもの）。1本の外は、直したページでは元と1画素も
 * 違わず、足したページでは地か元のほかのページの同じ所の物（柱・枠）だけ。1-2・qpdf・ほかのページ・打ち方もページの上と同じ。
 * 流していない（直した段落の段より後ろの段の字が元のままで、ページも足していない）・ページを足したのに1本がページの終わりの
 * 段までつながらない・行の数が変わらないときは null（1本の上で見ることがない）
 */
async function judgeStrip(e: Edited, strip: Strip, dir: string, after: string, back: string): Promise<{ outcome: Outcome; flowed: boolean } | null> {
  const { file, path, password, chosen, what } = e;
  const { page, q } = chosen;
  const p = q.paragraph;
  const note = `（段へ流した：直した段落の段から ${strip.regions.length} つの段${strip.open ? "とその後ろの足したページ" : ""}を1本につないで判定）`;
  const out = (status: Status, reason: string, detail: string) => ({ outcome: { file, status, reason, detail: `${detail}［${what}］${note}` }, flowed: true });
  const bad = (reason: string, detail: string) => out("不一致", reason, detail);

  const base = await pageCount(path, password);
  if (!Number.isFinite(base)) return null;
  const traceAt = (f: string, i: number) => tracePage(f, i, password);
  let edited: TracedPage;
  try {
    edited = await traceAt(after, page + 1);
  } catch {
    return null;
  }
  const flow = await addedPages(path, after, page, base, await pageCount(after, password), traceAt).catch((err: Error): [string, string] => ["1-3 足したページ", `読めない（${String(err.message).slice(0, 200)}）`]);
  // ページの数・ほかのページ・足したページの大きさとページの外は、ページの上の判定と同じ（その理由のままにする）
  if (isProblem(flow)) return null;
  if (flow.length > 0 && !strip.open) return null;
  // 流したか：直した段落の段より後ろの段の字（直したページの表示の座標）が変わったか、ページを足した
  const later = (gs: readonly DeviceGlyph[]) =>
    gs
      .filter((g) => visible(g) && strip.regions.slice(1).some((r) => regionOf([r], 0, g.x + Math.max(g.adv, 0) / 2, g.y)))
      .map((g) => `${g.font}|${g.glyph}|${g.unicode}|${g.x.toFixed(2)}|${g.y.toFixed(2)}`)
      .sort()
      .join("\n");
  if (flow.length === 0 && later(chosen.traced) === later(edited.glyphs)) return null;

  const [q0, q1] = await Promise.all([qpdfCheck(path, password), qpdfCheck(after, password)]);
  if (badness(q1) > badness(q0)) return bad("qpdf", `qpdf --check：元 ${q0}、直したもの ${q1}`);
  const regions = editedRegions(strip, flow.map((t) => t.glyphs), p.size);
  const A = glyphsOnStrip(strip.regions, [chosen.traced]);
  const B = glyphsOnStrip(regions, [edited.glyphs, ...flow.map((t) => t.glyphs)]);
  // 足したページの、1本の外の字：元のほかのページ（直したページの次か前）の同じ所にある字（柱）だけ
  const neighbor = page + 1 < base ? page + 1 : page - 1;
  for (const [k, gs] of B.outside.entries()) {
    const shown = gs.filter(visible);
    if (k === 0 || shown.length === 0) continue;
    const f = neighbor >= 0 ? (await traceAt(path, neighbor + 1)).glyphs : [];
    const stray = shown.find((g) => !f.some((h) => h.unicode === g.unicode && h.font === g.font && Math.abs(h.x - g.x) < 0.05 && Math.abs(h.y - g.y) < 0.05));
    if (stray) return bad("1-3 足したページ", `足した ${page + 1 + k} ページの、つないだ段の外に字 ${JSON.stringify(stray.unicode)}（${stray.x.toFixed(2)},${stray.y.toFixed(2)}）がある`);
  }

  // 2-1・2-2・2-5・2-6：1本の上の MuPDF の字
  const got = readBack(p, tracedLines(B.glyphs), q.expected.length);
  const layout = judgeLayout(q, got);
  if (layout) return bad(...layout);
  // 2-1：pdf.js・pdftotext（足したページも1本の上へ）
  const sheetsOf = [page + 1, ...flow.map((_, i) => page + 2 + i)];
  let items1: PdfjsItem[];
  let words1: PopplerWord[];
  try {
    items1 = itemsOnStrip(regions, await Promise.all(sheetsOf.map((n) => pdfjsItems(after, n, password))));
  } catch (err) {
    return bad("2-1 pdf.js", `直したものを読めない（${String((err as Error).message).slice(0, 200)}）`);
  }
  try {
    words1 = wordsOnStrip(regions, await Promise.all(sheetsOf.map((n) => popplerWords(after, n, password))));
  } catch (err) {
    return bad("2-1 pdftotext", `直したものを読めない（${String((err as Error).message).slice(0, 200)}）`);
  }
  const norm = (t: string) => (hyphenated(p) ? dehyphen(t) : t);
  const want = norm(squash(q.expected.map((w) => w.text).join("")));
  const o = otherReads(p, got.rows.map((r) => r.y), items1, words1);
  if (norm(o.pdfjs) !== want) return bad("2-1 pdf.js", `「${want}」のはずが「${norm(o.pdfjs)}」`);
  if (norm(o.poppler) !== want) return bad("2-1 pdftotext", `「${want}」のはずが「${norm(o.poppler)}」`);

  // 1-3 字：1本の上で、段落の外の字は元のままか、段落より下のものが増えた行の数 × 行送りだけ縦に動いた
  const rows = got.rows.length;
  if (rows === p.lines.length) return bad("1-3 字", "段落の行の数が変わらないのに、後ろの段の字が変わった・ページを足した");
  const [bx0, by0, bx1] = box(p, Math.max(rows, p.lines.length));
  const top = p.lines[0]!.y - 0.6 * p.size;
  const oldBottom = baseline(p, p.lines.length - 1) + 0.6 * p.size;
  const newBottom = baseline(p, rows - 1) + 0.6 * p.size;
  const across = (g: DeviceGlyph) => g.x < bx1 && g.x + Math.max(g.adv, 0) > bx0;
  const inherited: DeviceGlyph[] = [];
  const glyphs = sentGlyphs(
    A.glyphs.filter((g) => !(across(g) && g.y > top && g.y < oldBottom)),
    B.glyphs.filter((g) => !(across(g) && g.y > top && g.y < newBottom)),
    (g) => g.y >= oldBottom,
    (rows - p.lines.length) * p.pitch,
    rows - p.lines.length,
    inherited,
  );
  if (typeof glyphs === "string") return bad("1-3 字", `段を1本につないだ上で、段落の外で${glyphs}`);
  const off = offPage(chosen.traced, edited.glyphs, edited.height);
  if (off > 0) return bad("1-3 ページの外", `${off} 字がページの外へ出た`);

  // 画素：1本の外は元と同一。1本は、矩形の動きと送った長さがちょうど整数の画素になる解像度で描いて並べ、形を保って動いたか
  const embedded = await embeddedFonts(path, page + 1, password).catch(() => new Set<string>());
  const wide = p.lines.some((l) => l.glyphs.some((g) => !embedded.has(g.font)));
  const band = (s: number, r: number): PixelBox => [
    wide ? -1e6 : Math.floor(bx0 * s) - 2,
    Math.floor((by0 - (wide ? 0.4 : 0.2) * p.size) * s) - 2,
    wide ? 1e6 : Math.ceil(bx1 * s) + 2,
    Math.ceil((box(p, r)[3] + (wide ? 0.45 : 0.2) * p.size) * s) + 2,
  ];
  const scales = stripScales(regions, glyphs, 4);
  let ground = false;
  for (const r of RENDERERS) {
    const a0 = await r.renderPage(path, page + 1, CORPUS_DPI, password).catch(() => null);
    if (!a0) continue;
    const [b0, c0] = await Promise.all([r.renderPage(after, page + 1, CORPUS_DPI, password).catch(() => null), r.renderPage(back, page + 1, CORPUS_DPI, password).catch(() => null)]);
    if (!b0) return bad(`1-3 ${r.name}`, "直したものを描けない");
    if (!c0) return bad(`1-2 ${r.name}`, "取り消したものを描けない");
    const u = difference(a0, c0);
    if (u.pixels > 0) return bad(`1-2 ${r.name}`, `取り消したもので ${u.pixels} 画素が違う（${u.box?.join(",")}）`);
    if (scales.length === 0) {
      const d = difference(a0, b0, strip.regions.map((g) => regionPixels(g, CORPUS_DPI / 72)));
      if (d.pixels > 0) return bad(`1-3 ${r.name}`, `つないだ段の外で ${d.pixels} 画素が違う（${d.box?.join(",")}）`);
      continue;
    }
    let last = "";
    for (const s of scales) {
      const dpi = 72 * s;
      const [a, b, ...bs] = await Promise.all([
        r.renderPage(path, page + 1, dpi, password),
        r.renderPage(after, page + 1, dpi, password).catch(() => null),
        ...flow.map((_, i) => r.renderPage(after, page + 2 + i, dpi, password).catch(() => null)),
      ]);
      if (!b || bs.some((x) => !x)) return bad(`1-3 ${r.name}`, "直したものを描けない");
      const o1 = difference(a, b, strip.regions.map((g) => regionPixels(g, s)));
      if (o1.pixels > 0) {
        last = `つないだ段の外で ${o1.pixels} 画素が違う（${dpi.toFixed(3)} dpi。${o1.box?.join(",")}）`;
        continue;
      }
      const floor = groundOf(a);
      const f = flow.length > 0 && neighbor >= 0 ? await r.renderPage(path, neighbor + 1, dpi, password).catch(() => null) : null;
      const stray = bs.map((x, i) => [i, addedOutside(x!, regions, i + 1, s, floor, f)] as const).find(([, d]) => d.pixels > 0);
      if (stray) {
        last = `足した ${page + 2 + stray[0]} ページの、つないだ段の外で ${stray[1].pixels} 画素が、地でもほかのページの同じ所の物でもない（${dpi.toFixed(3)} dpi。${stray[1].box?.join(",")}）`;
        continue;
      }
      const height = Math.max(stackHeight(strip.regions, s), stackHeight(regions, s));
      const SA = stackRasters(strip.regions, [a], s, a.width, height, floor);
      const SB = stackRasters(regions, [b, ...(bs as Raster[])], s, a.width, height, floor);
      const shift = Math.round(glyphs * s);
      const aBand = band(s, p.lines.length);
      if (groundShare(SA, aBand[3]) < 0.5) {
        ground = true;
        const d = difference(SA, SB, [[-1e6, aBand[1], 1e6, 1e6]]);
        if (d.pixels > 0) return bad(`1-3 ${r.name}`, `段落より上で ${d.pixels} 画素が違う（${d.box?.join(",")}）`);
        last = "";
        break;
      }
      const skip = inherited.map((h): PixelBox => [Math.floor((h.x - 0.1 * h.size) * s) - 2, Math.floor((h.y - 1.1 * h.size) * s) - 2, Math.ceil((h.x + h.adv + 0.1 * h.size) * s) + 2, Math.ceil((h.y + 0.35 * h.size) * s) + 2]);
      // 段の境をまたいで動く物（境の手前の、送った長さの内の行）は、縁の明るさだけ違ってよい（strip.ts の phaseDifference）
      const zones = regions.slice(1).map((g, j): [number, number] => {
        const edge = strip.bottom + regions[j]!.dy + p.pitch / 2;
        return [Math.floor((edge - glyphs - 1.2 * p.size) * s) - 2, Math.ceil((edge + 0.5 * p.size) * s) + 2];
      });
      const bBand: PixelBox = [aBand[0], aBand[1], aBand[2], aBand[3] + shift];
      const d0 = sentDifference(SA, SB, aBand, bBand, aBand[3], shift, [...skip, ...zones.map(([y0, y1]): PixelBox => [-1e6, y0, 1e6, y1])]);
      const z = phaseDifference(SA, SB, shift, zones, [aBand, bBand, ...skip], floor);
      const d = { pixels: d0.pixels + z.pixels, box: d0.box ?? z.box };
      if (d.pixels === 0) {
        last = "";
        break;
      }
      last = `段を1本につないだ上で、段落の帯の外の ${d.pixels} 画素が、後ろを ${shift} 画素送った形と違う（${dpi.toFixed(3)} dpi。${d.box?.join(",")}）`;
    }
    if (last) return bad(`1-3 ${r.name}`, `${last}。解像度を ${scales.length} 通り見ても同じく違う`);
  }
  if ((await pageCount(back, password)) !== base) return bad("1-2 ページ", `取り消したもののページの数が ${await pageCount(back, password)}（元は ${base}）`);
  if (flow.length > 0) {
    const others = await otherPagesDrawn(path, after, page, base, flow.length, RENDERERS, CORPUS_DPI, password, (a, b) => difference(a, b));
    if (others) return bad(...others);
  }
  if (e.retype) {
    const r = await retyped(e, dir, base, flow, edited.glyphs);
    if (r) return bad(...r);
  }
  const moved = `行の数が ${p.lines.length} から ${rows} に変わり、後ろを ${glyphs.toFixed(4)} 送った（${flow.length > 0 ? `${flow.length} ページ足した` : "ページは足さない"}）`;
  if (ground) return out("対象外", "送り（地）", `${moved}。送った部分の地が一様でなく、送った物の画素の形を確かめられない（字と段落より上の画素は満たす）`);
  if (scales.length === 0) return out("対象外", "段の画素", `${moved}。つないだ段の動きがちょうど整数の画素になる解像度がなく、1本の画素の形を確かめられない（字・1本の外の画素は満たす）`);
  return out("満たす", "", moved);
}

// ---- 段落を見つけられないファイル：段落の編集で、壊れないこと ----------------------------------------------------

/**
 * 監査役が段落を見つけられないファイル（表・箇条書き・短い文書・独立した実装が読めない文書…）でも、画面の行に段落の
 * 編集をして、要件のうち組みによらないものを確かめる：
 *   最初の2ページのうち、実装者の行に2語以上の行があるページで、画面と同じ入口（PageEditor.edit）で、決まった種の順に
 *   1. 行の中の語の後ろに、同じ行の語を2つ打つ  2. 行の終わりから次の行の初めの語の終わりまで消す（行をまたぐ）
 *   3. 語の後ろで改行する  4. 行の初めで前へ消す（前の行・段落とつなぐ）
 *   を行い（どれも、行は実装者の行から選ぶ。画面で利用者が押す行）、
 *   - EditError・PdfError のほかの例外を出さない（断ったことは、記録と比べる）
 *   - 保存したものの qpdf --check の判定が、元より悪くならない。元を読めた MuPDF・pdftotext が、保存したものを読める
 *   - 1-3・2-6 どの編集のあとでも、直した字がページの外へ出ない（MuPDF の字。元からページの外にある字は数えない。
 *     上下の外は 1-3：足した行・送った物。左右だけなら 2-6：直した行が横に伸びて端を越えた）
 *   - 2-6 打ち方：1. の語は、まとめて入れる前に、同じ所に1字ずつ（前の編集が返すキャレットの位置に）打ってみて、取り消す。
 *     通す・断るの判定も（1字ずつだと途中で断る・1字ずつだと、まとめてなら断る所まで打てる、のどちらも不一致）、
 *     両方通ったときのページの字の組み（MuPDF の字。切り抜きで見えない字も含む）も、まとめて入れたときと同じ（組みは直したあとの文字列で決まる。
 *     2026-12-17、pdf-editor#50・#51 で、伸びた行の判定が打ち方で変わるのを見つけて足した）
 *   - 1-2 取り消せるだけ取り消して保存したものは、編集せずに保存したものと同じバイト列か、そのページの描画が5つの描画系で
 *     元と1画素も違わない
 */
async function broad(file: string, path: string, password: string | undefined, data: Uint8Array, random: () => number): Promise<Outcome> {
  const out = (status: Status, reason: string, detail = ""): Outcome => ({ file, status, reason, detail });
  let opened: Awaited<ReturnType<typeof openForEdit>>;
  try {
    opened = await openForEdit(data, password);
  } catch (e) {
    return out("断った", "開けない", String((e as Error).message).slice(0, 200));
  }
  const { doc, editor } = opened;
  const plain = doc.save({ randomBytes: fixedRandom(41) });
  const wordy = (t: string) => t.trim().split(/\s+/u).filter((w) => /\p{L}/u.test(w)).length >= 2;
  let page = -1;
  for (let i = 0; i < Math.min(2, editor.pageCount) && page < 0; i++) if (editor.page(i).lines.some((l) => wordy(lineText(l)))) page = i;
  if (page < 0) return out("対象外", "直す段落がない");
  const pick = <T,>(xs: readonly T[]): T | undefined => xs[Math.floor(random() * xs.length)];
  /** 行の文字列で、語（空白で区切ったもの）の終わりの位置（字の境目のもの） */
  const ends = (li: number) => {
    const l = editor.page(page).lines[li]!;
    const t = lineText(l);
    const at: number[] = [];
    for (const m of t.matchAll(/\S+/gu)) {
      try {
        at.push(stopAt(l, m.index + m[0].length));
      } catch {
        // 字の境目でない
      }
    }
    return { t, at };
  };
  const did: string[] = [];
  let refused = 0;
  /** 1. の語を1字ずつ打ったとき：断った理由（通れば null）と、通ったときの保存したもの */
  let keys: { why: string | null; bytes: Uint8Array | null } | null = null;
  /** 1. の語をまとめて入れたとき：直さなかった理由（通れば null） */
  let bulk: string | null = null;
  const steps: (() => string | null)[] = [
    () => {
      const li = pick(editor.page(page).lines.map((l, i) => i).filter((i) => wordy(lineText(editor.page(page).lines[i]!))));
      if (li === undefined) return null;
      const { t, at } = ends(li);
      const words = t.split(/\s+/u).filter((w) => /^\p{L}{2,15}$/u.test(w));
      const i = pick(at.slice(0, -1));
      if (i === undefined || words.length === 0) return null;
      const text = ` ${pick(words)} ${pick(words)}`;
      const place = { line: li, index: i };
      // 2-6 打ち方：先に1字ずつ打って（利用者が画面で打つのと同じ）、結果を覚えて取り消す
      try {
        const k = type(editor, page, place, text, "keys");
        keys = { why: typeof k === "string" ? k : null, bytes: typeof k === "string" ? null : doc.save({ randomBytes: fixedRandom(41) }) };
      } catch (e) {
        keys = { why: `1字ずつ打つと例外 ${(e as Error).name}：${String((e as Error).message).slice(0, 120)}`, bytes: null };
      }
      while (editor.canUndo) editor.undo();
      const r = editor.page(page).edit(place, place, text);
      bulk = notDone(r);
      return `${li} 行目に「${text}」` + (r.changed ? "" : "（断った）");
    },
    () => {
      const n = editor.page(page).lines.length;
      const li = pick([...Array(Math.max(0, n - 1)).keys()].filter((i) => wordy(lineText(editor.page(page).lines[i]!)) && wordy(lineText(editor.page(page).lines[i + 1]!))));
      if (li === undefined) return null;
      const a = ends(li).at;
      const b = ends(li + 1).at;
      if (a.length === 0 || b.length === 0) return null;
      return `${li} 行目の終わりから次の行の初めの語まで消す` + (editor.page(page).edit({ line: li, index: a[a.length - 1]! }, { line: li + 1, index: b[0]! }, "").changed ? "" : "（断った）");
    },
    () => {
      const li = pick(editor.page(page).lines.map((l, i) => i).filter((i) => wordy(lineText(editor.page(page).lines[i]!))));
      if (li === undefined) return null;
      const i = pick(ends(li).at.slice(0, -1));
      if (i === undefined) return null;
      return `${li} 行目で改行` + (editor.page(page).edit({ line: li, index: i }, { line: li, index: i }, "\n").changed ? "" : "（断った）");
    },
    () => {
      const n = editor.page(page).lines.length;
      const li = pick([...Array(n).keys()].filter((i) => i > 0 && wordy(lineText(editor.page(page).lines[i]!))));
      if (li === undefined) return null;
      const prev = editor.page(page).lines[li - 1]!;
      return `${li} 行目の初めで前へ消す` + (editor.page(page).edit({ line: li - 1, index: prev.elements.length }, { line: li, index: 0 }, "").changed ? "" : "（断った）");
    },
  ];
  // 1-3：どの編集のあとでも、直した字がページの外へ出ない（利用者は、どの編集のあとでも止めて保存できる。送ると物がページ
  // の外へ出る場面は、ページをまたぐ流れができるまで、断って理由を出すのが要件。2026-12-11 ユーザーの決定。小さなページの
  // 1行に改行・語を足すと、足した行がページの外へ出る。MuPDF の字で見る。元からページの外にある字は数えない）
  const t0 = await tracePage(path, page + 1, password).catch(() => null);
  // ページをまたぐ流れ（flow.ts）：ページが増えたら、足したページも見る。元のページの数を qpdf が読めなければ見ない
  const base = await pageCount(path, password);
  const traceAt = (f: string, i: number) => tracePage(f, i, password);
  /** 最後に通った編集のあとの、足したページの数 */
  let added = 0;
  const outside = await withTmp(async (dir): Promise<Outcome | null> => {
    for (const [si, step] of steps.entries()) {
      let accepted = false;
      try {
        const d = step();
        if (d === null) continue;
        did.push(d);
        if (d.endsWith("（断った）")) refused++;
        else accepted = true;
      } catch (e) {
        const name = (e as Error).name;
        if (name === "EditError" || name === "PdfError") (did.push(`例外 ${name}`), refused++);
        else return out("不一致", "広く：例外", `${String((e as Error).stack).slice(0, 400)}［${page + 1} ページ：${did.join("・")}］`);
        if (si !== 0) continue;
        bulk = `例外 ${name}`;
      }
      // 2-6 打ち方：通す・断るの判定が、まとめて入れても1字ずつ打っても同じ（字を書けずに残した rejected は、どちらでも
      // 直さないとして比べる）
      if (si === 0 && keys && (bulk === null) !== (keys.why === null)) {
        const typing = bulk === null ? `1字ずつ打つと途中で断る（${keys.why}）。まとめては通る` : `1字ずつ打つと最後まで通る。まとめては直さない（${bulk}）`;
        return out("不一致", "広く：2-6 打ち方", `${typing}［${page + 1} ページ：${did.join("・")}］`);
      }
      if (!accepted || !t0) continue;
      const f = join(dir, `step-${did.length}.pdf`);
      writeFileSync(f, doc.save({ randomBytes: fixedRandom(41) }));
      if (process.env.AUDIT_CORPUS_KEEP) copyFileSync(f, join(process.env.AUDIT_CORPUS_KEEP, `${file}.broad-step-${did.length}.pdf`));
      const t1 = await tracePage(f, page + 1, password).catch(() => null);
      if (!t1) continue; // 読めないことは、保存したものの検査で見る
      const n = offPage(t0.glyphs, t1.glyphs, t1.height, t1.width);
      if (n > 0) {
        const down = offPage(t0.glyphs, t1.glyphs, t1.height);
        // 上下の外へ出るのは、足した行・送った物（1-3。ユーザーの決定）。左右だけなら、直した行が横に伸びてページの端を越えた
        // （作者が初めからこう書いていたら、端を越えては書かない：2-6。折り返すか断る）
        return out("不一致", down > 0 ? "広く：1-3 ページの外" : "広く：2-6 横にページの外", `「${did[did.length - 1]}」のあと、${n} 字がページ（${t1.width.toFixed(1)} × ${t1.height.toFixed(1)}）の外へ出た（上下の外へ ${down} 字・左右の外へ ${n - down} 字）［${page + 1} ページ：${did.join("・")}］`);
      }
      // 1-3：ページが増えたら、足したページは直したページのすぐ後ろで、同じ大きさ、字がページの外へ出ない。ほかのページは
      // 並びがずれるだけ（flow.ts）
      let sheets: TracedPage[] = [];
      if (Number.isFinite(base)) {
        const n1 = await pageCount(f, password);
        const flow = await addedPages(path, f, page, base, n1, traceAt).catch((e: Error): [string, string] => ["1-3 足したページ", `読めない（${String(e.message).slice(0, 200)}）`]);
        if (isProblem(flow)) return out("不一致", `広く：${flow[0]}`, `「${did[did.length - 1]}」のあと、${flow[1]}［${page + 1} ページ：${did.join("・")}］`);
        sheets = flow;
        added = flow.length;
      }
      // 2-6 打ち方：両方通ったら、ページの字の組みも同じ（切り抜きで見えない字も、写す・探すときに読まれる）。ページが
      // 増えたなら、ページの数と、足したページの字の組みも同じ
      if (si === 0 && bulk === null && keys?.bytes) {
        const g = join(dir, "step-keys.pdf");
        writeFileSync(g, keys.bytes);
        if (process.env.AUDIT_CORPUS_KEEP) copyFileSync(g, join(process.env.AUDIT_CORPUS_KEEP, `${file}.broad-keys.pdf`));
        const tk = await tracePage(g, page + 1, password).catch(() => null);
        let k = tk ? sameGlyphs(t1.glyphs, tk.glyphs) : null;
        if (!k && Number.isFinite(base)) {
          const nk = await pageCount(g, password);
          if (nk !== base + sheets.length) k = `ページの数が、1字ずつ打つと ${nk}、まとめて入れると ${base + sheets.length}`;
          for (let s = 1; s <= sheets.length && !k; s++) {
            const ts = await tracePage(g, page + 1 + s, password).catch(() => null);
            const d = ts ? sameGlyphs(sheets[s - 1]!.glyphs, ts.glyphs) : "1字ずつ打ったものの足したページを読めない";
            if (d) k = `足した ${page + 1 + s} ページで ${d}`;
          }
        }
        if (k) return out("不一致", "広く：2-6 打ち方", `1字ずつ打つと、まとめて入れたときと組みが違う（${k}）［${page + 1} ページ：${did.join("・")}］`);
      }
    }
    return null;
  });
  if (outside) return outside;
  const what = `${page + 1} ページ：${did.join("・")}`;
  if (did.length === 0) return out("対象外", "直す段落がない");
  if (refused === did.length) return out("断った", "広く：直さない", what);
  const saved = doc.save({ randomBytes: fixedRandom(41) });
  while (editor.canUndo) editor.undo();
  const undone = doc.save({ randomBytes: fixedRandom(41) });
  const bad = (reason: string, detail: string) => out("不一致", `広く：${reason}`, `${detail}［${what}］`);
  return withTmp(async (dir) => {
    const after = join(dir, "after.pdf");
    writeFileSync(after, saved);
    const keep = process.env.AUDIT_CORPUS_KEEP;
    if (keep) (writeFileSync(join(keep, `${file}.broad.pdf`), saved), writeFileSync(join(keep, `${file}.broad-undone.pdf`), undone));
    const [q0, q1] = await Promise.all([qpdfCheck(path, password), qpdfCheck(after, password)]);
    if (badness(q1) > badness(q0)) return bad("qpdf", `qpdf --check：元 ${q0}、直したもの ${q1}`);
    const t1 = await tracePage(after, page + 1, password).catch(() => null);
    const words = async (f: string) => popplerWords(f, page + 1, password).then(() => true, () => false);
    if (t0 && !t1) return bad("MuPDF", "直したものを読めない");
    if ((await words(path)) && !(await words(after))) return bad("pdftotext", "直したものを読めない");
    // 1-1・1-3：ページを足したなら、前後のほかのページの描画は元のまま（flow.ts）
    const others = await otherPagesDrawn(path, after, page, base, added, RENDERERS, CORPUS_DPI, password, difference);
    if (others) return bad(...others);
    // 1-2：取り消したものは、編集せずに保存したものと同じバイト列なら、元と同じ描画（1-1 は別の監査で見る）
    if (undone.length === plain.length && undone.every((b, i) => b === plain[i])) return out("満たす", "", `（広く）${what}${added > 0 ? `。ページが ${added} 増えた` : ""}`);
    const back = join(dir, "undone.pdf");
    writeFileSync(back, undone);
    // 1-2：取り消したものは、ページの数も元のまま
    if (Number.isFinite(base)) {
      const nb = await pageCount(back, password);
      if (nb !== base) return bad("1-2 ページ", `取り消したもののページの数が ${nb}（元は ${base}）`);
    }
    for (const r of RENDERERS) {
      const a = await r.renderPage(path, page + 1, CORPUS_DPI, password).catch(() => null);
      if (!a) continue;
      const c = await r.renderPage(back, page + 1, CORPUS_DPI, password).catch(() => null);
      if (!c) return bad(`1-2 ${r.name}`, "取り消したものを描けない");
      const u = difference(a, c);
      if (u.pixels > 0) return bad(`1-2 ${r.name}`, `取り消したもので ${u.pixels} 画素が違う（${u.box?.join(",")}）`);
    }
    return out("満たす", "", `（広く）${what}${added > 0 ? `。ページが ${added} 増えた` : ""}`);
  });
}
