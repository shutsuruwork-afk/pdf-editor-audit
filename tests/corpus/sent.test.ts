// 測る道具の確かめ：後ろを送った描画の比べ方（tests/lib/render.ts の sentDifference）が、requirements.md 1-3 の読み方
// （送られた物が画素の形を保ったまま同じ長さだけ動き、ほかは1画素も変わらない）どおりに、満たすものを通し、満たさない
// ものを落とすか。監査役が作った小さな描画で見る（実装者のものは使わない）。
import { describe, expect, it } from "vitest";
import type { DeviceGlyph } from "../lib/corpus";
import { offPage, sentGlyphs } from "../lib/paragraph";
import { sentDifference, type PixelBox, type Raster } from "../lib/render";

const W = 40;
const H = 60;
/** 白い地に、四角（[x0, y0, x1, y1)、灰色の段）を描く */
function draw(boxes: readonly (readonly [number, number, number, number, number])[]): Raster {
  const data = new Uint8Array(W * H * 3).fill(255);
  for (const [x0, y0, x1, y1, v] of boxes) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.fill(v, (y * W + x) * 3, (y * W + x) * 3 + 3);
  return { width: W, height: H, data };
}
// 段落の帯は 5〜15 行目。直したあとは1行（5画素）伸びて 5〜20 行目
const aBand: PixelBox = [0, 5, W, 15];
const bBand: PixelBox = [0, 5, W, 20];
const run = (a: Raster, b: Raster) => sentDifference(a, b, aBand, bBand, 15, 5).pixels;

describe("後ろを送った描画の比べ方（requirements.md 1-3）", () => {
  // 上の物（0〜4 行目）、段落より下の物2つ、隣の段の物（右、動かない）
  const above = [2, 1, 10, 4, 0] as const;
  const below1 = [2, 20, 12, 24, 60] as const;
  const below2 = [2, 30, 18, 33, 120] as const;
  const a = draw([above, below1, below2, [28, 40, 36, 44, 30]]);
  const shifted = (b: readonly [number, number, number, number, number]) => [b[0], b[1] + 5, b[2], b[3] + 5, b[4]] as const;

  it("段落より下の物が、形を保って同じ画素だけ動けば満たす（帯の中は比べない）", () => {
    const b = draw([above, shifted(below1), shifted(below2), [28, 40, 36, 44, 30], [0, 16, 20, 19, 0]]);
    expect(run(a, b)).toBe(0);
  });
  it("段落が下の空きへ伸び、送る物がなければ、ほかが1画素も変わらないことで満たす", () => {
    const b = draw([above, below1, below2, [28, 40, 36, 44, 30], [0, 16, 20, 19, 0]]);
    expect(run(a, b)).toBe(0);
  });
  it("動いた長さが違う物があれば満たさない", () => {
    const b = draw([above, shifted(below1), [2, 36, 18, 39, 120], [28, 40, 36, 44, 30]]);
    expect(run(a, b)).toBeGreaterThan(0);
  });
  it("形が変わった物（幅が1画素違う）があれば満たさない", () => {
    const b = draw([above, shifted(below1), [2, 35, 19, 38, 120], [28, 40, 36, 44, 30]]);
    expect(run(a, b)).toBeGreaterThan(0);
  });
  it("元の所にも残っている（2つ描いた）物があれば満たさない", () => {
    const b = draw([above, shifted(below1), below2, shifted(below2), [28, 40, 36, 44, 30]]);
    expect(run(a, b)).toBeGreaterThan(0);
  });
  it("消えた物があれば満たさない", () => {
    const b = draw([above, shifted(below1), [28, 40, 36, 44, 30]]);
    expect(run(a, b)).toBeGreaterThan(0);
  });
  it("段落より上の物が動けば満たさない", () => {
    const b = draw([[2, 0, 10, 3, 0], shifted(below1), shifted(below2), [28, 40, 36, 44, 30]]);
    expect(run(a, b)).toBeGreaterThan(0);
  });
  it("送った物が、動かない物に重なれば満たさない（重なった所の画素が同じ色でも）", () => {
    // 下の物2つのうち、上のものだけ動き、動かない下のもの（同じ色）に重なる
    const a2 = draw([above, [2, 20, 12, 24, 0], [2, 26, 12, 30, 0]]);
    const b2 = draw([above, [2, 25, 12, 29, 0], [2, 26, 12, 30, 0]]);
    expect(run(a2, b2)).toBeGreaterThan(0);
  });
  it("ページの外へ送り出された物があれば満たさない", () => {
    const a3 = draw([above, [2, 56, 12, 59, 0]]);
    const b3 = draw([above]);
    expect(run(a3, b3)).toBeGreaterThan(0);
  });
  it("送った画素の数おきに同じ形が並ぶ段（両端揃えの行の終わり）は、動かなければ動かない物として満たす", () => {
    const col = [0, 1, 2, 3].map((i) => [30, 20 + 5 * i, 36, 23 + 5 * i, 0] as const);
    const a4 = draw([above, ...col]);
    expect(run(a4, draw([above, ...col]))).toBe(0);
    // 同じ形の並びが、みな送られたときも満たす
    expect(run(a4, draw([above, ...col.map(shifted)]))).toBe(0);
  });
  // 元の文書にあった重なり（pdf-editor#26 の perf_text_cff：隣の段からはみ出した動かない字に、送る側の行が重なっていた）：
  // その動かない字の所（skip）は比べず、ほかは形を保って動いたかを見る
  it("元の文書でも送る側の物が重なっていた動かない物の所は、skip で比べない（ほかは同じく見る）", () => {
    const stuck = [8, 24, 12, 30, 0] as const; // 動かない物。元は下の2つめの物（25〜29 行目）に重なる
    const r1 = [2, 20, 12, 24, 60] as const;
    const r2 = [2, 25, 18, 29, 120] as const;
    const a5 = draw([above, r1, r2, stuck]);
    const b5 = draw([above, shifted(r1), shifted(r2), stuck]);
    const skip: PixelBox[] = [[8, 24, 12, 30]];
    expect(sentDifference(a5, b5, aBand, bBand, 15, 5, skip).pixels).toBe(0);
    // skip がなければ、送った物が動かない物に重なるので満たさない
    expect(sentDifference(a5, b5, aBand, bBand, 15, 5).pixels).toBeGreaterThan(0);
    // skip があっても、skip の外の形が変われば満たさない
    expect(sentDifference(a5, draw([above, shifted(r1), [2, 30, 19, 34, 120], stuck]), aBand, bBand, 15, 5, skip).pixels).toBeGreaterThan(0);
  });
});

