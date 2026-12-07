// 条件1（requirements.md 1-1・1-2）の比べ方：同じ描画系・同じ解像度で、全ページの全画素を比べる（許容差なし）。
import { expect } from "vitest";
import { auditDocument } from "../lib/docs";
import { difference, renderBytes, type Raster, type Renderer } from "../lib/render";

export const DPI = 100;

export function expectSame(r: Renderer, before: Raster[], after: Raster[], what: string): void {
  expect(after.length, `${r.name}：${what}のページの数`).toBe(before.length);
  before.forEach((page, i) => {
    const d = difference(page, after[i]!);
    expect(d.pixels, `${r.name}：${what}の ${i + 1} ページで ${d.pixels} 画素が違う（画素の範囲 ${d.box?.join(",")}）`).toBe(0);
  });
}

/** 監査役の文書と、その描画（描画系ごとに一度だけ描く） */
export const doc = auditDocument();
const originals = new Map<Renderer, Promise<Raster[]>>();
export function originalOf(r: Renderer): Promise<Raster[]> {
  let pages = originals.get(r);
  if (!pages) originals.set(r, (pages = renderBytes(r, doc.data, DPI)));
  return pages;
}
