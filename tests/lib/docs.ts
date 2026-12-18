// 条件1・2（requirements.md）の監査に使う文書。監査役が §7〜§9 の文法どおりに書く。
// フォントは監査役の自作（tests/fixtures/fonts、tools/make-fonts.py）を丸ごと埋め込む：どの描画系も同じ字形で描き、
// 直すときに入れたい字は、どれもフォントにある。
//   F1：AuditSans を単純な TrueType（§9.6.3）として、/WinAnsiEncoding（附属書D）
//   F2：AuditSerif（CFF）を Type1C（§9.9 の FontFile3）として、/WinAnsiEncoding
//   F3：AuditSans を Type0・CIDFontType2（§9.7）として、/Identity-H・/CIDToGIDMap /Identity・ToUnicode（§9.10.3）
// 字の位置は §9.4.4 のとおりに監査役が計算する（linePositions）。行ごとに、どこに何が描かれるかを持つ。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { flate } from "./pdfgen";
import { streamObject, writePdf, type Part } from "./pdfwrite";
import { b, rng } from "./util";

// --- フォント -----------------------------------------------------------------
export interface FontInfo {
  readonly family: string;
  readonly postscript: string;
  readonly unitsPerEm: number;
  readonly ascent: number;
  readonly descent: number;
  readonly bbox: readonly [number, number, number, number];
  readonly glyphs: Readonly<Record<string, { readonly gid: number; readonly name: string; readonly advance: number }>>;
}

const fontDir = fileURLToPath(new URL("../fixtures/fonts/", import.meta.url));
const infoCache = new Map<string, FontInfo>();
export function fontInfo(family: "AuditSans" | "AuditSerif"): FontInfo {
  let f = infoCache.get(family);
  if (!f) infoCache.set(family, (f = JSON.parse(readFileSync(`${fontDir}${family}.json`, "utf8")) as FontInfo));
  return f;
}
const fontFile = (name: string) => new Uint8Array(readFileSync(`${fontDir}${name}`));

export type FontKey = "F1" | "F2" | "F3";
export const FONT_FAMILY: Record<FontKey, "AuditSans" | "AuditSerif"> = { F1: "AuditSans", F2: "AuditSerif", F3: "AuditSans" };
/** 1バイトのコードで書くフォント（Tw がコード 32 にかかる：§9.3.3） */
const simple = (f: FontKey) => f !== "F3";

/** その字をそのフォントで書けるか */
export function canWrite(font: FontKey, ch: string): boolean {
  const g = fontInfo(FONT_FAMILY[font]).glyphs[ch];
  if (!g) return false;
  return simple(font) ? ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) <= 0xff : true;
}

/** w0（テキスト空間の送り。/Widths・/W は 1000 分の1：§9.6.2・§9.7.4.3）。フォントの単位は 1000/em */
export function w0(font: FontKey, ch: string): number {
  const g = fontInfo(FONT_FAMILY[font]).glyphs[ch];
  if (!g) throw new Error(`${font} にない字: ${ch}`);
  return g.advance / 1000;
}

// --- 行 -----------------------------------------------------------------------
export interface Run {
  readonly font: FontKey;
  readonly text: string;
  /** 色（DeviceRGB）。既定は黒 */
  readonly color?: readonly [number, number, number];
}

export interface LineSpec {
  /** 名前（テストが行を指す） */
  readonly key: string;
  readonly page: number;
  readonly runs: readonly Run[];
  readonly size: number;
  /** 寄せと、その基準の x（left：始まり、center：中央、right：終わり） */
  readonly align: "left" | "center" | "right";
  readonly ax: number;
  /** ベースライン */
  readonly y: number;
  /** 行のある欄の左右（ユーザー空間） */
  readonly frame: readonly [number, number];
  readonly Tc?: number;
  readonly Tw?: number;
  /** 水平の倍率（%） */
  readonly Tz?: number;
  readonly rise?: number;
  /** 描き方（§9.3.6）：0 塗り・1 線・2 塗りと線・3 見えない */
  readonly mode?: 0 | 1 | 2 | 3;
  readonly lineWidth?: number;
  /** 同じ段落の行に同じ名前 */
  readonly paragraph?: string;
}

export interface Placed {
  readonly ch: string;
  readonly font: FontKey;
  /** 字の原点（ユーザー空間。rise を含む） */
  readonly x: number;
  readonly y: number;
  /** 送り（§9.4.4 の tx） */
  readonly tx: number;
}

export const lineText = (l: Pick<LineSpec, "runs">) => l.runs.map((r) => r.text).join("");

/** §9.4.4：tx = ((w0 − Tj/1000) × Tfs + Tc + Tw) × Th。Tw は1バイトのコード 32 だけ。Tj（TJ の数）は使わない */
export function advanceOf(l: Pick<LineSpec, "size" | "Tc" | "Tw" | "Tz">, font: FontKey, ch: string): number {
  const th = (l.Tz ?? 100) / 100;
  return (w0(font, ch) * l.size + (l.Tc ?? 0) + (simple(font) && ch === " " ? (l.Tw ?? 0) : 0)) * th;
}

