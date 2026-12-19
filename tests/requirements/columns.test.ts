// 段をまたいで続く段落を直す（requirements.md 1-3・2-6、2026-12-19 ユーザーの決定「次の段へ流す」）。
// 文書は監査役が書く：A4 の2段組み、AuditSerif（F2）10pt・行送り 12pt の段落を、1段目の上から順に組み、段の下の端で
// 2段目の頭へ続ける（論文の本文の形）。1段目から2段目へまたぐ段落の頭に、画面と同じ入口（PageEditor.edit）で語を入れる。
// 期待（作者が初めからこう書いていたら、の組み）：段落の文字列を docs.ts の reflow（元の行の分け方から決まる段落の幅で、
// 前から詰める）で組み、1段目に元と同じ行の数だけ（元と同じベースライン）、残りを2段目の頭から行送りで並べる。2段目の
// 段落より後ろの物は、増えた行の数 × 行送りだけ下がる。ほかは変わらない。
// 根拠：requirements.md 1-3（段落の外は元と同一、送られた物は形を保って同じ長さだけ動く）・2-6（作者の組み。字の位置は
// 0.05pt まで見込む）・1-2（取り消すと元と同一）。字は MuPDF の trace、描画は5つ（poppler・MuPDF・Ghostscript・pdf.js・
// PDFium）で、許容差なしに比べる。
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EditError } from "@pdf-editor/core";
import { tracePage, type DeviceGlyph } from "../lib/corpus";
import { breakWords, composeDocument, linePositions, lineText, paragraphOps, reflow, type LineSpec } from "../lib/docs";
import { findLine, openForEdit } from "../lib/editing";
import { prose } from "../lib/heavy";
import { difference, RENDERERS, type Raster } from "../lib/render";
import { rng } from "../lib/util";
import { runs } from "./known";

const W = 612;
const H = 792;
const COLS = [
  [54, 296],
  [316, 558],
] as const;
const TOP = 720;
const BOTTOM = 80;
const LEAD = 12;
const SIZE = 10;
/** 行送りがちょうど整数の画素（16）になる解像度 */
const DPI = 96;
const S = DPI / 72;
/** 2段目の頭で続く段落が、1段目に4行・2段目に4行になる種（下の「見本」の確かめで固める） */
const SEED = 22;

/** 段落を1段目の上から順に組み、段の下の端で2段目の頭へ続ける。2段目が半分ほど埋まったら終える */
function layout(): LineSpec[] {
  const lines: LineSpec[] = [];
  const r = rng(SEED);
  let col = 0;
  let y = TOP;
  for (let p = 0; p < 12 && col < 2; p++) {
    for (const t of breakWords(prose(r, 45 + Math.floor(r() * 30)), "F2", SIZE, COLS[0][1] - COLS[0][0])) {
      if (y < BOTTOM) (col++, (y = TOP));
      if (col > 1) break;
      const [x0, x1] = COLS[col]!;
      lines.push({ key: `p${p}-${lines.length}`, page: 0, runs: [{ font: "F2", text: t }], size: SIZE, align: "left", ax: x0, y, frame: [x0, x1], paragraph: `p${p}` });
      y -= LEAD;
    }
    y -= 6;
    if (col === 1 && y < 400) break;
  }
  return lines;
}

/** 段落ごと・段ごとに1つの BT … ET（行は Td で送る） */
function build(lines: readonly LineSpec[]): Uint8Array {
  const ops: string[] = [];
  let cur: LineSpec[] = [];
  const flush = () => (cur.length > 0 && ops.push(paragraphOps(cur, "Td", LEAD)), (cur = []));
  for (const l of lines) {
    const prev = cur[cur.length - 1];
    if (prev && (prev.paragraph !== l.paragraph || prev.ax !== l.ax)) flush();
    cur.push(l);
  }
  flush();
  return composeDocument([{ width: W, height: H, ops }], [...lines]).data;
}

interface Model {
  readonly para: readonly LineSpec[];
  /** 1段目にある段落の行の数 */
  readonly n1: number;
  readonly expected: readonly LineSpec[];
  /** 直したあとの段落の行の数 */
  readonly rows: number;
}

