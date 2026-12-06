// 合成フォント（CID フォント）の文字の取り出し：中国語・日本語・韓国語の定義済みの CMap。
// 根拠1：§9.7.5.2（表 116 の定義済み CMap で、文字コードを CID にする）、§9.7.6.2（コードの区切り）、
//        §9.10.2（定義済み CMap と Adobe の文字集合のフォントは、文字集合の UCS2 の CMap で CID から Unicode にする）、
//        §9.7.4.3（/DW：既定の字幅）、§9.4.4（字の位置）。
// 根拠3：poppler（pdftotext と poppler-data の CMap）が同じファイルから同じ文字列を読むこと。
// 文字列の符号化は、Node の TextDecoder（WHATWG Encoding。実装者のコードとは別の表）を逆に引いて作る。
// 使う字は、各符号化と Adobe の文字集合のどちらにもある全角の字だけ（半角は CMap ごとに扱いが違うので使わない）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPredefined, PdfDocument, predefinedResources, TextExtractor } from "@pdf-editor/core";
import { streamObject, writePdf } from "../lib/pdfwrite";
import { hex } from "../lib/util";

/** TextDecoder を総当たりで逆に引き、字 → バイト列の表を作る（2バイトのコードだけ） */
const encoders = new Map<string, Map<string, Uint8Array>>();
function encoderFor(label: string): Map<string, Uint8Array> {
  const cached = encoders.get(label);
  if (cached) return cached;
  const dec = new TextDecoder(label, { fatal: true });
  const table = new Map<string, Uint8Array>();
  for (let lead = 0x81; lead <= 0xfe; lead++) {
    for (let trail = 0x40; trail <= 0xfe; trail++) {
      const bytes = Uint8Array.from([lead, trail]);
      let s: string;
      try {
        s = dec.decode(bytes);
      } catch {
        continue;
      }
      if ([...s].length === 1 && !table.has(s)) table.set(s, bytes);
    }
  }
  encoders.set(label, table);
  return table;
}

function encode(text: string, scheme: string): { bytes: Uint8Array; codes: number } {
  if (scheme === "utf-16be") {
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i) >> 8, text.charCodeAt(i) & 0xff);
    return { bytes: Uint8Array.from(out), codes: text.length };
  }
  const table = encoderFor(scheme);
  const out: number[] = [];
  for (const ch of text) {
    const b = table.get(ch);
    if (!b) throw new Error(`${scheme} にない字: ${ch}`);
    out.push(...b);
  }
  return { bytes: Uint8Array.from(out), codes: [...text].length };
}

/** [CMap, 符号化, 文字集合（Ordering, Supplement）, 文字列] */
const CASES: [string, string, [string, number], string][] = [
  ["90ms-RKSJ-H", "shift_jis", ["Japan1", 6], "日本語の文書を直す。カタカナとひらがな、漢字。"],
  ["EUC-H", "euc-jp", ["Japan1", 6], "受け取った文書を、自分で作った文書のように。"],
  ["UniJIS-UTF16-H", "utf-16be", ["Japan1", 6], "見ている人の読み取りを正解にする。"],
  ["UniJIS-UCS2-H", "utf-16be", ["Japan1", 6], "書体にない字の字形を補う。"],
  ["GBK-EUC-H", "gbk", ["GB1", 5], "中文文本的测试，简体字。"],
  ["UniGB-UTF16-H", "utf-16be", ["GB1", 5], "简体中文的文档。"],
  ["KSCms-UHC-H", "euc-kr", ["Korea1", 2], "한국어문서를고친다。"],
  ["UniKS-UTF16-H", "utf-16be", ["Korea1", 2], "문서의글자를읽는다。"],
  ["ETen-B5-H", "big5", ["CNS1", 7], "中文測試，繁體字。"],
  ["UniCNS-UTF16-H", "utf-16be", ["CNS1", 7], "繁體中文的文件。"],
];

const SIZE = 12;
const X0 = 50;
const Y0 = 700;

function buildPdf(cmap: string, ordering: [string, number], bytes: Uint8Array): Uint8Array {
  const content = `BT /F1 ${SIZE} Tf ${X0} ${Y0} Td <${hex(bytes)}> Tj ET`;
  return writePdf([
    ["<< /Type /Catalog /Pages 2 0 R >>"],
    ["<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    ["<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"],
    streamObject("", content),
    [`<< /Type /Font /Subtype /Type0 /BaseFont /AuditCJK-${cmap} /Encoding /${cmap} /DescendantFonts [6 0 R] >>`],
    [`<< /Type /Font /Subtype /CIDFontType0 /BaseFont /AuditCJK /CIDSystemInfo << /Registry (Adobe) /Ordering (${ordering[0]}) /Supplement ${ordering[1]} >> /FontDescriptor 7 0 R /DW 1000 >>`],
    ["<< /Type /FontDescriptor /FontName /AuditCJK /Flags 4 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>"],
  ]);
}

function pdftotext(data: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "audit-cjk-"));
  try {
    const file = join(dir, "in.pdf");
    writeFileSync(file, data);
    return execFileSync("pdftotext", ["-enc", "UTF-8", "-raw", file, "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.each(CASES)("%s（%s）", (cmap, scheme, ordering, text) => {
  const { bytes, codes } = encode(text, scheme);
  const data = buildPdf(cmap, ordering, bytes);

  it("poppler が同じ文字列を読む（突き合わせの前提：ファイルと期待値の作り方が正しい）", () => {
    expect(pdftotext(data).replace(/\s+/g, "")).toBe(text);
  });

  it("字ごとに、元の文字列の字・/DW の送りでの位置になる", async () => {
    const doc = PdfDocument.load(data);
    // 定義済みの CMap と文字集合の表は、使う前に読み込む（公開された入口の約束。アプリも同じ手順）
    await loadPredefined(predefinedResources(doc));
    const page = doc.getPages()[0]!;
    const chars = new TextExtractor(doc).page(page.dict).chars;
    expect(chars.map((c) => c.text).join("")).toBe(text);
    expect(chars).toHaveLength(codes);
    chars.forEach((c, i) => {
      // Trm = [Tfs 0 0 Tfs 0 0] × Tm、Tm は Td の後に字ごとに w0 × Tfs（w0 = /DW ÷ 1000 = 1）ずつ進む
      const expected = [SIZE, 0, 0, SIZE, X0 + i * SIZE, Y0];
      c.matrix.forEach((v, j) => expect(v, `字 ${i} の行列 ${j}`).toBeCloseTo(expected[j]!, 9));
    });
  });
});