export function lineWidth(l: Pick<LineSpec, "runs" | "size" | "Tc" | "Tw" | "Tz">): number {
  let w = 0;
  for (const r of l.runs) for (const ch of r.text) w += advanceOf(l, r.font, ch);
  return w;
}

export function lineStart(l: LineSpec): number {
  const w = lineWidth(l);
  return l.align === "left" ? l.ax : l.align === "center" ? l.ax - w / 2 : l.ax - w;
}

/** 行の字の位置（§9.4.4。Tm は [1 0 0 1 x y]、CTM は単位行列） */
export function linePositions(l: LineSpec): Placed[] {
  let x = lineStart(l);
  const out: Placed[] = [];
  for (const r of l.runs) {
    for (const ch of r.text) {
      const tx = advanceOf(l, r.font, ch);
      out.push({ ch, font: r.font, x, y: l.y + (l.rise ?? 0), tx });
      x += tx;
    }
  }
  return out;
}

/** 行の字が描かれうる範囲（ユーザー空間 [x0, y0, x1, y1]）：字の送りの範囲 × フォントの ascent〜descent。線で描く字は線の太さだけ広げる */
export function lineBox(l: LineSpec): [number, number, number, number] {
  const start = lineStart(l);
  const fonts = [...new Set(l.runs.map((r) => FONT_FAMILY[r.font]))].map(fontInfo);
  const asc = Math.max(...fonts.map((f) => f.bbox[3])) / 1000;
  const desc = Math.min(...fonts.map((f) => f.bbox[1])) / 1000;
  const lw = l.mode === 1 || l.mode === 2 ? (l.lineWidth ?? 1) : 0;
  const bx0 = Math.min(...fonts.map((f) => f.bbox[0])) / 1000;
  const bx1 = Math.max(...fonts.map((f) => f.bbox[2])) / 1000;
  const th = (l.Tz ?? 100) / 100;
  return [
    start + Math.min(0, bx0 * l.size * th) - lw,
    l.y + (l.rise ?? 0) + desc * l.size - lw,
    start + lineWidth(l) + Math.max(0, (bx1 - 1) * l.size * th) + lw,
    l.y + (l.rise ?? 0) + asc * l.size + lw,
  ];
}

// --- 書き出し -------------------------------------------------------------------
export const num = (v: number) => {
  const s = (Math.round(v * 10000) / 10000).toFixed(4).replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
};

/** 文字列を、そのフォントのコードの PDF の文字列にする（F1・F2 は WinAnsi の1バイト、F3 は字形の番号の2バイト） */
export function encodeRun(font: FontKey, text: string): string {
  if (simple(font)) {
    let s = "(";
    for (const ch of text) {
      const c = ch.charCodeAt(0);
      if (!canWrite(font, ch)) throw new Error(`${font} で書けない字: ${ch}`);
      if (ch === "(" || ch === ")" || ch === "\\") s += `\\${ch}`;
      else if (c < 0x20 || c > 0x7e) s += `\\${c.toString(8).padStart(3, "0")}`;
      else s += ch;
    }
    return `${s})`;
  }
  const info = fontInfo(FONT_FAMILY[font]);
  return `<${[...text].map((ch) => info.glyphs[ch]!.gid.toString(16).padStart(4, "0")).join("")}>`;
}

/** 行を描く命令（BT〜ET）。how：Tm（行ごとに Tm）・Td（前の行からの Td）・quote（' で次の行へ） */
function lineOps(l: LineSpec, how: "Tm" | "Td" | "quote", prev: LineSpec | null, leading: number): string {
  const ops: string[] = [];
  const x = lineStart(l);
  let fontOps = "";
  if (prev === null) {
    ops.push(`${num(l.Tc ?? 0)} Tc ${num(l.Tw ?? 0)} Tw ${num(l.Tz ?? 100)} Tz ${num(l.rise ?? 0)} Ts ${l.mode ?? 0} Tr`);
    if (l.mode === 1 || l.mode === 2) ops.push(`${num(l.lineWidth ?? 1)} w`);
  }
  let first = true;
  for (const r of l.runs) {
    const c = r.color ?? [0, 0, 0];
    fontOps = `/${r.font} ${num(l.size)} Tf ${c.map(num).join(" ")} rg ${c.map(num).join(" ")} RG`;
    ops.push(fontOps);
    if (first) {
      if (prev === null || how === "Tm") ops.push(`1 0 0 1 ${num(x)} ${num(l.y)} Tm`);
      else if (how === "Td") ops.push(`${num(x - lineStart(prev))} ${num(l.y - prev.y)} Td`);
      else {
        if (Math.abs(prev.y - leading - l.y) > 1e-9 || Math.abs(x - lineStart(prev)) > 1e-9) throw new Error("' で書く行は、同じ x で TL だけ下");
        ops.push(`${encodeRun(r.font, r.text)} '`);
        first = false;
        continue;
      }
      first = false;
    }
    ops.push(`${encodeRun(r.font, r.text)} Tj`);
  }
  return ops.join("\n");
}

