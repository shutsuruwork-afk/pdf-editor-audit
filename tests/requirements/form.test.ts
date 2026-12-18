// 記入欄（AcroForm）に値を入れる（画面・AI の入口と同じ DocumentEditor.fill）。
// 根拠1（ISO 32000-2）：§12.7.4.1 表 227（Ff の ReadOnly）、§12.7.5.3 表 232・233（Multiline・MaxLen）、§12.7.4.3
//   （可変の字：/DA の書体・大きさ・色で描き、/Q で寄せる。外観は /Tx BMC … EMC の中だけを書き換える）、§12.7.5.2.3
//   （チェック：/V と /AS を入った状態の名前にする。外観は作者が状態ごとに描いたもの）。
// 根拠2（requirements.md）：1-3（入れた欄の外は1ピクセルも変わらない）、2-1・2-2（作者が初めからその値を入れていたら：
//   チェックは作者の外観そのもの、字は欄の書体・大きさ・色）。取り消すと元に戻る（履歴は文書ごとに一つ）。
// 根拠3：値は qpdf（JSON の acroform）・pdf.js（注釈の fieldValue）・MuPDF（Widget の値）で読み、描いた字は MuPDF の trace と
//   pdftotext で読み、描画は5つ（poppler・MuPDF・Ghostscript・pdf.js・PDFium）で比べる。
// 文書は監査役が書く（tests/lib/forms.ts）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FillError, type DocumentEditor, type PdfDocument } from "@pdf-editor/core";
import { canWrite, fontInfo } from "../lib/docs";
import { openForEdit } from "../lib/editing";
import { tracePage, type DeviceGlyph } from "../lib/corpus";
import { CHECK, FORM_H, formDocument, mupdfFields, pdfjsFields, qpdfFields, TEXT_FIELDS, type TextFieldSpec } from "../lib/forms";
import { difference, pixelBox, RENDERERS, type PixelBox, type Raster, type Renderer } from "../lib/render";
import { squash } from "../lib/trace";
import { PENDING, runs } from "./known";

const DPI = 96;
const S = DPI / 72;
const CROP = [0, 0, 420, FORM_H] as const;
let dir: string;
let original: string;
const base = new Map<string, Raster>();

beforeAll(async () => {
  if (PENDING) return;
  dir = mkdtempSync(join(tmpdir(), "audit-form-"));
  original = join(dir, "original.pdf");
  writeFileSync(original, formDocument().data);
  await Promise.all(RENDERERS.map(async (r) => base.set(r.name, (await r.render(original, DPI))[0]!)));
}, 300_000);
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

let serial = 0;
function save(doc: PdfDocument): string {
  const f = join(dir, `out-${++serial}.pdf`);
  writeFileSync(f, doc.save());
  return f;
}

/** 描画系ごとに、元と file の違い（except の中は比べない）。違うものだけを「名前：画素（矩形）」で返す */
async function differs(file: string, except: (r: Renderer, a: Raster, b: Raster) => PixelBox[] = () => []): Promise<string[]> {
  const out = await Promise.all(
    RENDERERS.map(async (r) => {
      const a = base.get(r.name)!;
      const [b] = await r.render(file, DPI);
      const d = difference(a, b!, except(r, a, b!));
      return d.pixels === 0 ? null : `${r.name}：${d.pixels} 画素（${d.box!.join(",")}）`;
    }),
  );
  return out.filter((x): x is string => x !== null);
}

/** 欄の矩形（ユーザー空間）を、装置の座標（72dpi、左上が原点）の [x0, top, x1, bottom] に */
const device = (r: readonly number[]) => [r[0]!, FORM_H - r[3]!, r[2]!, FORM_H - r[1]!] as const;

const fresh = (): Promise<{ doc: PdfDocument; editor: DocumentEditor }> => openForEdit(new Uint8Array(readFileSync(original)));

