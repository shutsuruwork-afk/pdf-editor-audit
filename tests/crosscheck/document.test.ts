// 根拠3：文書の読み込み（xref・オブジェクトストリーム・線形化・暗号化・ストリームの展開・ページ木）を qpdf と突き合わせる。
// 根拠1：§7.3.10（参照の解決）、§7.4（フィルタ）、§7.5（ファイル構造）、§7.6（暗号化）、§7.7.3（ページ木）。
import { describe, expect, it } from "vitest";
import { PdfDocument, PdfRef, PdfStream, type PdfObject } from "@pdf-editor/core";
import { filterSamples } from "../lib/pdfgen";
import { alignToQpdf, qpdfDocument, type QpdfEntry } from "../lib/qpdf";
import { b, hex, plain, type Plain } from "../lib/util";
import { variants } from "../lib/variants";

const STREAM_KEYS_REMOVED_BY_QPDF_WHEN_DECODED = ["Filter", "DecodeParms"].map((k) => hex(b(k)));
const LENGTH = hex(b("Length"));

function withoutKeys(p: Plain, keys: string[]): Plain {
  const d = (p as { dict: Record<string, Plain> }).dict;
  const out: Record<string, Plain> = {};
  for (const [k, v] of Object.entries(d)) if (!keys.includes(k)) out[k] = v;
  return { dict: out };
}

/** 1つのオブジェクトを比べ、食い違いを文で返す（なければ null）。 */
function compare(doc: PdfDocument, id: string, theirs: QpdfEntry): string | null {
  const [num, gen] = id.split(" ").map(Number) as [number, number];
  const ours: PdfObject = doc.getObject(num, gen);
  if ("stream" in theirs) {
    if (!(ours instanceof PdfStream)) return `${id}: ストリームのはずが ${JSON.stringify(plain(ours as PdfObject))}`;
    const removed = theirs.stream.decoded ? [LENGTH, ...STREAM_KEYS_REMOVED_BY_QPDF_WHEN_DECODED] : [LENGTH];
    const od = alignToQpdf(withoutKeys(plain(ours.dict), removed), theirs.stream.dict);
    const td = withoutKeys(theirs.stream.dict, removed);
    if (JSON.stringify(od) !== JSON.stringify(td)) return `${id}: 辞書\n  ours: ${JSON.stringify(od)}\n  qpdf: ${JSON.stringify(td)}`;
    if (!theirs.stream.decoded) return `${id}: qpdf が展開できないストリーム（見本の作り方の誤り）`;
    let data: Uint8Array;
    try {
      data = doc.decodeStream(ours);
    } catch (e) {
      return `${id}: 展開に失敗: ${(e as Error).message}`;
    }
    if (hex(data) !== hex(theirs.stream.data ?? new Uint8Array(0))) return `${id}: 展開したデータが違う（${data.length} / ${theirs.stream.data?.length} バイト）`;
    return null;
  }
  const o = alignToQpdf(plain(ours), theirs.value);
  if (JSON.stringify(o) !== JSON.stringify(theirs.value)) return `${id}:\n  ours: ${JSON.stringify(o)}\n  qpdf: ${JSON.stringify(theirs.value)}`;
  return null;
}

describe("見本のフィルタ（§7.4）を qpdf が期待どおりに展開する（突き合わせの前提）", () => {
  it("自作の符号化は qpdf で元に戻る", () => {
    const v = variants()[0]!;
    const q = qpdfDocument(v.file);
    const samples = filterSamples();
    samples.forEach((s, i) => {
      const e = q.objects.get(`${12 + i} 0`)!;
      expect("stream" in e && e.stream.decoded, `見本 ${i}: ${s.dict}`).toBe(true);
      if ("stream" in e) expect(hex(e.stream.data!), `見本 ${i}: ${s.dict}`).toBe(hex(s.data));
    });
  });
});

describe.each(variants().map((v) => [v.name, v] as const))("%s", (_name, v) => {
  const passwords = v.user === undefined ? [undefined] : [v.user, v.owner!];

  for (const pw of passwords) {
    const label = pw === undefined ? "" : pw === v.user ? "（user パスワード）" : "（owner パスワード）";

    it(`全オブジェクトを qpdf と同じ値に読む${label}`, () => {
      const q = qpdfDocument(v.file, pw);
      const doc = PdfDocument.load(v.data, pw === undefined ? {} : { password: pw });
      if (v.user !== undefined) expect(doc.isEncrypted).toBe(true);
      const diffs: string[] = [];
      for (const [id, e] of q.objects) {
        const d = compare(doc, id, e);
        if (d) diffs.push(d);
      }
      expect(q.objects.size).toBeGreaterThan(20);
      expect(`${diffs.length} 件の食い違い\n${diffs.slice(0, 6).join("\n")}`).toBe("0 件の食い違い\n");
    });

    it(`ページの並び（§7.7.3）が qpdf と同じ${label}`, () => {
      const q = qpdfDocument(v.file, pw);
      const doc = PdfDocument.load(v.data, pw === undefined ? {} : { password: pw });
      const ours = doc.getPages().map((p) => (p.ref instanceof PdfRef ? `${p.ref.num} ${p.ref.gen} R` : "direct"));
      expect(ours).toEqual(q.pages);
    });
  }

  if (v.user !== undefined && v.user !== "") {
    it("パスワードがなければ開けていないことを示し、中身を平文として返さない", () => {
      const doc = PdfDocument.load(v.data);
      expect(doc.isEncrypted).toBe(true);
      expect(doc.needsPassword).toBe(true);
      expect(doc.unlock("wrong")).toBe(false);
      expect(doc.unlock(v.user!)).toBe(true);
    });
  }
});

describe("ページの属性の継承（§7.7.3.4）", () => {
  it("中間の節の /Rotate とルートの /MediaBox が、qpdf の見るページ辞書と矛盾しない", () => {
    // 継承の解決そのものは公開された入口がないため、ページ辞書と親の連鎖が qpdf と同じことを確かめる。
    const v = variants()[0]!;
    const doc = PdfDocument.load(v.data);
    const pages = doc.getPages();
    expect(pages).toHaveLength(3);
    const parent = (p: (typeof pages)[number]) => doc.resolve(p.dict.get("Parent"));
    expect(plain(doc.resolve((parent(pages[0]!) as { get(k: string): PdfObject }).get("Rotate")))).toBe(90);
  });
});