/** 段落（同じ書き方の行の並び）を1つの BT〜ET で書く */
export function paragraphOps(lines: readonly LineSpec[], how: "Tm" | "Td" | "quote", leading: number): string {
  const out = ["BT", `${num(leading)} TL`];
  lines.forEach((l, i) => out.push(lineOps(l, how, i === 0 ? null : lines[i - 1]!, leading)));
  out.push("ET");
  return out.join("\n");
}

// --- 文書 -----------------------------------------------------------------------
export interface Doc {
  readonly data: Uint8Array;
  readonly lines: readonly LineSpec[];
  /** ページごとの CropBox（回転なしのページだけ、直す監査に使う） */
  readonly crop: readonly (readonly [number, number, number, number])[];
  readonly rotate: readonly number[];
}

/** 欄の幅に収まるだけ語を並べる（貪欲な行分け：自然な組み） */
export function breakWords(text: string, font: FontKey, size: number, width: number, extra: Pick<LineSpec, "Tc" | "Tw" | "Tz"> = {}): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur === "" ? w : `${cur} ${w}`;
    if (cur !== "" && lineWidth({ runs: [{ font, text: next }], size, ...extra }) > width) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur !== "") lines.push(cur);
  return lines;
}

/** 和文：欄に収まる字数で分ける（字の幅はすべて 1em） */
function breakChars(text: string, size: number, width: number): string[] {
  const n = Math.floor(width / size);
  const out: string[] = [];
  for (let i = 0; i < text.length; i += n) out.push(text.slice(i, i + n));
  return out;
}

const LOREM =
  "Every edit should leave the rest of the page exactly as the author made it. The reader must not be able to tell which words were typed later. " +
  "Spacing, weight and colour follow the original lines, and nothing moves unless the change itself requires it.";
const LOREM2 =
  "Quarterly figures were checked against the ledger and the invoices listed below. Please confirm the totals before the end of the month so that payment can proceed.";
const JA =
  "本日は御見積の内容について御通知します。下記の通り、数量と単価を以下に記します。金額は税込の合計です。内容を御確認の上、御返事をお待ちしております。";
const JA2 = "請求書の金額は月末までに御確認ください。東京都の株式会社様には別に御通知します。";

/**
 * 監査役のフォント（F1・F2・F3）のオブジェクトを割り当てて書く。返すのはフォントの辞書の番号。
 *   F1：AuditSans の単純な TrueType（/WinAnsiEncoding）。F2：AuditSerif の Type1C（/WinAnsiEncoding）。
 *   F3：AuditSans の Type0・CIDFontType2（/Identity-H・/CIDToGIDMap /Identity・ToUnicode）。
 */