/** fill を呼び、断られたら理由を返す（FillError のほかの例外は投げ直す） */
function attempt(editor: DocumentEditor, name: string, value: string | boolean): { changed: boolean } | { refused: string } {
  try {
    return { changed: editor.fill(name, value).changed };
  } catch (e) {
    if (e instanceof FillError) return { refused: e.reason };
    throw e;
  }
}

describe("記入欄の文書（§12.7）", () => {
  const name = "記入欄：欄を読む（名前・種類・読み取り専用・字数の上限・チェックの状態）";
  it.runIf(runs(name))(name, async () => {
    const { editor } = await fresh();
    const fields = new Map(editor.form().fields.map((f) => [f.name, f]));
    expect([...fields.keys()].sort()).toEqual([...TEXT_FIELDS.map((f) => f.name), CHECK.name].sort());
    for (const f of TEXT_FIELDS) {
      const got = fields.get(f.name)!;
      expect(got.kind, f.name).toBe("text");
      expect(got.value, f.name).toBe(f.value ?? "");
      expect(got.readOnly, `${f.name} の ReadOnly（Ff ${f.ff ?? 0}）`).toBe(((f.ff ?? 0) & 1) === 1);
      expect(got.maxLength, `${f.name} の MaxLen`).toBe(f.maxLen);
      expect(got.widgets.map((w) => [w.page, ...w.rect]), f.name).toEqual([[0, ...f.rect]]);
    }
    const check = fields.get(CHECK.name)!;
    expect(check.kind).toBe("checkbox");
    expect(check.value).toBe(false);
    expect(check.widgets.map((w) => w.on)).toEqual([CHECK.on]);
    // 独立した実装も同じに読む（見本の確かめ）
    expect(Object.fromEntries(qpdfFields(original).map((f) => [f.name, f.value]))).toEqual(Object.fromEntries([...fields.values()].map((f) => [f.name, f.kind === "checkbox" ? "Off" : f.value])));
  });
});