describe("後ろを送った字の比べ方（requirements.md 1-3。MuPDF の字）", () => {
  const g = (unicode: string, x: number, y: number): DeviceGlyph => ({ kind: "fill", font: "F", color: "0", glyph: unicode, unicode, x, y, size: 10, adv: 5, upright: true });
  const line = (y: number, x0 = 0) => [g("a", x0, y), g("b", x0 + 5, y), g(" ", x0 + 10, y), g("c", x0 + 12, y)];
  // 段落の下の端は y=100。行送りは 12、1行増えた
  const below = (f: DeviceGlyph) => f.y >= 100;
  const before = [...line(50), ...line(110), ...line(122), ...line(110, 200)];
  it("段落より下の字が、みな行送りだけ動けば、動いた長さを返す", () => {
    expect(sentGlyphs(before, [...line(50), ...line(122), ...line(134), ...line(110, 200)], below, 12, 1)).toBe(12);
  });
  it("動いた長さが行の数 × 行送りと違えば満たさない", () => {
    expect(typeof sentGlyphs(before, [...line(50), ...line(123), ...line(135), ...line(110, 200)], below, 12, 1)).toBe("string");
  });
  it("送った行の語の間が変われば満たさない", () => {
    const moved = line(122);
    moved[3] = g("c", 12.2, 122);
    expect(typeof sentGlyphs(before, [...line(50), ...moved, ...line(134), ...line(110, 200)], below, 12, 1)).toBe("string");
  });
  it("段落より上の字が動けば満たさない", () => {
    expect(typeof sentGlyphs(before, [...line(62), ...line(122), ...line(134), ...line(110, 200)], below, 12, 1)).toBe("string");
  });
  it("送った字が、動かない字に重なれば満たさない", () => {
    // 下の2行のうち上の行だけ送られ、動かない下の行と同じベースラインに重なる
    expect(typeof sentGlyphs(before, [...line(50), ...line(122), ...line(122), ...line(110, 200)], below, 12, 1)).toBe("string");
    // 動かない字（隣の段からはみ出した字）に、送った行が重なる。元の文書では、そのベースラインに字がなかった
    const u = g("u", 1, 134);
    expect(typeof sentGlyphs([...before, u], [...line(50), ...line(122), ...line(134), ...line(110, 200), u], below, 12, 1)).toBe("string");
  });
  it("元の文書でも同じ所で送る側の字が重なっていた動かない字は、作者の文書にあった重なりとして数えない", () => {
    // 動かない字 u は、元の文書で 122 の行の "a" に重なる。送ったあとは、110 の行が 122 へ来て、同じように重なる
    const u = g("u", 1, 122);
    const inherited: DeviceGlyph[] = [];
    expect(sentGlyphs([...before, u], [...line(50), ...line(122), ...line(134), ...line(110, 200), u], below, 12, 1, inherited)).toBe(12);
    expect(inherited).toEqual([u]);
  });
  // 送ると物がページの外へ出る場面は、ページをまたぐ流れができるまで、断って理由を出す（2026-12-11 ユーザーの決定）
  it("送った字がページの外へ出れば、その数を返す（空白は数えない）", () => {
    const after = [...line(50), ...line(122), ...line(134), ...line(110, 200)];
    expect(offPage(before, after, 140)).toBe(0);
    expect(offPage(before, after, 130)).toBe(3);
  });
  it("元からページの外にある字は数えない", () => {
    const outside = [g("x", 0, 200), g("y", 0, -5)];
    expect(offPage([...before, ...outside], [...line(50), ...line(122), ...line(134), ...line(110, 200), ...outside], 140)).toBe(0);
  });
});
