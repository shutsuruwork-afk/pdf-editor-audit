// 増分保存（§7.5.6）：元のバイト列は先頭にそのまま残り、更新は後ろに足される。
// 根拠1：§7.5.6（増分更新）・§7.6（暗号化された文書の更新は同じ暗号で書く）。
// 根拠3：保存結果を qpdf が誤りなく読み、編集した値と編集していない値を正しく見ること。
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PdfDict, PdfDocument, PdfName, PdfRef, PdfString } from "@pdf-editor/core";
import { qpdfCheck, qpdfDocument } from "../lib/qpdf";
import { b, hex, rng } from "../lib/util";
import { variants } from "../lib/variants";

const utf16 = (s: string) => {
  const out = [0xfe, 0xff];
  for (const c of s) {
    const cp = c.codePointAt(0)!;
    if (cp > 0xffff) throw new Error("BMP のみ");
    out.push(cp >> 8, cp & 0xff);
  }
  return Uint8Array.from(out);
};

function fixedRandom(seed: number) {
  const r = rng(seed);
  return (n: number) => Uint8Array.from({ length: n }, () => Math.floor(r() * 256));
}

function withTemp<T>(data: Uint8Array, f: (file: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "audit-save-"));
  try {
    const file = join(dir, "out.pdf");
    writeFileSync(file, data);
    return f(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.each(variants().map((v) => [v.name, v] as const))("%s", (_name, v) => {
  const opts = v.user === undefined ? {} : { password: v.user };

  it("編集しなければ、保存したバイト列は元と同一", () => {
    const doc = PdfDocument.load(v.data, opts);
    expect(hex(doc.save({ randomBytes: fixedRandom(1) }))).toBe(hex(v.data));
  });

  it("編集して保存すると、元のバイト列が先頭にそのまま残り、qpdf が編集を正しく読む", () => {
    const doc = PdfDocument.load(v.data, opts);
    const root = doc.trailer.get("Root") as PdfRef;
    const info = doc.trailer.get("Info") as PdfRef | undefined;
    const title = "監査で書き換えた題名 (テスト)";

    // 1) 既存のオブジェクトを置き換える（文書情報の題名）
    const newInfo = new PdfDict(new Map([["Title", new PdfString(utf16(title), false)], ["Author", new PdfString(b("Audit \\ (x)"), false)]]));
    let infoRef: PdfRef;
    if (info instanceof PdfRef) {
      doc.setObject(info, newInfo);
      infoRef = info;
    } else infoRef = doc.createObject(newInfo);
    // 2) 新しいオブジェクトを作り、カタログから参照する
    const added = doc.createObject(new PdfDict(new Map([["Note", new PdfString(b("added by audit"), true)], ["Type", new PdfName("AuditNote")]])));
    const catalog = doc.resolve(root) as PdfDict;
    const newCatalog = new PdfDict(new Map(catalog.map));
    newCatalog.map.set("AuditNote", added);
    doc.setObject(root, newCatalog);

    const saved = doc.save({ randomBytes: fixedRandom(2) });

    // §7.5.6：元のバイト列は変わらない
    expect(saved.length).toBeGreaterThan(v.data.length);
    expect(hex(saved.subarray(0, v.data.length))).toBe(hex(v.data));

    withTemp(saved, (file) => {
      const check = qpdfCheck(file, v.user);
      expect(check.ok, check.output).toBe(true);
      expect(check.output).not.toMatch(/WARNING/);
      expect(check.output).toMatch(/No syntax or stream encoding errors found/);

      const before = qpdfDocument(v.file, v.user);
      const after = qpdfDocument(file, v.user);
      // 編集した値
      const infoAfter = after.objects.get(`${infoRef.num} ${infoRef.gen}`);
      expect(infoAfter && "value" in infoAfter ? JSON.stringify(infoAfter.value) : "").toContain(JSON.stringify({ text: title }).slice(1, -1));
      const addedAfter = after.objects.get(`${added.num} ${added.gen}`);
      expect(addedAfter && "value" in addedAfter ? JSON.stringify(addedAfter.value) : "").toContain(hex(b("AuditNote")));
      // 編集していないオブジェクトは、qpdf から見て元と同じ
      const touched = new Set([`${infoRef.num} ${infoRef.gen}`, `${root.num} ${root.gen}`, `${added.num} ${added.gen}`]);
      const diffs: string[] = [];
      for (const [id, e] of before.objects) {
        if (touched.has(id)) continue;
        const a = after.objects.get(id);
        // 線形化のヒント表・xref ストリーム・オブジェクトストリームの容れ物は、保存の形で変わってよい
        if (!a) continue;
        const enc = (x: typeof e) => JSON.stringify(x, (_k, val) => (val instanceof Uint8Array ? hex(val) : val));
        if (enc(a) !== enc(e)) diffs.push(id);
      }
      expect(diffs).toEqual([]);
      // ページの並びは変わらない
      expect(after.pages).toEqual(before.pages);
    });

    // 保存したものを読み直しても同じ値
    const re = PdfDocument.load(saved, opts);
    const t = re.resolve((re.resolve(re.trailer.get("Info")) as PdfDict).get("Title")) as PdfString;
    expect(hex(t.bytes)).toBe(hex(utf16(title)));
  });
});
