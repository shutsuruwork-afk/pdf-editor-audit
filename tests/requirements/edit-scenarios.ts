// 条件1・2（requirements.md 1-3・2-1〜2-5）の監査の場面と、検査の手順。
// 場面ごとに、監査役の文書（tests/lib/docs.ts）の1か所を、画面と同じ入口（PageEditor.edit）で直して保存し、
//   1-3 直した行（段落を組み直す場面は段落）の帯の外の描画が、5つの描画系のどれでも元と同一
//   2-1 直した行を MuPDF・poppler・pdf.js で読むと、期待する文字列
//   2-2 直した行の字は、元の字と同じフォント・大きさ・色・描き方・ベースライン（MuPDF の trace）
//   2-3 字形は、そのフォントのその字の字形（字形の名前）。フォントのプログラムは元のものだけ（qpdf で読む）
//   2-4・2-5 字の位置が、監査役のモデル（§9.4.4 と、寄せ・自然な組み）と 0.01pt 以内で同じ
// を確かめる。期待する結果は、監査役のモデル（直した文字列で作り直した文書）から作る：「作者が初めからこう書いていたら」
// の組みが、自然に直った姿（条件2）。モデルで結果が決まらない場面は使わない（docs.ts の reflow が確かめる）。
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { auditDocument, fontInfo, FONT_FAMILY, lineBox, linePositions, lineText, reflow, type Doc, type LineSpec } from "../lib/docs";
import { editLine, openForEdit } from "../lib/editing";
import { qpdfDocument, reachable } from "../lib/qpdf";
import { difference, pixelBox, RENDERERS, renderBytes, type PixelBox, type Raster, type Renderer } from "../lib/render";
import { mupdfGlyphs, pdfjsText, popplerText, squash, type TracedGlyph } from "../lib/trace";
import { fixedRandom, hex, latin1Hex } from "../lib/util";

export interface Scenario {
  readonly name: string;
  /** 直す行（docs.ts の行の key） */
  readonly line: string;
  readonly change: { readonly find: string; readonly replacement: string } | { readonly at: number; readonly insert: string };
  /** 段落を組み直す場面（期待する組みは docs.ts の reflow から） */
  readonly paragraph?: boolean;
}

export const SCENARIOS: readonly Scenario[] = [
  { name: "中央寄せの題の語を短い語に", line: "title", change: { find: "Quarterly", replacement: "Annual" } },
  { name: "中央寄せの題の終わりに1字", line: "title", change: { at: 19, insert: "s" } },
  { name: "中央寄せの副題の語を長い語に", line: "subtitle", change: { find: "review", replacement: "approval" } },
  { name: "右寄せの日付の初めに1字", line: "date", change: { at: 0, insert: "1" } },
  { name: "右寄せの番号の終わりに1字", line: "ref", change: { at: 14, insert: "5" } },
  { name: "色の付いた行の語を短く", line: "red", change: { find: "settle", replacement: "pay" } },
  { name: "線で描く字（Tr 1）の語を替える", line: "outline", change: { find: "DRAFT", replacement: "FINAL" } },
  { name: "2つの書体が混じる行の、CFF（Type1C）の語を替える", line: "mixed", change: { find: "Treasurer", replacement: "Secretary" } },
  { name: "持ち上げた行（Ts）の語を替える", line: "sup", change: { find: "note", replacement: "remark" } },
  { name: "表の右寄せの金額の数字を替える", line: "cell-1-2", change: { find: "4,800.00", replacement: "4,900.00" } },
  { name: "表の右寄せの数を短く", line: "cell-1-1", change: { find: "12", replacement: "9" } },
  { name: "表の左寄せの語を替える", line: "cell-1-0", change: { find: "Consulting", replacement: "Advisory" } },
  { name: "段落の中の入れ替わった字を直す（字間・語間のある行）", line: "p1-1", change: { find: "auhtor", replacement: "author" } },
  { name: "段落の中の入れ替わった字を直す（水平の倍率 90%）", line: "p2-1", change: { find: "invioces", replacement: "invoices" } },
  { name: "和文（Identity-H）の段落の語を同じ字数で替える", line: "ja-p1-0", change: { find: "見積", replacement: "請求" } },
  { name: "和文の中央寄せの題の字を替える", line: "ja-title", change: { find: "見積", replacement: "請求" } },
  { name: "和文の右寄せの日付の日に1字", line: "ja-date", change: { at: 8, insert: "1" } },
  { name: "和文の宛名の語を短く", line: "ja-to", change: { find: "御中", replacement: "様" } },
  { name: "和文の表の欄の語を替える", line: "ja-cell-1-0", change: { find: "監査", replacement: "編集" } },
  { name: "段落の語を消して組み直す", line: "p1-0", change: { find: "exactly ", replacement: "" }, paragraph: true },
  { name: "2段組みの左の段の途中の語を消す", line: "col1-4", change: { find: "typed ", replacement: "" }, paragraph: true },
  { name: "2段組みの左の段の終わりの語を消す（右の段は別の書体の別の文章）", line: "col1-8", change: { find: "itself requires ", replacement: "" }, paragraph: true },
];