export function fontObjects(alloc: () => number, set: (n: number, parts: Part[]) => void): { F1: number; F2: number; F3: number } {
  const F1 = alloc(), F1D = alloc(), F1F = alloc();
  const F2 = alloc(), F2D = alloc(), F2F = alloc();
  const F3 = alloc(), F3C = alloc(), F3D = alloc(), F3F = alloc(), F3U = alloc();
  const sans = fontInfo("AuditSans");
  const serif = fontInfo("AuditSerif");
  const widths = (info: FontInfo) =>
    `[${Array.from({ length: 224 }, (_, i) => {
      const ch = String.fromCharCode(32 + i);
      const g = info.glyphs[ch];
      return g && 32 + i <= 0xff ? g.advance : 0;
    }).join(" ")}]`;
  const descriptor = (info: FontInfo, file: string, ref: number) =>
    `<< /Type /FontDescriptor /FontName /${info.postscript} /Flags 32 /FontBBox [${info.bbox.join(" ")}] /ItalicAngle 0 ` +
    `/Ascent ${info.ascent} /Descent ${info.descent} /CapHeight 700 /StemV 80 /${file} ${ref} 0 R >>`;
  const ttf = fontFile("AuditSans.ttf");
  set(F1, [`<< /Type /Font /Subtype /TrueType /BaseFont /${sans.postscript} /FirstChar 32 /LastChar 255 /Widths ${widths(sans)} /Encoding /WinAnsiEncoding /FontDescriptor ${F1D} 0 R >>`]);
  set(F1D, [descriptor(sans, "FontFile2", F1F)]);
  set(F1F, streamObject(`/Filter /FlateDecode /Length1 ${ttf.length}`, flate(ttf)));
  const cff = fontFile("AuditSerif.cff");
  set(F2, [`<< /Type /Font /Subtype /Type1 /BaseFont /${serif.postscript} /FirstChar 32 /LastChar 255 /Widths ${widths(serif)} /Encoding /WinAnsiEncoding /FontDescriptor ${F2D} 0 R >>`]);
  set(F2D, [descriptor(serif, "FontFile3", F2F)]);
  set(F2F, streamObject("/Subtype /Type1C /Filter /FlateDecode", flate(cff)));
  const byGid = Object.entries(sans.glyphs).sort((a, b2) => a[1].gid - b2[1].gid);
  const maxGid = byGid[byGid.length - 1]![1].gid;
  const adv = new Map(byGid.map(([, g]) => [g.gid, g.advance]));
  set(F3, [`<< /Type /Font /Subtype /Type0 /BaseFont /${sans.postscript} /Encoding /Identity-H /DescendantFonts [${F3C} 0 R] /ToUnicode ${F3U} 0 R >>`]);
  set(F3C, [
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${sans.postscript} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
      `/FontDescriptor ${F3D} 0 R /DW 1000 /W [1 [${Array.from({ length: maxGid }, (_, i) => adv.get(i + 1) ?? 0).join(" ")}]] /CIDToGIDMap /Identity >>`,
  ]);
  set(F3D, [descriptor(sans, "FontFile2", F3F)]);
  set(F3F, streamObject(`/Filter /FlateDecode /Length1 ${ttf.length}`, flate(ttf)));
  const bf = byGid.map(([ch, g]) => `<${g.gid.toString(16).padStart(4, "0")}> <${ch.charCodeAt(0).toString(16).padStart(4, "0")}>`);
  const blocks: string[] = [];
  for (let i = 0; i < bf.length; i += 100) blocks.push(`${Math.min(100, bf.length - i)} beginbfchar\n${bf.slice(i, i + 100).join("\n")}\nendbfchar`);
  const cmap =
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n" +
    "/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n" +
    `${blocks.join("\n")}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
  set(F3U, streamObject("/Filter /FlateDecode", flate(b(cmap))));
  return { F1, F2, F3 };
}

/** composeDocument が組むページ：大きさと、内容のストリームの演算子 */
export interface PageSpec {
  readonly width: number;
  readonly height: number;
  readonly ops: string[];
}

/** composeDocument に、ほかのオブジェクト（注釈・記入欄など）を足す。fonts は F1〜F3 の番号、pages はページの番号 */
export interface Extra {
  (ctx: { alloc: () => number; set: (n: number, parts: Part[]) => void; fonts: { F1: number; F2: number; F3: number }; pages: readonly number[] }): {
    /** カタログに足す項目（例：/AcroForm << … >>） */
    readonly catalog?: string;
    /** ページごとに、ページの辞書に足す項目（例：/Annots [ … ]） */
    readonly page?: readonly string[];
  };
}

/** ページを並べ、監査役のフォント（F1・F2・F3）を資源に持つ文書を書く。内容のストリームは Flate（§7.4.4） */
export function composeDocument(pages: readonly PageSpec[], lines: LineSpec[], extra?: Extra): Doc {
  const objs: Part[][] = [];
  const alloc = () => objs.push([]);
  const set = (n: number, parts: Part[]) => (objs[n - 1] = parts);
  const CATALOG = alloc();
  const PAGES = alloc();
  const pageNums = pages.map(() => alloc());
  const contentNums = pages.map(() => alloc());
  const fonts = fontObjects(alloc, set);
  const { F1, F2, F3 } = fonts;
  const more = extra?.({ alloc, set, fonts, pages: pageNums }) ?? {};
  set(CATALOG, [`<< /Type /Catalog /Pages ${PAGES} 0 R${more.catalog ? ` ${more.catalog}` : ""} >>`]);
  set(PAGES, [`<< /Type /Pages /Kids [${pageNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>`]);
  const res = `/Resources << /Font << /F1 ${F1} 0 R /F2 ${F2} 0 R /F3 ${F3} 0 R >> >>`;
  pages.forEach((p, i) => {
    const entries = more.page?.[i];
    set(pageNums[i]!, [`<< /Type /Page /Parent ${PAGES} 0 R /MediaBox [0 0 ${p.width} ${p.height}] ${res} /Contents ${contentNums[i]} 0 R${entries ? ` ${entries}` : ""} >>`]);
    set(contentNums[i]!, streamObject("/Filter /FlateDecode", flate(b(p.ops.join("\n") + "\n"))));
  });
  return {
    data: writePdf(objs, "1.7"),
    lines,
    crop: pages.map((p) => [0, 0, p.width, p.height] as const),
    rotate: pages.map(() => 0),
  };
}

/**
 * 監査用の文書（4ページ）。
 * 1：手紙（中央寄せの題・右寄せの日付・段落・色・線で描く字・字間・語間・水平の倍率・上付き・2つの書体の混じる行・表・画像・
 *    フォーム XObject・注釈・半透明の重なり・切り抜き）
 * 2：和文（Identity-H）の書類（題・日付・宛名・段落・表）
 * 3：回転（/Rotate 90）と、MediaBox より小さい CropBox
 * 4：2段組み
 */
export function auditDocument(): Doc {
  const lines: LineSpec[] = [];
  const W = 420;
  const H = 595;
  const L = 48;
  const R = W - 48;
  const pages: string[][] = [[], [], [], []];
  const add = (page: number, ops: string) => pages[page]!.push(ops);
  const r = rng(20261207);

  // ---- 1ページ：手紙 ----
  const title: LineSpec = { key: "title", page: 0, runs: [{ font: "F1", text: "Quarterly Statement" }], size: 18, align: "center", ax: W / 2, y: 540, frame: [L, R] };
  const subtitle: LineSpec = { key: "subtitle", page: 0, runs: [{ font: "F1", text: "Audit copy for review" }], size: 11, align: "center", ax: W / 2, y: 522, frame: [L, R] };
  const date: LineSpec = { key: "date", page: 0, runs: [{ font: "F1", text: "7 December 2026" }], size: 10, align: "right", ax: R, y: 500, frame: [L, R] };
  const ref: LineSpec = { key: "ref", page: 0, runs: [{ font: "F1", text: "Ref. 2026-0412" }], size: 10, align: "right", ax: R, y: 487, frame: [L, R] };
  lines.push(title, subtitle, date, ref);
  add(0, "0.4 w 0 0 0 RG 48 532 m 372 532 l S");
  add(0, paragraphOps([title], "Tm", 0));
  add(0, paragraphOps([subtitle], "Tm", 0));
  add(0, paragraphOps([date, ref], "Td", 13));

  // 段落1：' で行を送る（TL）、字間と語間あり
  const p1Size = 10.5;
  const p1Lead = 15;
  const p1Extra = { Tc: 0.15, Tw: 0.6 };
  // 段落1と2には、入れ替わった字の誤り（auhtor・invioces）を置く：直す監査で、同じ幅のまま正しい語に直す
  const p1 = breakWords(LOREM.replace("author", "auhtor"), "F1", p1Size, R - L, p1Extra).map(
    (t, i): LineSpec => ({ key: `p1-${i}`, page: 0, runs: [{ font: "F1", text: t }], size: p1Size, align: "left", ax: L, y: 460 - i * p1Lead, frame: [L, R], paragraph: "p1", ...p1Extra }),
  );
  lines.push(...p1);
  // 黄色の下地（2行目の最初の語の下）
  const hl = linePositions(p1[1]!);
  const firstWordEnd = hl.findIndex((p) => p.ch === " ");
  add(0, `1 0.95 0.4 rg ${num(hl[0]!.x - 1)} ${num(p1[1]!.y - 3)} ${num(hl[firstWordEnd]!.x - hl[0]!.x + 2)} ${num(p1Size + 3)} re f`);
  add(0, paragraphOps(p1, "quote", p1Lead));

  // 段落2：Td で行を送る、水平の倍率 90%
  const p2Top = 460 - p1.length * p1Lead - 12;
  const p2Extra = { Tz: 90 };
  const p2 = breakWords(LOREM2.replace("invoices", "invioces"), "F1", p1Size, R - L, p2Extra).map(
    (t, i): LineSpec => ({ key: `p2-${i}`, page: 0, runs: [{ font: "F1", text: t }], size: p1Size, align: "left", ax: L, y: p2Top - i * p1Lead, frame: [L, R], paragraph: "p2", ...p2Extra }),
  );
  lines.push(...p2);
  add(0, paragraphOps(p2, "Td", p1Lead));

  // 色の行・線で描く行・2つの書体の混じる行・上付き
  let y = p2Top - p2.length * p1Lead - 14;
  const red: LineSpec = { key: "red", page: 0, runs: [{ font: "F1", text: "Overdue balance: please settle promptly", color: [0.75, 0.05, 0.1] }], size: 11, align: "left", ax: L, y, frame: [L, R] };
  y -= 18;
  const outline: LineSpec = { key: "outline", page: 0, runs: [{ font: "F1", text: "DRAFT NOTICE", color: [0.1, 0.2, 0.6] }], size: 16, align: "left", ax: L, y, frame: [L, R], mode: 1, lineWidth: 0.6 };
  y -= 18;
  const mixed: LineSpec = {
    key: "mixed",
    page: 0,
    runs: [
      { font: "F1", text: "Signed by " },
      { font: "F2", text: "the Treasurer" },
      { font: "F1", text: " on behalf of the board" },
    ],
    size: 10.5,
    align: "left",
    ax: L,
    y,
    frame: [L, R],
  };
  y -= 16;
  const sup: LineSpec = { key: "sup", page: 0, runs: [{ font: "F1", text: "Raised note 3" }], size: 7, align: "left", ax: L, y, frame: [L, R], rise: 3 };
  lines.push(red, outline, mixed, sup);
  add(0, paragraphOps([red], "Tm", 0));
  add(0, paragraphOps([outline], "Tm", 0));
  add(0, paragraphOps([mixed], "Tm", 0));
  add(0, paragraphOps([sup], "Tm", 0));

  // 表：罫線と、右寄せの金額
  const tableTop = y - 10;
  const cols = [L, 230, 300, R];
  const rows = [
    ["Item", "Qty", "Amount"],
    ["Consulting", "12", "4,800.00"],
    ["Travel", "3", "1,260.50"],
    ["Total", "", "6,060.50"],
  ];
  const rowH = 16;
  const grid: string[] = ["0.5 w 0.3 0.3 0.3 RG"];
  for (let i = 0; i <= rows.length; i++) grid.push(`${cols[0]} ${num(tableTop - i * rowH)} m ${cols[3]} ${num(tableTop - i * rowH)} l S`);
  for (const c of cols) grid.push(`${c} ${num(tableTop)} m ${c} ${num(tableTop - rows.length * rowH)} l S`);
  add(0, grid.join("\n"));
  rows.forEach((row, i) => {
    const by = tableTop - i * rowH - 11.5;
    const cells: LineSpec[] = [
      { key: `cell-${i}-0`, page: 0, runs: [{ font: "F1", text: row[0]! }], size: 9.5, align: "left", ax: cols[0]! + 4, y: by, frame: [cols[0]!, cols[1]!] },
      { key: `cell-${i}-1`, page: 0, runs: [{ font: "F1", text: row[1]! }], size: 9.5, align: "right", ax: cols[2]! - 4, y: by, frame: [cols[1]!, cols[2]!] },
      { key: `cell-${i}-2`, page: 0, runs: [{ font: "F1", text: row[2]! }], size: 9.5, align: "right", ax: cols[3]! - 4, y: by, frame: [cols[2]!, cols[3]!] },
    ].filter((c) => c.runs[0]!.text !== "");
    lines.push(...cells);
    for (const c of cells) add(0, paragraphOps([c], "Tm", 0));
  });
  const below = tableTop - rows.length * rowH;

  // 画像（決まった種の模様）・フォーム XObject（印）・半透明の重なり・切り抜いた字
  add(0, `q 60 0 0 45 ${L} ${num(below - 62)} cm /Im1 Do Q`);
  add(0, `q 1 0 0 1 ${R - 120} ${num(below - 64)} cm /Fm1 Do Q`);
  add(0, `q /GS1 gs 0.1 0.3 0.9 rg ${L + 70} ${num(below - 40)} 150 26 re f Q`);
  const clipped: LineSpec = { key: "clipped", page: 0, runs: [{ font: "F1", text: "Partially hidden caption" }], size: 12, align: "left", ax: L + 70, y: below - 58, frame: [L, R] };
  add(0, `q ${L + 70} ${num(below - 62)} 70 20 re W n\n${paragraphOps([clipped], "Tm", 0)}\nQ`);

  // ---- 2ページ：和文 ----
  const jt: LineSpec = { key: "ja-title", page: 1, runs: [{ font: "F3", text: "御見積書" }], size: 16, align: "center", ax: W / 2, y: 540, frame: [L, R] };
  // 日付の数字も F3（AuditSans の数字）で書く：Identity-H の行の中で数字を直す監査に使う
  const jd: LineSpec = { key: "ja-date", page: 1, runs: [{ font: "F3", text: "2026年12月7日" }], size: 10, align: "right", ax: R, y: 512, frame: [L, R] };
  const jto: LineSpec = { key: "ja-to", page: 1, runs: [{ font: "F3", text: "東京都 株式会社 御中".replace(/ /g, "　") }], size: 11, align: "left", ax: L, y: 490, frame: [L, R] };
  lines.push(jt, jd, jto);
  add(1, paragraphOps([jt], "Tm", 0));
  add(1, paragraphOps([jd], "Tm", 0));
  add(1, paragraphOps([jto], "Tm", 0));
  const jSize = 10.5;
  const jLead = 17;
  const jp = breakChars(JA, jSize, R - L).map(
    (t, i): LineSpec => ({ key: `ja-p1-${i}`, page: 1, runs: [{ font: "F3", text: t }], size: jSize, align: "left", ax: L, y: 462 - i * jLead, frame: [L, R], paragraph: "ja-p1" }),
  );
  lines.push(...jp);
  add(1, paragraphOps(jp, "Td", jLead));
  const jp2Top = 462 - jp.length * jLead - 10;
  const jp2 = breakChars(JA2, jSize, R - L).map(
    (t, i): LineSpec => ({ key: `ja-p2-${i}`, page: 1, runs: [{ font: "F3", text: t }], size: jSize, align: "left", ax: L, y: jp2Top - i * jLead, frame: [L, R], paragraph: "ja-p2" }),
  );
  lines.push(...jp2);
  add(1, paragraphOps(jp2, "Tm", jLead));
  // 和文の表（欄の字は F3、金額は F1）
  const jtTop = jp2Top - jp2.length * jLead - 12;
  const jrows = [
    ["内容", "数量", "金額"],
    ["監査", "2", "120,000"],
    ["編集", "5", "75,500"],
  ];
  const jgrid: string[] = ["0.6 w 0 0 0 RG"];
  for (let i = 0; i <= jrows.length; i++) jgrid.push(`${cols[0]} ${num(jtTop - i * 18)} m ${cols[3]} ${num(jtTop - i * 18)} l S`);
  for (const c of cols) jgrid.push(`${c} ${num(jtTop)} m ${c} ${num(jtTop - jrows.length * 18)} l S`);
  add(1, jgrid.join("\n"));
  jrows.forEach((row, i) => {
    const by = jtTop - i * 18 - 13;
    const cells: LineSpec[] = [
      { key: `ja-cell-${i}-0`, page: 1, runs: [{ font: "F3", text: row[0]! }], size: 10, align: "left", ax: cols[0]! + 4, y: by, frame: [cols[0]!, cols[1]!] },
      { key: `ja-cell-${i}-1`, page: 1, runs: [{ font: i === 0 ? "F3" : "F1", text: row[1]! }], size: 10, align: "right", ax: cols[2]! - 4, y: by, frame: [cols[1]!, cols[2]!] },
      { key: `ja-cell-${i}-2`, page: 1, runs: [{ font: i === 0 ? "F3" : "F1", text: row[2]! }], size: 10, align: "right", ax: cols[3]! - 4, y: by, frame: [cols[2]!, cols[3]!] },
    ];
    lines.push(...cells);
    for (const c of cells) add(1, paragraphOps([c], "Tm", 0));
  });

  // ---- 3ページ：回転と CropBox（描画の同一だけを見る） ----
  add(2, "0.9 0.9 0.95 rg 30 30 360 535 re f 0 0.5 0 RG 2 w 40 40 340 515 re S");
  const rot: LineSpec = { key: "rot", page: 2, runs: [{ font: "F1", text: "Rotated page with a crop box" }], size: 14, align: "left", ax: 60, y: 500, frame: [40, 380] };
  const rot2: LineSpec = { key: "rot2", page: 2, runs: [{ font: "F3", text: "回転したページ" }], size: 14, align: "left", ax: 60, y: 470, frame: [40, 380] };
  lines.push(rot, rot2);
  add(2, paragraphOps([rot], "Tm", 0));
  add(2, paragraphOps([rot2], "Tm", 0));

  // ---- 4ページ：2段組み ----
  const colW = (R - L - 20) / 2;
  const left = breakWords(LOREM, "F1", 9.5, colW).map(
    (t, i): LineSpec => ({ key: `col1-${i}`, page: 3, runs: [{ font: "F1", text: t }], size: 9.5, align: "left", ax: L, y: 540 - i * 13, frame: [L, L + colW], paragraph: "col1" }),
  );
  const right = breakWords(LOREM2 + " " + LOREM2, "F2", 9.5, colW).map(
    (t, i): LineSpec => ({ key: `col2-${i}`, page: 3, runs: [{ font: "F2", text: t }], size: 9.5, align: "left", ax: L + colW + 20, y: 540 - i * 13, frame: [L + colW + 20, R], paragraph: "col2" }),
  );
  lines.push(...left, ...right);
  add(3, paragraphOps(left, "Td", 13));
  add(3, paragraphOps(right, "Td", 13));
  add(3, `0.5 w 0 0 0 RG ${num(L + colW + 10)} 550 m ${num(L + colW + 10)} ${num(540 - Math.max(left.length, right.length) * 13)} l S`);

  // ---- オブジェクト ----
  const objs: Part[][] = [];
  const alloc = () => objs.push([]);
  const set = (n: number, parts: Part[]) => (objs[n - 1] = parts);
  const CATALOG = alloc();
  const PAGES = alloc();
  const pageNums = pages.map(() => alloc());
  const contentNums = pages.map(() => alloc());
  const { F1, F2, F3 } = fontObjects(alloc, set);
  const IM1 = alloc(), FM1 = alloc(), GS1 = alloc(), ANN1 = alloc(), ANN1AP = alloc(), ANN2 = alloc();

  set(CATALOG, [`<< /Type /Catalog /Pages ${PAGES} 0 R >>`]);
  set(PAGES, [`<< /Type /Pages /Kids [${pageNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>`]);
  const res = `/Resources << /Font << /F1 ${F1} 0 R /F2 ${F2} 0 R /F3 ${F3} 0 R >> /XObject << /Im1 ${IM1} 0 R /Fm1 ${FM1} 0 R >> /ExtGState << /GS1 ${GS1} 0 R >> >>`;
  const crop: [number, number, number, number][] = [];
  const rotate: number[] = [];
  pages.forEach((_, i) => {
    let extra = "";
    let c: [number, number, number, number] = [0, 0, W, H];
    let rot = 0;
    if (i === 0) extra = `/Annots [${ANN1} 0 R ${ANN2} 0 R]`;
    if (i === 2) {
      c = [20, 20, 400, 575];
      rot = 90;
      extra = `/CropBox [20 20 400 575] /Rotate 90`;
    }
    crop.push(c);
    rotate.push(rot);
    set(pageNums[i]!, [`<< /Type /Page /Parent ${PAGES} 0 R /MediaBox [0 0 ${W} ${H}] ${extra} ${res} /Contents ${contentNums[i]} 0 R >>`]);
  });
  pages.forEach((ops, i) => {
    const data = b(ops.join("\n") + "\n");
    // 1ページは圧縮しない、ほかは Flate（§7.4.4）
    set(contentNums[i]!, i === 0 ? streamObject("", data) : streamObject("/Filter /FlateDecode", flate(data)));
  });

  // 画像：40×30 の RGB（§8.9.5）
  const img = new Uint8Array(40 * 30 * 3);
  for (let i = 0; i < 40 * 30; i++) {
    const x = i % 40;
    const yy = Math.floor(i / 40);
    img[i * 3] = (x * 6 + Math.floor(r() * 20)) & 0xff;
    img[i * 3 + 1] = (yy * 8 + Math.floor(r() * 20)) & 0xff;
    img[i * 3 + 2] = ((x ^ yy) * 9) & 0xff;
  }
  set(IM1, streamObject("/Type /XObject /Subtype /Image /Width 40 /Height 30 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode", flate(img)));
  // フォーム XObject：印（§8.10）
  const stamp = b(
    "0.8 0.1 0.1 RG 1.5 w 4 4 112 42 re S\n" +
      "BT /F1 14 Tf 0.8 0.1 0.1 rg 1 0 0 1 14 20 Tm (" +
      "APPROVED" +
      ") Tj ET\n",
  );
  set(FM1, streamObject(`/Type /XObject /Subtype /Form /BBox [0 0 120 50] /Resources << /Font << /F1 ${F1} 0 R >> >>`, stamp));
  set(GS1, ["<< /Type /ExtGState /ca 0.35 /CA 0.35 >>"]);
  // 注釈：外観ストリームのある四角（§12.5.6.8）とリンク（枠なし）
  set(ANN1, [`<< /Type /Annot /Subtype /Square /Rect [300 40 372 80] /C [0 0.6 0] /Border [0 0 2] /F 4 /AP << /N ${ANN1AP} 0 R >> >>`]);
  set(ANN1AP, streamObject("/Type /XObject /Subtype /Form /BBox [0 0 72 40]", b("0 0.6 0 RG 2 w 1 1 70 38 re S\n")));
  set(ANN2, [`<< /Type /Annot /Subtype /Link /Rect [48 300 200 320] /Border [0 0 0] /F 4 /A << /S /URI /URI (https://example.org/audit) >> >>`]);

  return { data: writePdf(objs, "1.7"), lines, crop, rotate };
}

/**
 * 段落の文字列を text に変えたときの自然な組み（監査役のモデル。元の段落もこの組み方で作った）：元と同じ書体・大きさ・
 * 字間・語間・倍率・左の端・行送りで、段落の幅に収まるだけ語を並べる。
 * 段落の幅はファイルには書かれていないが、元の行の分け方から範囲が決まる：いちばん長い行の幅以上、ある行に次の行の
 * 最初の語を足した幅未満（足した語が収まるなら、元の組みはその語をその行に置いたはず）。上の端は、行の終わりの字間・
 * 空白の測り方の差の分（0.3pt）だけ狭めて見る。その範囲のどの幅でも同じ組みになることを確かめ、ならなければ例外に
 * する（期待値が決まらない場面は、監査に使わない）。
 */
export function reflow(paragraph: readonly LineSpec[], text: string): LineSpec[] {
  const first = paragraph[0]!;
  if (paragraph.length < 2) throw new Error("段落の幅を行の分け方から決めるため、2行以上の段落だけ");
  if (paragraph.some((l) => l.runs.length !== 1 || l.runs[0]!.font !== first.runs[0]!.font || l.align !== "left")) throw new Error("1つの書体の左寄せの段落だけ");
  const font = first.runs[0]!.font;
  const extra = { Tc: first.Tc, Tw: first.Tw, Tz: first.Tz };
  const width = (t: string) => lineWidth({ runs: [{ font, text: t }], size: first.size, ...extra });
  const lower = Math.max(...paragraph.map((l) => width(lineText(l))));
  let upper = Infinity;
  for (let i = 0; i + 1 < paragraph.length; i++) upper = Math.min(upper, width(`${lineText(paragraph[i]!)} ${lineText(paragraph[i + 1]!).split(" ")[0]}`));
  upper -= 0.3;
  if (!(upper > lower)) throw new Error(`段落の幅の範囲（${lower.toFixed(2)}〜${(upper + 0.3).toFixed(2)}）が狭すぎる：期待値が決まらない`);
  const seen = new Set<string>();
  let lines: string[] = [];
  for (let i = 0; i <= 32; i++) {
    lines = breakWords(text, font, first.size, lower + ((upper - lower) * i) / 32, extra);
    seen.add(JSON.stringify(lines));
  }
  if (seen.size !== 1) throw new Error(`段落の幅（${lower.toFixed(2)}〜${upper.toFixed(2)}）によって組みが変わる：期待値が決まらない`);
  const lead = first.y - paragraph[1]!.y;
  return lines.map((t, i): LineSpec => ({ ...first, key: `${first.paragraph ?? first.key}-${i}`, runs: [{ ...first.runs[0]!, text: t }], y: first.y - i * lead }));
}
