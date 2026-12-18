// 測る道具の確かめ：ページをまたぐ流れの比べ方（tests/lib/flow.ts と、render.ts の sentDifference の cut）が、
// requirements.md 1-3 の読み方（2026-12-11 ユーザーの決定：送ると収まらない分は、直しているページのすぐ後ろにページを
// 足して、そこへずらす。送った物は形を保って動き、ほかは1画素も変わらない）どおりに、満たすものを通し、満たさない
// ものを落とすか。監査役が作った小さな描画・字・PDF で見る（実装者のものは使わない）。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { DeviceGlyph } from "../lib/corpus";
import { sheetDifference, sheetOffset, sheetShift, withoutAnnots } from "../lib/flow";
import { writePdf } from "../lib/pdfwrite";
import { sentDifference, type PixelBox, type Raster } from "../lib/render";

const W = 40;
const H = 60;
/** 白い地に、四角（[x0, y0, x1, y1)、灰色の段）を描く */
function draw(boxes: readonly (readonly [number, number, number, number, number])[]): Raster {
  const data = new Uint8Array(W * H * 3).fill(255);
  for (const [x0, y0, x1, y1, v] of boxes) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.fill(v, (y * W + x) * 3, (y * W + x) * 3 + 3);
  return { width: W, height: H, data };
}

describe("直したページの比べ方：境（cut）より下へ送る物は、このページから消えてよい（requirements.md 1-3）", () => {
  // 段落の帯は 5〜15 行目。1行（5画素）伸びた。境は 50 行目：送った先の上の端が 50 より下の物は、足したページへ行く
  const aBand: PixelBox = [0, 5, W, 15];
  const bBand: PixelBox = [0, 5, W, 20];
  const above = [2, 1, 10, 4, 0] as const;
  const mid = [2, 30, 18, 33, 120] as const;
  const low = [2, 47, 12, 50, 60] as const; // 送ると 52 行目から：足したページへ
  const foot = [30, 56, 36, 59, 30] as const; // ページの番号（どのページにも同じ所にある。動かない）
  const a = draw([above, mid, low, foot]);
  const sh = (q: readonly [number, number, number, number, number]) => [q[0], q[1] + 5, q[2], q[3] + 5, q[4]] as const;
  const run = (b: Raster, gone?: PixelBox[]) => sentDifference(a, b, aBand, bBand, 15, 5, [], 50, gone).pixels;

  it("境より下へ送る物が消え、ほかが形を保って動けば満たし、消えた物を返す", () => {
    const gone: PixelBox[] = [];
    expect(run(draw([above, sh(mid), foot]), gone)).toBe(0);
    expect(gone).toEqual([[2, 47, 12, 50]]);
  });
  it("境より上へ送る物が消えれば満たさない", () => {
    expect(run(draw([above, foot]))).toBeGreaterThan(0);
  });
  it("境より下へ送る物が、このページにも送った先にも描かれていれば満たさない（ページの外へ出る所は描かれないが、ページの中の所は比べる）", () => {
    expect(run(draw([above, sh(mid), [2, 52, 12, 55, 60], foot]))).toBeGreaterThan(0);
  });
  it("境より下でも、元の所に元のまま残る物（ページの番号）は動かない物として満たす", () => {
    const gone: PixelBox[] = [];
    expect(run(draw([above, sh(mid), foot]), gone)).toBe(0);
    expect(gone.some((g) => g[0] === 30)).toBe(false);
  });
});

describe("足したページの描画の比べ方（flow.ts の sheetDifference）", () => {
  // 元のページ a：上の物、境より下へ行く物2つ（40〜43・47〜50 行目）、どのページにもある枠（左の縦の線）。
  // 足したページ b：行く物2つが 35 画素上（m = −35）に来る。枠は同じ所
  const frame = [0, 0, 1, H, 0] as const;
  const top = [4, 2, 12, 5, 0] as const;
  const g1 = [4, 40, 14, 43, 60] as const;
  const g2 = [4, 47, 20, 50, 120] as const;
  const a = draw([frame, top, g1, g2]);
  const up = (q: readonly [number, number, number, number, number], m = -35) => [q[0], q[1] + m, q[2], q[3] + m, q[4]] as const;
  const neighbor = draw([frame]); // ほかのページ（枠だけ）

  it("行った物が形を保って来て、枠が同じ所にあれば満たし、来た物を返す", () => {
    const d = sheetDifference(a, draw([frame, up(g1), up(g2)]), -35, 38, null, null, neighbor);
    expect(d.pixels).toBe(0);
    expect(d.arrived).toEqual([
      [4, 40, 14, 43],
      [4, 47, 20, 50],
    ]);
  });
  it("来た物の形が1画素でも違えば満たさない", () => {
    expect(sheetDifference(a, draw([frame, up(g1), [4, 12, 21, 15, 120]]), -35, 38, null, null, neighbor).pixels).toBeGreaterThan(0);
  });
  it("来た物の動いた長さがほかと違えば満たさない", () => {
    expect(sheetDifference(a, draw([frame, up(g1), up(g2, -34)]), -35, 38, null, null, neighbor).pixels).toBeGreaterThan(0);
  });
  it("境より上の物（直したページに残る物）が来れば満たさない", () => {
    expect(sheetDifference(a, draw([frame, up(g1), up(g2), [4, 20, 12, 23, 0]]), -35, 38, null, null, neighbor).pixels).toBeGreaterThan(0);
  });
  it("直したページだけにある物を同じ所に写せば満たさない（ほかのページにもある枠は、同じ所でよい）", () => {
    expect(sheetDifference(a, draw([frame, top, up(g1), up(g2)]), -35, 38, null, null, neighbor).pixels).toBeGreaterThan(0);
  });
  it("段落の続きの行の帯（bSkip）は比べず、元の段落の帯（aSkip）の物は、来た物に数えない", () => {
    const para = [4, 20, 30, 24, 0] as const; // 元の段落
    const a2 = draw([frame, top, para, g1, g2]);
    const b2 = draw([frame, [4, 0, 26, 3, 0], up(g1), up(g2)]); // 足したページのいちばん上に、段落の続きの行
    expect(sheetDifference(a2, b2, -35, 38, [0, 19, W, 25], [0, 0, W, 4], neighbor).pixels).toBe(0);
    expect(sheetDifference(a2, b2, -35, 38, [0, 19, W, 25], null, neighbor).pixels).toBeGreaterThan(0);
  });
});

