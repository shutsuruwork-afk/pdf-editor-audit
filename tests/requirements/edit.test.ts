// 条件1・2（requirements.md 1-3・2-1〜2-5）：直した部分だけが変わり、元の書体・組版のまま自然に直る。
// 根拠2（要件：requirements.md）・根拠1（§9.3・§9.4.4・§9.6・§9.7：字の位置と送り）・
// 根拠3（描画：poppler・MuPDF・Ghostscript・pdf.js・PDFium、字の読み取り：MuPDF・poppler・pdf.js、構造：qpdf）。
// 場面と検査の手順は edit-scenarios.ts。既知の不一致（pdf-editor の issue で知らせたもの）は known.ts にあり、gate では
// 回さない（AUDIT_PENDING=1 で回し、直ったら gate に戻す）。
import { beforeAll, describe, expect, it } from "vitest";
import { checkFontPrograms, checkGlyphs, checkText, checkUnchanged, perform, RENDERERS, SCENARIOS, type Outcome } from "./edit-scenarios";
import { runs } from "./known";

// 回す場面がないとき（AUDIT_PENDING=1 で、この検査の既知の不一致がない）も、空のファイルとして落とさない
if (!SCENARIOS.some((s) => runs(s.name))) it.skip("回す場面がない（既知の不一致がない）", () => {});

describe.each(SCENARIOS.filter((s) => runs(s.name)).map((s) => [s.name, s] as const))("%s", (_name, s) => {
  let o: Outcome;
  beforeAll(async () => {
    o = await perform(s);
  }, 120_000);

  it("直したと答える（入れる字はどれも元のフォントにある）", () => {
    const r = JSON.parse(o.result) as { changed: boolean; rejected: string[] };
    expect(r.changed, o.result).toBe(true);
    expect(r.rejected, o.result).toEqual([]);
  });
  it.each(RENDERERS.map((r) => [r.name, r] as const))("1-3 %s：直した行の外の描画は、元と同一", (_r, r) => checkUnchanged(o, r));
  it("2-1 直した行を MuPDF・poppler・pdf.js で読むと、入れた文字列", () => checkText(o));
  it("2-2〜2-5 字ごとのフォント・大きさ・色・描き方・ベースライン・字形・位置", () => checkGlyphs(o));
  it("2-3 フォントのプログラムは元の文書のものだけ", () => checkFontPrograms(o));
});
