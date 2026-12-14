// 条件1（requirements.md 1-5）・条件2（2-1 を足した字に）：書き足し（字・線・画像・注釈をページに足す）。
// 根拠2（要件）・根拠3（描画：poppler・MuPDF・Ghostscript・pdf.js・PDFium、読み取り：pdftotext・MuPDF・pdf.js、qpdf）。
//   足した物の範囲の外は、どの描画系でも全ページの全画素が元と同一（許容差なし）。範囲は、監査役が入力から求める
//   （公開された入口が返す範囲は正解に使わない）：線は点の外接矩形を線の幅の2倍だけ広げたもの（つなぎ目の尖りを含む）、
//   字は監査役のフォント（AuditSans）の字の送りと字形の外接矩形（§9.2.4 の字の空間の値。head の bbox）から、
//   画像と注釈は指定した矩形（四角は線の幅だけ広げる）。描画の縁のにじみのため、画素で 2 だけ外へ広げる。
//   足した字は、独立した実装で読むと入れた文字列になる（2-1 の読み方を足した字にも）。書き出したものは qpdf --check が通る。
// 入口は、画面と同じく公開された入口（@pdf-editor/core の rewriteWithAdditions・addToPage）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { addToPage, rewriteWithAdditions, type PageAddition } from "@pdf-editor/core";
import { fontInfo } from "../lib/docs";
import { openForEdit } from "../lib/editing";
import { difference, pixelBox, RENDERERS, renderBytes, type Raster } from "../lib/render";
import { mupdfGlyphs, pdfjsText, popplerText, squash } from "../lib/trace";
import { fixedRandom } from "../lib/util";
import { PENDING, runs } from "./known";
import { doc, DPI, originalOf } from "./same";

type Box = readonly [number, number, number, number];
const PAGE = 0;
const crop = doc.crop[PAGE]!;
const sans = new Uint8Array(readFileSync(fileURLToPath(new URL("../fixtures/fonts/AuditSans.ttf", import.meta.url))));

/** 小さな PNG（ISO/IEC 15948：IHDR・IDAT・IEND。色は 8 ビットの RGB、行ごとの絞りは 0） */
function png(width: number, height: number, pixel: (x: number, y: number) => readonly [number, number, number]): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) rows.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]));
}