describe.each([
  [TEXT_FIELDS[0]!, "Ada Lovelace"],
  [TEXT_FIELDS[1]!, "Kyoto"],
  [TEXT_FIELDS[2]!, "1,250.00"],
] as const)("字の欄 %#", (spec: TextFieldSpec, value: string) => {
  const name = `記入欄：${spec.name}（Q ${spec.q}）に「${value}」を入れる`;
  let after: string;
  let undone: string;
  let glyphs: DeviceGlyph[];
  let body: DeviceGlyph[];
  const [dx0, dtop, dx1, dbottom] = device(spec.rect);
  const inRect = (g: DeviceGlyph) => g.x >= dx0 - 0.01 && g.x + g.adv <= dx1 + 0.01 && g.y > dtop && g.y < dbottom;

  beforeAll(async () => {
    if (!runs(name)) return;
    const { doc, editor } = await fresh();
    const r = editor.fill(spec.name, value);
    expect(r.changed, "入れたと答える").toBe(true);
    after = save(doc);
    expect(editor.undo(), "取り消せる").toBe(true);
    undone = save(doc);
    body = (await tracePage(original, 1)).glyphs;
    glyphs = (await tracePage(after, 1)).glyphs.filter(inRect);
  }, 300_000);

  it.runIf(runs(name))(`${name}：3つの読み手で値が同じ（qpdf・pdf.js・MuPDF）`, () => {
    expect(qpdfFields(after).find((f) => f.name === spec.name)?.value, "qpdf").toBe(value);
    expect(pdfjsFields(after)[spec.name], "pdf.js").toBe(value);
    expect(mupdfFields(after)[spec.name], "MuPDF").toBe(value);
  });

  it.runIf(runs(name))(`${name}：1-3 欄の外は、描画系5つで元と同一`, async () => {
    expect(await differs(after, () => [pixelBox(spec.rect, CROP, DPI, 1)]), "欄の外の違い").toEqual([]);
  }, 300_000);

  it.runIf(runs(name))(`${name}：欄の中の描いた字を MuPDF・poppler で読むと、入れた値`, () => {
    expect(glyphs.map((g) => g.unicode).join(""), "MuPDF trace").toBe(value);
    const [x0, y0, x1, y1] = spec.rect;
    const text = execFileSync("pdftotext", ["-r", "72", "-x", String(Math.floor(x0)), "-y", String(Math.floor(FORM_H - y1)), "-W", String(Math.ceil(x1 - x0)), "-H", String(Math.ceil(y1 - y0)), after, "-"], { encoding: "utf8" });
    expect(squash(text), "pdftotext").toBe(value);
  });

  it.runIf(runs(name))(`${name}：2-2 欄の書体・大きさ・色（/DA）で、欄の中に、/Q の寄せで描く`, () => {
    // /DA の /F1（/DR の F1）は、本文の欄の名前の字と同じフォントのオブジェクト
    const f1 = body.find((g) => g.unicode === TEXT_FIELDS[0]!.label[0] && g.size === 10)!;
    expect(f1, "元の文書の F1 の字").toBeDefined();
    for (const g of glyphs) {
      expect(g.font, `${g.unicode} の書体`).toBe(f1.font);
      expect(g.size, `${g.unicode} の大きさ`).toBeCloseTo(10, 2);
      // /DA の「0 g」（§8.6.8：DeviceGray の 0）
      expect(g.color, `${g.unicode} の色`).toBe("DeviceGray 0");
      expect(g.upright, `${g.unicode} の向き`).toBe(true);
    }
    // 1行に、同じベースラインで、左から右へ
    expect(new Set(glyphs.map((g) => g.y.toFixed(2))).size, "ベースライン").toBe(1);
    glyphs.slice(1).forEach((g, i) => expect(g.x, `${g.unicode} の位置`).toBeGreaterThan(glyphs[i]!.x));
    // 字の高さ（大きさの 0.8 上・0.25 下）が欄の中
    const y = glyphs[0]!.y;
    expect(y - 0.8 * 10, "字の上").toBeGreaterThanOrEqual(dtop);
    expect(y + 0.25 * 10, "字の下").toBeLessThanOrEqual(dbottom);
    const left = glyphs[0]!.x - dx0;
    const last = glyphs[glyphs.length - 1]!;
    const right = dx1 - (last.x + last.adv);
    if (spec.q === 1) expect(Math.abs(left - right), `中央寄せ：左 ${left.toFixed(2)}・右 ${right.toFixed(2)}`).toBeLessThanOrEqual(0.5);
    else if (spec.q === 0) expect(left, `左寄せ：左 ${left.toFixed(2)}・右 ${right.toFixed(2)}`).toBeLessThan(right);
    else expect(right, `右寄せ：左 ${left.toFixed(2)}・右 ${right.toFixed(2)}`).toBeLessThan(left);
  });

  it.runIf(runs(name))(`${name}：§12.7.4.3 欄の中の、字の外は元の外観（地と枠）のまま（描画系5つ）`, async () => {
    // 字の所（送りの幅 × 大きさの 1.1 上・0.4 下、まわり 2 画素）だけを除く
    const near = glyphs.map((g) => pixelBox([g.x, FORM_H - g.y - 0.4 * g.size, g.x + g.adv, FORM_H - g.y + 1.1 * g.size], CROP, DPI, 2));
    expect(await differs(after, () => near), "欄の中の、字の外の違い").toEqual([]);
  }, 300_000);

  it.runIf(runs(name))(`${name}：取り消すと、値も描画も元に戻る`, async () => {
    expect(qpdfFields(undone).find((f) => f.name === spec.name)?.value, "qpdf").toBe(spec.value ?? "");
    expect(await differs(undone), "ページ全体の違い").toEqual([]);
  }, 300_000);
});