/** 段落の頭に add を入れたときの、作者の組み（上の説明） */
function model(lines: readonly LineSpec[], add: string): Model {
  const pid = lines.find((l) => l.ax === COLS[1][0])!.paragraph!;
  const para = lines.filter((l) => l.paragraph === pid);
  const n1 = para.filter((l) => l.ax === COLS[0][0]).length;
  // 段の幅は2つの段で同じなので、段落を1つの段に並べ直して reflow で組む（幅の範囲で組みが決まらなければ例外）
  const flat = reflow(
    para.map((l, i) => ({ ...l, ax: COLS[0][0], frame: COLS[0], y: para[0]!.y - i * LEAD })),
    `${add}${para.map(lineText).join(" ")}`,
  );
  const placed = flat.map((l, i): LineSpec => (i < n1 ? { ...l, y: para[i]!.y } : { ...l, ax: COLS[1][0], frame: COLS[1], y: TOP - (i - n1) * LEAD }));
  const delta = (flat.length - para.length) * LEAD;
  const last = lines.indexOf(para[para.length - 1]!);
  const at = lines.indexOf(para[0]!);
  const rest = lines.map((l, i) => (l.paragraph !== pid && l.ax === COLS[1][0] && i > last ? { ...l, y: l.y - delta } : l));
  return { para, n1, rows: flat.length, expected: [...rest.slice(0, at).filter((l) => l.paragraph !== pid), ...placed, ...rest.slice(at).filter((l) => l.paragraph !== pid)] };
}

const ink = (g: { unicode: string }) => g.unicode.trim() !== "";

/** MuPDF の字（空白を除く）と、モデルの字の位置（§9.4.4、linePositions）を1つずつ組にする。合わないものを返す */
function glyphDiffs(traced: readonly DeviceGlyph[], expected: readonly LineSpec[], font: string): string[] {
  const want = expected.flatMap((l) => linePositions(l)).filter((g) => g.ch.trim() !== "").map((g) => ({ ch: g.ch, x: g.x, y: H - g.y }));
  const got = traced.filter(ink);
  const used = new Set<DeviceGlyph>();
  const out: string[] = [];
  for (const w of want) {
    const g = got.find((c) => !used.has(c) && c.unicode === w.ch && Math.abs(c.x - w.x) <= 0.05 && Math.abs(c.y - w.y) <= 0.05);
    if (!g) {
      out.push(`ない：「${w.ch}」(${w.x.toFixed(2)}, ${w.y.toFixed(2)})`);
      continue;
    }
    used.add(g);
    if (g.font !== font || Math.abs(g.size - SIZE) > 0.001) out.push(`「${w.ch}」(${w.x.toFixed(2)}, ${w.y.toFixed(2)}) の書体・大きさ：${g.font} ${g.size}`);
  }
  for (const g of got) if (!used.has(g)) out.push(`余分：「${g.unicode}」(${g.x.toFixed(2)}, ${g.y.toFixed(2)})`);
  return out.slice(0, 12);
}

/** 画素の矩形（ユーザー空間の左右・ベースラインの上下から。左上が原点） */
type Box = readonly [number, number, number, number];
const band = (x0: number, x1: number, yTop: number, yBottom: number): Box => [Math.floor((x0 - 2) * S), Math.floor((H - yTop - 0.9 * SIZE) * S), Math.ceil((x1 + 2) * S), Math.ceil((H - yBottom + 0.3 * SIZE) * S)];
const inBox = (b: Box, x: number, y: number) => x >= b[0] && x < b[2] && y >= b[1] && y < b[3];

/**
 * 1-3：段落の帯（1段目・2段目）の外は元と同一。ただし2段目の、段落の帯より下（shift 画素）は、元の同じ所の shift 画素
 * 上と同一（形を保って下がる）
 */
function pixelDiffs(a: Raster, b: Raster, m: Model, shift: number): { pixels: number; box: number[] | null } {
  if (a.width !== b.width || a.height !== b.height) return { pixels: a.width * a.height, box: null };
  const p = m.para;
  const lastRow2 = TOP - (Math.max(p.length, m.rows) - m.n1 - 1) * LEAD;
  const bands = [band(COLS[0][0], COLS[0][1], p[0]!.y, p[m.n1 - 1]!.y), band(COLS[1][0], COLS[1][1], TOP, lastRow2)];
  const sentTop = bands[1]![3];
  const col2: [number, number] = [bands[1]![0], bands[1]![2]];
  let pixels = 0;
  let bx = [Infinity, Infinity, -Infinity, -Infinity];
  for (let y = 0; y < b.height; y++) {
    for (let x = 0; x < b.width; x++) {
      if (bands.some((k) => inBox(k, x, y))) continue;
      const sent = x >= col2[0] && x < col2[1] && y >= sentTop;
      const ay = sent ? y - shift : y;
      const i = (y * b.width + x) * 3;
      const j = (ay * a.width + x) * 3;
      if (a.data[j] === b.data[i] && a.data[j + 1] === b.data[i + 1] && a.data[j + 2] === b.data[i + 2]) continue;
      pixels++;
      bx = [Math.min(bx[0]!, x), Math.min(bx[1]!, y), Math.max(bx[2]!, x + 1), Math.max(bx[3]!, y + 1)];
    }
  }
  return { pixels, box: pixels > 0 ? bx : null };
}