/** 足した字の範囲：字の送りの和と、フォントの字形の外接矩形（1000 分の 1 em） */
function textBox(x: number, y: number, size: number, text: string): Box {
  const f = fontInfo("AuditSans");
  const adv = [...text].map((c) => f.glyphs[c]!.advance);
  const s = size / f.unitsPerEm;
  const last = adv.reduce((a, b) => a + b, 0) - adv[adv.length - 1]!;
  return [x + Math.min(0, f.bbox[0]) * s, y + f.bbox[1] * s, x + (last + Math.max(adv[adv.length - 1]!, f.bbox[2])) * s, y + f.bbox[3] * s];
}
const grow = (b: Box, d: number): Box => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
function hull(points: readonly (readonly [number, number])[]): Box {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const NOTE = { x: 60, y: 90, size: 12, text: "Audit note 15" };
const STROKE: readonly (readonly [number, number])[] = [
  [60, 120],
  [140, 150],
  [200, 110],
];
interface Scenario {
  readonly name: string;
  readonly item: PageAddition;
  readonly box: Box;
}
const SCENARIOS: readonly Scenario[] = [
  { name: "線", item: { kind: "stroke", paths: [STROKE], width: 3, color: [0.8, 0.1, 0.1] }, box: grow(hull(STROKE), 6) },
  { name: "字", item: { kind: "text", x: NOTE.x, y: NOTE.y, text: NOTE.text, size: NOTE.size, font: sans }, box: textBox(NOTE.x, NOTE.y, NOTE.size, NOTE.text) },
  {
    name: "画像（PNG）",
    item: { kind: "image", bytes: png(8, 4, (x, y) => [x * 30, y * 60, (x + y) % 2 ? 255 : 0]), x: 250, y: 60, width: 80, height: 40 },
    box: [250, 60, 330, 100],
  },
  { name: "注釈（四角）", item: { kind: "square", rect: [250, 130, 330, 170], width: 2, color: [0.1, 0.3, 0.9] }, box: grow([250, 130, 330, 170], 2) },
  { name: "注釈（蛍光ペン）", item: { kind: "highlight", rect: [40, 520, 200, 535], color: [1, 0.9, 0.2] }, box: [40, 520, 200, 535] },
];

function qpdfCheck(data: Uint8Array): number {
  const dir = mkdtempSync(join(tmpdir(), "audit-add-"));
  try {
    const file = join(dir, "in.pdf");
    writeFileSync(file, data);
    execFileSync("qpdf", ["--check", file], { stdio: "ignore" });
    return 0;
  } catch (e) {
    return (e as { status?: number }).status ?? 2;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 足した範囲の外が元と同一か（全ページ。足したページだけ、足した範囲を除く） */
async function expectOutsideSame(saved: Uint8Array, boxes: readonly Box[], what: string) {
  await Promise.all(
    RENDERERS.map(async (r) => {
      const [before, after]: [Raster[], Raster[]] = await Promise.all([originalOf(r), renderBytes(r, saved, DPI)]);
      expect(after.length, `${r.name}：${what}のページの数`).toBe(before.length);
      before.forEach((page, i) => {
        const except = i === PAGE ? boxes.map((b) => pixelBox(b, crop, DPI, 2)) : [];
        const d = difference(page, after[i]!, except);
        expect(d.pixels, `${r.name}：${what}の ${i + 1} ページで、足した範囲の外の ${d.pixels} 画素が違う（画素の範囲 ${d.box?.join(",")}）`).toBe(0);
      });
    }),
  );
}

describe.skipIf(PENDING).each(SCENARIOS.filter((s) => runs(`1-5 書き足し：${s.name}`)).map((s) => [s.name, s] as const))("1-5 書き足し：%s", (_n, s) => {
  let saved: Uint8Array;
  beforeAll(async () => {
    const { doc: d } = await openForEdit(doc.data);
    const r = rewriteWithAdditions(d, [{ page: PAGE, items: [s.item] }]);
    if (!r.ok) throw new Error(`書き足せない：${r.reason}（${r.message}）`);
    saved = r.bytes;
  }, 120_000);

  it("足した物の範囲の外は、どの描画系でも全ページが1画素も変わらない", async () => {
    await expectOutsideSame(saved, [s.box], `「${s.name}」を足したもの`);
  }, 300_000);

  it("qpdf --check が通る", () => {
    expect(qpdfCheck(saved)).toBe(0);
  });

  it.runIf(s.item.kind === "text")("2-1 足した字は、pdftotext・MuPDF・pdf.js で読むと入れた文字列になる", () => {
    const [x0, y0, x1, y1] = grow(s.box, 1);
    expect(squash(popplerText(saved, PAGE, [x0, y0, x1, y1], crop[3]))).toBe(NOTE.text);
    const glyphs = mupdfGlyphs(saved, PAGE).filter((g) => g.x >= x0 && g.x <= x1 && g.y >= y0 && g.y <= y1);
    expect(glyphs.map((g) => g.unicode).join("").replace(/\s/gu, "")).toBe(NOTE.text.replace(/\s/gu, ""));
    const items = pdfjsText(saved)[PAGE]!.map((t) => t.str).join(" ");
    expect(squash(items)).toContain(NOTE.text);
  });
});

// 編集中の文書に足して（addToPage）、書き出す（save）。5つをまとめて
describe.skipIf(PENDING || !runs("1-5 書き足し：まとめて（addToPage と save）"))("1-5 書き足し：まとめて（addToPage と save）", () => {
  let saved: Uint8Array;
  beforeAll(async () => {
    const { doc: d } = await openForEdit(doc.data);
    const r = addToPage(d, PAGE, SCENARIOS.map((s) => s.item));
    if (!r.ok) throw new Error(`書き足せない：${r.reason}（${r.message}）`);
    saved = d.save({ randomBytes: fixedRandom(61) });
  }, 120_000);

  it("足した範囲の外は、どの描画系でも全ページが1画素も変わらない", async () => {
    await expectOutsideSame(saved, SCENARIOS.map((s) => s.box), "まとめて足したもの");
  }, 300_000);

  it("qpdf --check が通る", () => {
    expect(qpdfCheck(saved)).toBe(0);
  });
});