describe("欄の書体で書けない字（補う書体）", () => {
  // 欄の書体（/DA の F1）で書けない字は、渡した書体（画面は同梱の書体を、監査は監査役の AuditSans を addSimilarFont で渡す）で補う。
  // 根拠：2-1（入れた値を読み手が読める）・2-2（欄の書体で書ける字は欄の書体のまま）、補った字は知らせる（fill の fallback）。
  // 補った字の送りは、渡した書体の字の幅（AuditSans の hmtx、tests/fixtures/fonts/AuditSans.json）× /DA の大きさ。
  const spec = TEXT_FIELDS[0]!;
  const value = "Tokyo 東京";
  const name = `記入欄：${spec.name} に「${value}」を、欄の書体で書けない字だけ補って入れる`;
  it.runIf(runs(name))(name, async () => {
    const { doc, editor } = await fresh();
    expect(editor.addSimilarFont("audit-sans", "AuditSans", new Uint8Array(readFileSync(fileURLToPath(new URL("../fixtures/fonts/AuditSans.ttf", import.meta.url)))))).toBe(true);
    const r = editor.fill(spec.name, value, undefined, ["audit-sans"]);
    expect(r.changed, "入れたと答える").toBe(true);
    const missing = [...value].filter((ch) => ch !== " " && !canWrite("F1", ch));
    expect(missing, "見本：F1 で書けない字").toEqual(["東", "京"]);
    expect([...(r.fallback ?? new Map())].sort(), "補った字を知らせる").toEqual(missing.map((ch) => [ch, "AuditSans"]).sort());
    const after = save(doc);
    expect(qpdfFields(after).find((f) => f.name === spec.name)?.value, "qpdf").toBe(value);
    expect(pdfjsFields(after)[spec.name], "pdf.js").toBe(value);
    expect(mupdfFields(after)[spec.name], "MuPDF").toBe(value);
    const [dx0, dtop, dx1, dbottom] = device(spec.rect);
    const glyphs = (await tracePage(after, 1)).glyphs.filter((g) => g.x >= dx0 - 0.01 && g.x + g.adv <= dx1 + 0.01 && g.y > dtop && g.y < dbottom);
    expect(glyphs.map((g) => g.unicode).join(""), "MuPDF trace").toBe(value);
    const f1 = (await tracePage(original, 1)).glyphs.find((g) => g.unicode === spec.label[0] && g.size === 10)!.font;
    for (const g of glyphs) {
      expect(g.size, `${g.unicode} の大きさ`).toBeCloseTo(10, 2);
      expect(g.color, `${g.unicode} の色`).toBe("DeviceGray 0");
      if (missing.includes(g.unicode)) {
        expect(g.font, `${g.unicode} は補う書体`).not.toBe(f1);
        expect(g.adv, `${g.unicode} の送り`).toBeCloseTo((fontInfo("AuditSans").glyphs[g.unicode]!.advance / 1000) * 10, 2);
      } else expect(g.font, `${g.unicode} は欄の書体`).toBe(f1);
    }
    expect(new Set(glyphs.map((g) => g.y.toFixed(2))).size, "ベースライン").toBe(1);
    glyphs.slice(1).forEach((g, i) => expect(g.x, `${g.unicode} の位置`).toBeGreaterThan(glyphs[i]!.x));
    // 欄の外は同一、欄の中は字の所の外が元の外観のまま
    expect(await differs(after, () => [pixelBox(spec.rect, CROP, DPI, 1)]), "欄の外の違い").toEqual([]);
    const near = glyphs.map((g) => pixelBox([g.x, FORM_H - g.y - 0.4 * g.size, g.x + g.adv, FORM_H - g.y + 1.1 * g.size], CROP, DPI, 2));
    expect(await differs(after, () => near), "欄の中の、字の外の違い").toEqual([]);
  }, 300_000);
});

