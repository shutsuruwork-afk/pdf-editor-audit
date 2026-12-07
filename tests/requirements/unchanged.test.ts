// 条件1（requirements.md 1-1・1-2）：最後に直したものがなければ、どのビューアでも全ページが1ピクセルも変わらない。
// 根拠2（要件）・根拠3（描画：poppler・MuPDF・Ghostscript・pdf.js・PDFium）。
//   1-1 編集せずに書き出す：save() は元のバイト列と同一（tests/crosscheck/save.test.ts）なので、ここでは rewrite() を描く。
//       監査役の文書（埋め込みフォント・画像・フォーム XObject・注釈・半透明・切り抜き・回転・CropBox）と、見本を
//       qpdf で書き換えた 14 の形（xref ストリーム・線形化・暗号 R2〜R6 など）。
//   1-2 直して取り消す（undo）・字を打って消す（画面と同じ edit と erase）：保存したものも、書き直したものも、元と同一。
import { beforeAll, describe, expect, it } from "vitest";
import { auditDocument } from "../lib/docs";
import { editLine, openForEdit } from "../lib/editing";
import { difference, RENDERERS, renderBytes, type Raster, type Renderer } from "../lib/render";
import { fixedRandom } from "../lib/util";
import { variants } from "../lib/variants";
import { PdfDocument } from "@pdf-editor/core";
import { PENDING, runs } from "./known";

const DPI = 100;

function expectSame(r: Renderer, before: Raster[], after: Raster[], what: string): void {
  expect(after.length, `${r.name}：${what}のページの数`).toBe(before.length);
  before.forEach((page, i) => {
    const d = difference(page, after[i]!);
    expect(d.pixels, `${r.name}：${what}の ${i + 1} ページで ${d.pixels} 画素が違う（画素の範囲 ${d.box?.join(",")}）`).toBe(0);
  });
}

const doc = auditDocument();
const originals = new Map<Renderer, Raster[]>();
const originalOf = (r: Renderer) => {
  let pages = originals.get(r);
  if (!pages) originals.set(r, (pages = renderBytes(r, doc.data, DPI)));
  return pages;
};

describe.skipIf(PENDING)("1-1 監査役の文書を、編集せずに書き直す（rewrite）", () => {
  let out: Uint8Array;
  beforeAll(() => {
    out = PdfDocument.load(doc.data).rewrite({ randomBytes: fixedRandom(51) });
  });
  it.each(RENDERERS.map((r) => [r.name, r] as const))("%s：全ページの描画が元と同一", (_n, r) => {
    expect(originalOf(r).every((p) => p.width > 0)).toBe(true);
    expectSame(r, originalOf(r), renderBytes(r, out, DPI), "書き直した文書");
  });
});

describe.skipIf(PENDING).each(variants().map((v) => [v.name, v] as const))("1-1 見本を qpdf で書き換えた形（%s）を、編集せずに書き直す", (_name, v) => {
  const password = v.user === undefined || v.user === "" ? undefined : v.user;
  let out: Uint8Array;
  beforeAll(() => {
    out = PdfDocument.load(v.data, v.user === undefined ? {} : { password: v.user }).rewrite({ randomBytes: fixedRandom(52) });
  });
  it.each(RENDERERS.map((r) => [r.name, r] as const))("%s：全ページの描画が元と同一", (_n, r) => {
    expectSame(r, renderBytes(r, v.data, 72, password), renderBytes(r, out, 72, password), "書き直した文書");
  });
});

// 1-2：直して取り消す。場面は、行の中の編集・段落を組み直す編集・行が分かれる編集（右寄せの日付）・別の段にかかる編集。
const UNDO: { page: number; line: string; change: { find: string; replacement: string } | { at: number; insert: string } }[] = [
  { page: 0, line: "Quarterly Statement", change: { find: "Quarterly", replacement: "Annual" } },
  { page: 0, line: "7 December 2026", change: { at: 0, insert: "1" } },
  { page: 0, line: "Every edit should leave the rest of the page exactly as", change: { find: "exactly ", replacement: "" } },
  { page: 1, line: "2026年12月7日", change: { at: 8, insert: "1" } },
  { page: 3, line: "change itself requires it.", change: { find: "itself requires ", replacement: "" } },
];

describe.skipIf(PENDING).each(UNDO.map((u) => [u.line, u] as const))("1-2 「%s」を直して取り消す", (_l, u) => {
  let saved: Uint8Array;
  let rewritten: Uint8Array;
  beforeAll(async () => {
    const { doc: d, editor } = await openForEdit(doc.data);
    const r = editLine(editor, u.page, u.line, u.change);
    if (!r.changed) throw new Error(`直せなかった: ${JSON.stringify(r)}`);
    if (!editor.undo()) throw new Error("取り消せなかった");
    saved = d.save({ randomBytes: fixedRandom(53) });
    rewritten = d.rewrite({ randomBytes: fixedRandom(54) });
  });
  it.each(RENDERERS.map((r) => [r.name, r] as const))("%s：保存したもの・書き直したものの全ページが元と同一", (_n, r) => {
    expectSame(r, originalOf(r), renderBytes(r, saved, DPI), "取り消して保存した文書");
    expectSame(r, originalOf(r), renderBytes(r, rewritten, DPI), "取り消して書き直した文書");
  });
});

// 1-2：字を打って、すぐ消す（画面と同じ：PageEditor.edit で入れ、返ってきたキャレットの位置から erase で1字戻る）
const TYPE_AND_DELETE: { page: number; line: string; at: number; insert: string }[] = [
  { page: 0, line: "Quarterly Statement", at: 9, insert: "x" },
  { page: 0, line: "7 December 2026", at: 0, insert: "1" },
  { page: 0, line: "which words were typed later. Spacing, weight and colour", at: 6, insert: "x" },
  { page: 1, line: "本日は御見積の内容について御通知します。下記の通り、数量と単", at: 3, insert: "御" },
  { page: 3, line: "change itself requires it.", at: 6, insert: "x" },
];

const typed = TYPE_AND_DELETE.map((t) => ({ t, renderers: RENDERERS.filter((r) => runs(`打って消す:${t.line}:${r.name}`)) })).filter((x) => x.renderers.length > 0);
describe.each(typed.map((x) => [x.t.line, x.t.insert, x] as const))("1-2 「%s」に「%s」を打って消す", (_l, _i, { t, renderers }) => {
  let saved: Uint8Array;
  beforeAll(async () => {
    const { doc: d, editor } = await openForEdit(doc.data);
    const r = editLine(editor, t.page, t.line, { at: t.at, insert: t.insert });
    if (!r.changed || !r.position) throw new Error(`打てなかった: ${JSON.stringify(r)}`);
    const e = editor.page(t.page).erase(r.position, -1);
    if (!e.changed) throw new Error(`消せなかった: ${JSON.stringify(e)}`);
    saved = d.save({ randomBytes: fixedRandom(55) });
  });
  it.each(renderers.map((r) => [r.name, r] as const))("%s：保存したものの全ページが元と同一", (_n, r) => {
    expectSame(r, originalOf(r), renderBytes(r, saved, DPI), "打って消して保存した文書");
  });
});