describe("段をまたいで続く段落（requirements.md 1-3・2-6、2026-12-19 の決定）", () => {
  const lines = layout();

  it("見本：2段目の頭の段落は1段目から続き、1段目に4行・2段目に4行", () => {
    const m = model(lines, "");
    expect([m.para.length, m.n1]).toEqual([8, 4]);
    expect(m.para[m.n1 - 1]!.y - LEAD, "1段目の終わり").toBeLessThan(BOTTOM);
  });

  const cases = [
    ["行の数は変わらず、段の境の行が組み直される", "Above all, ", 0],
    ["行が1つ増え、次の段へ流して、2段目の後ろが1行下がる", "In fact, as a rule, generally and above all, ", 1],
  ] as const;
  for (const [what, add, more] of cases) {
    const name = `段の流れ：段をまたぐ段落の頭に「${add.trim()}」を入れる：${what}`;
    it.runIf(runs(name))(name, async () => {
      const m = model(lines, add);
      expect(m.rows - m.para.length, "見本：増える行の数").toBe(more);
      if (more === 0) expect(m.expected.find((l) => l.y === m.para[m.n1 - 1]!.y && l.ax === COLS[0][0])!.runs[0]!.text, "見本：段の境の行が変わる").not.toBe(lineText(m.para[m.n1 - 1]!));
      const dir = mkdtempSync(join(tmpdir(), "audit-columns-"));
      try {
        const before = join(dir, "before.pdf");
        const data = build(lines);
        writeFileSync(before, data);
        const { doc, editor } = await openForEdit(data);
        const pe = editor.page(0);
        const i = findLine(pe, lineText(m.para[0]!));
        let changed = false;
        let refused = "";
        try {
          const r = pe.edit({ line: i, index: 0 }, { line: i, index: 0 }, add);
          changed = r.changed && !r.refused;
          refused = String(r.refused ?? "");
        } catch (e) {
          if (!(e instanceof EditError)) throw e;
          refused = e.message;
        }
        // 決定どおり流せる場面（どの段にも収まり、重なる物がない）なので、断らずに直す
        expect(changed, `直す（断った理由：${refused}）`).toBe(true);
        const after = join(dir, "after.pdf");
        writeFileSync(after, doc.save());
        while (editor.canUndo) editor.undo();
        const undone = join(dir, "undone.pdf");
        writeFileSync(undone, doc.save());

        // 2-6・2-2：字の位置と書体（MuPDF）
        const [t0, t1] = await Promise.all([tracePage(before, 1), tracePage(after, 1)]);
        const font = t0.glyphs.find(ink)!.font;
        expect(glyphDiffs(t0.glyphs, lines, font), "見本：元の字が監査役の位置").toEqual([]);
        expect(glyphDiffs(t1.glyphs, m.expected, font), "直したあとの字（作者の組み）").toEqual([]);

        // 1-3・1-2：描画系5つ
        const shift = Math.round((m.rows - m.para.length) * LEAD * S);
        const out = await Promise.all(
          RENDERERS.map(async (r) => {
            const [[a], [b], [c]] = await Promise.all([r.render(before, DPI), r.render(after, DPI), r.render(undone, DPI)]);
            const d = pixelDiffs(a!, b!, m, shift);
            const u = difference(a!, c!);
            return [d.pixels === 0 ? null : `${r.name}：段落の外 ${d.pixels} 画素（${d.box?.join(",")}）`, u.pixels === 0 ? null : `${r.name}：取り消したあと ${u.pixels} 画素（${u.box?.join(",")}）`];
          }),
        );
        expect(out.flat().filter((x) => x !== null), "描画の違い（96dpi）").toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 300_000);
  }
});