describe("1枚の上のずれ（flow.ts の sheetOffset・sheetShift。MuPDF の字）", () => {
  const g = (unicode: string, x: number, y: number, font = "F"): DeviceGlyph => ({ kind: "fill", font, color: "0", glyph: unicode, unicode, x, y, size: 10, adv: 5, upright: true });
  const style = (x: DeviceGlyph) => `${x.font}|${x.size}`;
  // 元のページ：行が 700・712 にある。送った長さ 12。足したページでは、元の 700 の行が 60 に来た（1枚の上で 712 = 60 + 652）
  const before = [g("a", 50, 700), g("b", 55, 700), g("c", 50, 712)];
  const sheet = [g("a", 50, 60), g("b", 55, 60), g("c", 50, 72)];
  it("段落が前のページで終わっていれば、元の字と組にした、いちばん多いずれ", () => {
    expect(sheetOffset(sheet, before, 12, null, style)).toBeCloseTo(652, 6);
  });
  it("段落が続くなら、足したページのいちばん上の段落の書体の行が、段落の次の行", () => {
    const s2 = [g("p", 50, 60, "P"), g("q", 50, 72, "P"), ...sheet.map((x) => ({ ...x, y: x.y + 24 }))];
    expect(sheetOffset(s2, before, 12, { style: "P|10", next: 724 }, style)).toBeCloseTo(664, 6);
  });
  it("組にならなければ決まらない（null）", () => {
    expect(sheetOffset([g("z", 50, 60)], before, 12, null, style)).toBeNull();
    expect(sheetOffset([], before, 12, null, style)).toBeNull();
  });
  it("元の字から足したページの字までの動き：組の平均（なければ近い値のまま）", () => {
    expect(sheetShift(sheet, before, -640)).toBeCloseTo(-640, 6);
    expect(sheetShift([g("z", 1, 1)], before, -639.9)).toBeCloseTo(-639.9, 6);
  });
});

describe("注釈を外した元のページ（flow.ts の withoutAnnots。qpdf の JSON）", () => {
  it("ページの辞書から /Annots だけを消す（中身・ほかのページはそのまま）。注釈がなければ false", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flow-"));
    try {
      const content = "BT /F1 12 Tf 10 20 Td (Hi) Tj ET";
      const file = join(dir, "in.pdf");
      writeFileSync(
        file,
        writePdf([
          ["<< /Type /Catalog /Pages 2 0 R >>"],
          ["<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>"],
          ["<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /Font << /F1 7 0 R >> >> /Annots [5 0 R] >>"],
          [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
          ["<< /Type /Annot /Subtype /Square /Rect [10 10 50 50] /C [1 0 0] >>"],
          ["<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /Font << /F1 7 0 R >> >> /Annots [5 0 R] >>"],
          ["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
        ]),
      );
      const out = join(dir, "out.pdf");
      expect(await withoutAnnots(file, 1, out)).toBe(true);
      // ページの辞書（qpdf は書くときにオブジェクトの番号を付け直すので、ページの並びから引く）
      const pages = (f: string) => {
        const j = JSON.parse(execFileSync("qpdf", ["--json=2", "--json-key=pages", "--json-key=qpdf", f], { encoding: "utf8" })) as { pages: { object: string }[]; qpdf: [unknown, Record<string, { value: Record<string, unknown> }>] };
        return j.pages.map((p) => j.qpdf[1][`obj:${p.object}`]!.value);
      };
      const [p1, p2] = pages(out);
      expect(pages(out)).toHaveLength(2);
      expect(Object.keys(p1!).sort()).toEqual(["/Contents", "/MediaBox", "/Parent", "/Resources", "/Type"]);
      expect(p2!["/Annots"]).toHaveLength(1);
      expect(p1!["/Contents"]).toBe(p2!["/Contents"]);
      expect(readFileSync(out).length).toBeGreaterThan(0);
      expect(await withoutAnnots(out, 1, join(dir, "again.pdf"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