describe("チェックの欄（§12.7.5.2.3）", () => {
  const name = "記入欄：チェックを入れると、作者が入れていた文書と同じに描かれる";
  it.runIf(runs(name))(name, async () => {
    const { doc, editor } = await fresh();
    expect(editor.fill(CHECK.name, true).changed, "入れたと答える").toBe(true);
    const after = save(doc);
    const got = qpdfFields(after).find((f) => f.name === CHECK.name)!;
    expect([got.value, got.state], "qpdf の /V・/AS").toEqual([CHECK.on, CHECK.on]);
    expect(pdfjsFields(after)[CHECK.name], "pdf.js").toBe(CHECK.on);
    expect(mupdfFields(after)[CHECK.name], "MuPDF").toBe(CHECK.on);
    // 作者が初めから入れていた文書：元の /V・/AS を入った状態にしたもの（qpdf の JSON で書き換える）
    const json = JSON.parse(execFileSync("qpdf", ["--json=2", "--json-key=acroform", original], { encoding: "utf8" })) as { acroform: { fields: { fullname: string; object: string }[] } };
    const ref = json.acroform.fields.find((f) => f.fullname === CHECK.name)!.object;
    const obj = JSON.parse(execFileSync("qpdf", ["--json-output=2", "--json-key=qpdf", `--json-object=${ref.split(" ").slice(0, 2).join(",")}`, original], { encoding: "utf8" })) as { qpdf: [unknown, Record<string, { value: Record<string, unknown> }>] };
    const key = `obj:${ref}`;
    const value = obj.qpdf[1][key]!.value;
    value["/V"] = `/${CHECK.on}`;
    value["/AS"] = `/${CHECK.on}`;
    const update = join(dir, "check.json");
    writeFileSync(update, JSON.stringify({ qpdf: [{ jsonversion: 2 }, { [key]: { value } }] }));
    const authored = join(dir, "check-authored.pdf");
    execFileSync("qpdf", [original, `--update-from-json=${update}`, authored]);
    const want = new Map(await Promise.all(RENDERERS.map(async (r) => [r.name, (await r.render(authored, DPI))[0]!] as const)));
    const out = await Promise.all(
      RENDERERS.map(async (r) => {
        const [b] = await r.render(after, DPI);
        const d = difference(want.get(r.name)!, b!);
        return d.pixels === 0 ? null : `${r.name}：${d.pixels} 画素（${d.box!.join(",")}）`;
      }),
    );
    expect(out.filter((x) => x !== null), "作者が入れていた文書との違い").toEqual([]);
    expect(editor.undo()).toBe(true);
    expect(await differs(save(doc)), "取り消したあと、元との違い").toEqual([]);
  }, 300_000);
});

describe("入れられない値は、文書を変えずに断る", () => {
  const cases = [
    ["locked", "Changed", "readonly", "§12.7.4.1 表 227：ReadOnly の欄は変えない"],
    ["code", "12345", "length", "§12.7.5.3 表 233：MaxLen を超える"],
    ["name", "two\nlines", "lines", "§12.7.5.3 表 232：Multiline でない欄に改行"],
    ["nothing", "x", "missing", "その名前の欄がない"],
    // 欄の書体（/DA の F1。WinAnsiEncoding の単純なフォント）で書けない字。補う書体を渡していないので、書けない
    ["name", "東京", "font", "§12.7.4.3：/DA の書体で書けない字"],
  ] as const;
  for (const [field, value, reason, why] of cases) {
    const name = `記入欄：${field} に ${JSON.stringify(value)} は断る（${why}）`;
    it.runIf(runs(name))(name, async () => {
      const { doc, editor } = await fresh();
      const before = doc.save();
      expect(attempt(editor, field, value)).toEqual({ refused: reason });
      expect(Buffer.from(doc.save()).equals(Buffer.from(before)), "文書は変わらない").toBe(true);
      expect(editor.undo(), "取り消すものはない").toBe(false);
    });
  }
});
