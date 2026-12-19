// 監査役の段組みの文書（段を流れる本文）：段の検査の道具（strip.ts と paragraph.ts の judgeStrip）を確かめる見本と、
// 「作者が初めからこう書いていたら」の文書を作る。
//   A4 の段組み。AuditSerif（F2）10pt・行送り 12pt の段落を、1段目の頭から順に、行送りの格子の上に組む（段落の間は空いた
//   行1つ）。段の下の端で次の段の頭へ、ページの終わりの段の下の端で次のページの1段目の頭へ続ける（論文の本文の形）。
//   元の文書は1ページ目がちょうど埋まる所で終える（終わりの段落は途中で切れる）。
// 行の置き場所は「枠」の番号 k で決まる：ページ floor(k / (段の数 × 段の行の数))、段・行はその中で上から順。
import { breakWords, composeDocument, lineText, paragraphOps, reflow, type FontKey, type LineSpec } from "./docs";
import { prose } from "./heavy";
import { rng } from "./util";

export interface FlowSpec {
  readonly width: number;
  readonly height: number;
  /** 段の左右（ユーザー空間） */
  readonly cols: readonly (readonly [number, number])[];
  /** 段の頭の行のベースライン（ユーザー空間） */
  readonly top: number;
  /** 段の行の数 */
  readonly rows: number;
  readonly lead: number;
  readonly size: number;
  readonly font: FontKey;
}

export const FLOW: FlowSpec = { width: 612, height: 792, cols: [[54, 296], [316, 558]], top: 720, rows: 54, lead: 12, size: 10, font: "F2" };

/** 本文：段落ごとの行の文字列。null は空いた行（段落の間） */
export type Slots = readonly (readonly [paragraph: number, text: string] | null)[];

/** 種 seed の本文を、1ページ目がちょうど埋まるまで（終わりの段落は途中で切る） */
export function flowText(spec: FlowSpec, seed: number): Slots {
  const r = rng(seed);
  const out: ([number, string] | null)[] = [];
  const cap = spec.cols.length * spec.rows;
  for (let p = 0; out.length < cap; p++) {
    if (p > 0) out.push(null);
    for (const t of breakWords(prose(r, 40 + Math.floor(r() * 50)), spec.font, spec.size, spec.cols[0]![1] - spec.cols[0]![0])) out.push([p, t]);
  }
  return out.slice(0, cap);
}

/** 枠の番号 k の行 */
export function lineAt(spec: FlowSpec, k: number, paragraph: number, text: string): LineSpec {
  const per = spec.cols.length * spec.rows;
  const page = Math.floor(k / per);
  const col = Math.floor((k % per) / spec.rows);
  const row = k % spec.rows;
  const [x0, x1] = spec.cols[col]!;
  return { key: `p${paragraph}-${k}`, page, runs: [{ font: spec.font, text }], size: spec.size, align: "left", ax: x0, y: spec.top - row * spec.lead, frame: [x0, x1], paragraph: `p${paragraph}` };
}

export const placeAll = (spec: FlowSpec, slots: Slots): LineSpec[] => slots.flatMap((s, k) => (s ? [lineAt(spec, k, s[0], s[1])] : []));

/** 文書：ページごと・段落ごと・段ごとに1つの BT … ET（行は Td で送る） */
export function buildFlow(spec: FlowSpec, lines: readonly LineSpec[]): Uint8Array {
  const pages = Math.max(...lines.map((l) => l.page)) + 1;
  const ops: string[][] = Array.from({ length: pages }, () => []);
  let cur: LineSpec[] = [];
  const flush = () => (cur.length > 0 && ops[cur[0]!.page]!.push(paragraphOps(cur, "Td", spec.lead)), (cur = []));
  for (const l of lines) {
    const prev = cur[cur.length - 1];
    if (prev && (prev.paragraph !== l.paragraph || prev.ax !== l.ax || prev.page !== l.page || prev.y - l.y !== spec.lead)) flush();
    cur.push(l);
  }
  flush();
  return composeDocument(
    ops.map((o) => ({ width: spec.width, height: spec.height, ops: o })),
    [...lines],
  ).data;
}

/**
 * 枠 at から n 行の段落の文字列を text にしたときの、作者の本文：段落を docs.ts の reflow（元の行の分け方から決まる段落の
 * 幅で前から詰める）で組み直し、後ろの枠を、増えた・減った行の数だけずらす。段落の行は、元のどの段にあっても1つの段の幅で
 * 組む（段の幅はどれも同じ）
 */
export function edited(spec: FlowSpec, slots: Slots, at: number, n: number, text: string): Slots {
  const [x0, x1] = spec.cols[0]!;
  const para = slots.slice(at, at + n).map((s, i): LineSpec => ({ key: `e${i}`, page: 0, runs: [{ font: spec.font, text: s![1] }], size: spec.size, align: "left", ax: x0, y: spec.top - i * spec.lead, frame: [x0, x1], paragraph: "e" }));
  const id = slots[at]![0];
  const lines = reflow(para, text).map((l) => [id, lineText(l)] as const);
  return [...slots.slice(0, at), ...lines, ...slots.slice(at + n)];
}

/** 表示の座標の行（ベースライン y・左の端 x）の枠の番号（1ページ目） */
export function slotOf(spec: FlowSpec, y: number, x: number): number {
  const col = spec.cols.findIndex((c) => Math.abs(c[0] - x) < 0.5);
  return col * spec.rows + Math.round((spec.top - (spec.height - y)) / spec.lead);
}