/** 監査の解像度（dpi） */
export const DPI = 100;
/** 比べない帯を、外へ広げる画素数（字の縁のにじみ） */
const MARGIN = 2;

let base: { doc: Doc; renders: Map<Renderer, Promise<Raster[]>>; fonts: Set<string> } | null = null;
/** 元の文書と、その描画（描画系ごとに一度だけ） */
export function original() {
  if (!base) base = { doc: auditDocument(), renders: new Map(), fonts: new Set() };
  return base;
}
export function originalRender(r: Renderer): Promise<Raster[]> {
  const o = original();
  let pages = o.renders.get(r);
  if (!pages) o.renders.set(r, (pages = renderBytes(r, o.doc.data, DPI)));
  return pages;
}

/** 文書のフォントのプログラム（FontFile・FontFile2・FontFile3 の展開したバイト列の16進）。trailer から辿れるものだけ */
export function fontPrograms(data: Uint8Array): Set<string> {
  const dir = mkdtempSync(join(tmpdir(), "audit-fonts-"));
  try {
    const file = join(dir, "in.pdf");
    writeFileSync(file, data);
    const { objects, trailer } = qpdfDocument(file);
    const live = reachable(objects, trailer);
    const out = new Set<string>();
    for (const [id, entry] of objects) {
      if (!live.has(id) || !("value" in entry)) continue;
      const v = entry.value;
      if (!v || typeof v !== "object" || !("dict" in v)) continue;
      const d = v.dict;
      if (JSON.stringify(d[latin1Hex("Type")]) !== JSON.stringify({ name: latin1Hex("FontDescriptor") })) continue;
      for (const key of ["FontFile", "FontFile2", "FontFile3"]) {
        const ref = d[latin1Hex(key)];
        if (!ref || typeof ref !== "object" || !("ref" in ref)) continue;
        const s = objects.get(`${ref.ref[0]} ${ref.ref[1]}`);
        if (s && "stream" in s && s.stream.data) out.add(hex(s.stream.data));
      }
    }
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface Outcome {
  readonly scenario: Scenario;
  /** 元の行・期待する行（直した行・組み直した段落の行） */
  readonly before: readonly LineSpec[];
  readonly expected: readonly LineSpec[];
  readonly page: number;
  readonly saved: Uint8Array;
  /** core の答え（失敗の手がかりに出す） */
  readonly result: string;
}

/** 場面の期待する行を作り、直して保存する */
export async function perform(s: Scenario): Promise<Outcome> {
  const { doc: d } = original();
  const spec = d.lines.find((l) => l.key === s.line);
  if (!spec) throw new Error(`行 ${s.line} がない`);
  const text = lineText(spec);
  let before: LineSpec[];
  let expected: LineSpec[];
  const apply = (t: string) => ("at" in s.change ? t.slice(0, s.change.at) + s.change.insert + t.slice(s.change.at) : t.replace(s.change.find, s.change.replacement));
  if (s.paragraph) {
    before = d.lines.filter((l) => l.page === spec.page && l.paragraph === spec.paragraph);
    const joined = before.map(lineText).join(" ");
    const offset = before.slice(0, before.indexOf(spec)).reduce((n, l) => n + lineText(l).length + 1, 0);
    const at = "at" in s.change ? offset + s.change.at : offset + text.indexOf(s.change.find);
    const newText = "at" in s.change ? joined.slice(0, at) + s.change.insert + joined.slice(at) : joined.slice(0, at) + s.change.replacement + joined.slice(at + s.change.find.length);
    expected = reflow(before, newText);
    if (expected.length !== before.length) throw new Error("行の数が変わる場面は、まだ使わない（後ろを送る監査は別に作る）");
  } else {
    // 直すのは1つの書体のまとまり（run）の中だけ。run の境目に入れる字は、前の run に入る
    const at = "at" in s.change ? s.change.at : text.indexOf(s.change.find);
    const end = "at" in s.change ? at : at + s.change.find.length;
    const insert = "at" in s.change ? s.change.insert : s.change.replacement;
    let offset = 0;
    let done = false;
    const runs = spec.runs.map((r) => {
      const start = offset;
      offset += r.text.length;
      if (done || at < start || end > start + r.text.length) return r;
      done = true;
      return { ...r, text: r.text.slice(0, at - start) + insert + r.text.slice(end - start) };
    });
    if (!done) throw new Error("直す範囲が1つの run に収まらない");
    before = [spec];
    expected = [{ ...spec, runs }];
    if (lineText(expected[0]!) !== apply(text)) throw new Error(`期待する行の作り方の誤り: ${lineText(expected[0]!)}`);
  }
  const { doc, editor } = await openForEdit(d.data);
  const r = editLine(editor, spec.page, text, "at" in s.change ? { at: s.change.at, insert: s.change.insert } : { find: s.change.find, replacement: s.change.replacement });
  const result = JSON.stringify({ changed: r.changed, rejected: r.rejected, added: r.added, sent: r.sent, held: r.held, overlap: r.overlap, refused: r.refused });
  return { scenario: s, before, expected, page: spec.page, saved: doc.save({ randomBytes: fixedRandom(41) }), result };
}

/** 1-3：直した行の帯（欄の幅 × 行の字の上下）の外が、描画系 r で元と同一 */
export async function checkUnchanged(o: Outcome, r: Renderer): Promise<void> {
  const { doc: d } = original();
  const before = await originalRender(r);
  const after = await renderBytes(r, o.saved, DPI);
  expect(after.length, `${r.name}：ページの数`).toBe(before.length);
  const except: PixelBox[] = [];
  const lines = [...o.before, ...o.expected];
  for (const l of lines) {
    const [, y0, , y1] = lineBox(l);
    except.push(pixelBox([l.frame[0], y0, l.frame[1], y1], d.crop[o.page]!, DPI, MARGIN));
  }
  before.forEach((page, i) => {
    const diff = difference(page, after[i]!, i === o.page ? except : []);
    expect(diff.pixels, `${r.name}：${i + 1} ページの、直した行の外で ${diff.pixels} 画素が違う（画素の範囲 ${diff.box?.join(",")}、core の答え ${o.result}）`).toBe(0);
  });
}

/** 行のベースラインの上の字（MuPDF の trace） */
function glyphsOn(all: readonly TracedGlyph[], l: LineSpec): TracedGlyph[] {
  const y = l.y + (l.rise ?? 0);
  return all.filter((g) => Math.abs(g.y - y) < 0.05 && g.x >= l.frame[0] - 1 && g.x <= l.frame[1] + 1).sort((a, b) => a.x - b.x);
}

/** 2-1：直した行を、独立した3つの実装で読むと期待する文字列 */
export function checkText(o: Outcome): void {
  const { doc: d } = original();
  const page = o.page + 1;
  const height = d.crop[o.page]![3];
  const traced = mupdfGlyphs(o.saved, page);
  const items = pdfjsText(o.saved)[o.page]!;
  for (const l of o.expected) {
    const want = lineText(l);
    expect(squash(glyphsOn(traced, l).map((g) => g.unicode).join("")), `MuPDF が読む ${l.key} の行（core の答え ${o.result}）`).toBe(squash(want));
    const [, y0, , y1] = lineBox(l);
    expect(popplerText(o.saved, page, [l.frame[0], y0, l.frame[1], y1], height).replace(/\s+/g, ""), `poppler が読む ${l.key} の行`).toBe(want.replace(/\s+/g, ""));
    const y = l.y + (l.rise ?? 0);
    const got = items
      .filter((it) => Math.abs(it.transform[5]! - y) < 0.05 && it.transform[4]! >= l.frame[0] - 1 && it.transform[4]! <= l.frame[1] + 1)
      .sort((a, b) => a.transform[4]! - b.transform[4]!)
      .map((it) => it.str)
      .join("");
    expect(got.replace(/\s+/g, ""), `pdf.js が読む ${l.key} の行`).toBe(want.replace(/\s+/g, ""));
  }
}

/** 2-2・2-3・2-4・2-5：直した行の字ごとの書体・大きさ・色・描き方・ベースライン・字形・位置 */
export function checkGlyphs(o: Outcome): void {
  const traced = mupdfGlyphs(o.saved, o.page + 1);
  for (const l of o.expected) {
    const want = linePositions(l).filter((p) => p.ch.trim() !== "");
    const got = glyphsOn(traced, l).filter((g) => g.unicode.trim() !== "");
    expect(got.map((g) => g.unicode).join(""), `${l.key} の行の見える字（core の答え ${o.result}）`).toBe(want.map((p) => p.ch).join(""));
    const th = (l.Tz ?? 100) / 100;
    const kind = l.mode === 1 ? "stroke_text" : l.mode === 3 ? "ignore_text" : "fill_text";
    want.forEach((p, i) => {
      const g = got[i]!;
      const run = l.runs.find((r) => r.font === p.font)!;
      const info = fontInfo(FONT_FAMILY[p.font]);
      const at = `${l.key} の ${i + 1} 字目「${p.ch}」`;
      expect(g.font, `${at} のフォント（2-2）`).toMatch(new RegExp(`^([A-Z]{6}\\+)?${info.postscript}$`));
      expect(g.kind, `${at} の描き方（2-2）`).toBe(kind);
      expect(g.colorspace, `${at} の色空間（2-2）`).toBe("DeviceRGB");
      (run.color ?? [0, 0, 0]).forEach((c, k) => expect(g.color?.[k], `${at} の色（2-2）`).toBeCloseTo(c, 5));
      [l.size * th, 0, 0, l.size].forEach((v, k) => expect(g.trm[k], `${at} の大きさ（Trm、2-2）`).toBeCloseTo(v, 5));
      expect(g.y, `${at} のベースライン（2-2）`).toBeCloseTo(p.y, 2);
      expect(g.glyph, `${at} の字形（2-3）`).toBe(info.glyphs[p.ch]!.name);
      expect(Math.abs(g.x - p.x), `${at} の位置 x：期待 ${p.x.toFixed(3)}、実際 ${g.x.toFixed(3)}（2-4・2-5、${l.align} 寄せ）`).toBeLessThan(0.01);
    });
  }
}

/** 2-3：使うフォントのプログラムは、元の文書のものだけ（直す字はどれも元のフォントにある） */
export function checkFontPrograms(o: Outcome): void {
  const o0 = original();
  if (o0.fonts.size === 0) for (const f of fontPrograms(o0.doc.data)) o0.fonts.add(f);
  const after = fontPrograms(o.saved);
  const added = [...after].filter((f) => !o0.fonts.has(f));
  expect(added.length, `元にないフォントのプログラムが ${added.length} 個ある（core の答え ${o.result}）`).toBe(0);
}

export { RENDERERS };
