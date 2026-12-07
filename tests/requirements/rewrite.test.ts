// 条件1（requirements.md 1-1）：編集せずに書き出すと、どのビューアでも全ページが1ピクセルも変わらない。
// 根拠2（要件）・根拠3（描画：poppler・MuPDF・Ghostscript・pdf.js・PDFium）。
//   save() は元のバイト列と同一（tests/crosscheck/save.test.ts）なので、ここでは rewrite() を描く。
//   監査役の文書（埋め込みフォント・画像・フォーム XObject・注釈・半透明・切り抜き・回転・CropBox）と、見本を
//   qpdf で書き換えた 14 の形（xref ストリーム・線形化・暗号 R2〜R6 など）。
// （1-2 は unchanged.test.ts。2つのファイルに分けて、並べて回せるようにしている）
import { beforeAll, describe, expect, it } from "vitest";
import { RENDERERS, renderBytes } from "../lib/render";
import { fixedRandom } from "../lib/util";
import { variants } from "../lib/variants";
import { PdfDocument } from "@pdf-editor/core";
import { PENDING } from "./known";
import { doc, DPI, expectSame, originalOf } from "./same";

describe.skipIf(PENDING)("1-1 監査役の文書を、編集せずに書き直す（rewrite）", () => {
  let out: Uint8Array;
  beforeAll(() => {
    out = PdfDocument.load(doc.data).rewrite({ randomBytes: fixedRandom(51) });
  });
  it.each(RENDERERS.map((r) => [r.name, r] as const))("%s：全ページの描画が元と同一", async (_n, r) => {
    const [before, after] = await Promise.all([originalOf(r), renderBytes(r, out, DPI)]);
    expect(before.every((p) => p.width > 0)).toBe(true);
    expectSame(r, before, after, "書き直した文書");
  });
});

describe.skipIf(PENDING).each(variants().map((v) => [v.name, v] as const))("1-1 見本を qpdf で書き換えた形（%s）を、編集せずに書き直す", (_name, v) => {
  const password = v.user === undefined || v.user === "" ? undefined : v.user;
  let out: Uint8Array;
  beforeAll(() => {
    out = PdfDocument.load(v.data, v.user === undefined ? {} : { password: v.user }).rewrite({ randomBytes: fixedRandom(52) });
  });
  it.each(RENDERERS.map((r) => [r.name, r] as const))("%s：全ページの描画が元と同一", async (_n, r) => {
    const [before, after] = await Promise.all([renderBytes(r, v.data, 72, password), renderBytes(r, out, 72, password)]);
    expectSame(r, before, after, "書き直した文書");
  });
});
