// 白紙の一枚（@pdf-editor/core の createBlankPdf）：何も描かれていない1ページの、普通の PDF であること。
// 根拠1：§7.5（ファイルの構造：ヘッダー・相互参照表・トレーラー）、§7.7.2（カタログ）、§7.7.3（ページ木。
//   ページの MediaBox は必須で、紙の大きさを既定のユーザー空間の単位で表す：Table 31）。
// 根拠3：qpdf --check が誤りも警告もなく読み、qpdf・pdfinfo・MuPDF が同じ1ページ・同じ大きさと読み、
//   描画系5つ（poppler・MuPDF・Ghostscript・pdf.js・PDFium）が全画素を白に描く。
// 根拠2：docs/product/document-authoring.md「白紙から作る」：作った白紙は、ほかの PDF と同じ入口で開いて字を足せる。
//   足した字は3つの読み手で読むと入れた文字列になる（requirements.md 2-1 の読み方を足した字に）。
// 大きさは、既定（A4）と、監査役が選んだもの（米国の Letter・正方形・縦長・横長）と、固定の種で選んだ小数のもの。
// 受け付ける大きさの範囲は製品の決めごとなので、範囲そのものは確かめない（受け付けたものが正しいことだけを見る）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { addToPage, createBlankPdf } from "@pdf-editor/core";
import { openForEdit } from "../lib/editing";
import { qpdfCheck, qpdfDocument } from "../lib/qpdf";
import { RENDERERS, renderBytes } from "../lib/render";
import { mupdfGlyphs, pdfjsText, popplerText, squash } from "../lib/trace";
import { fixedRandom, hex, rng } from "../lib/util";

interface Sheet {
  readonly name: string;
  readonly size?: { width: number; height: number };
}
const A4 = { width: 595.28, height: 841.89 };
const r = rng(20261217);
/** 小数2桁の大きさ（36〜2000 ポイント） */
const pick = () => Math.round((36 + r() * 1964) * 100) / 100;
const SHEETS: readonly Sheet[] = [
  { name: "既定（A4）" },
  { name: "Letter", size: { width: 612, height: 792 } },
  { name: "正方形", size: { width: 300, height: 300 } },
  { name: "縦長", size: { width: 100, height: 1500 } },
  { name: "横長", size: { width: 1191, height: 420.5 } },
  ...[0, 1, 2].map((i) => ({ name: `小数 ${i + 1}`, size: { width: pick(), height: pick() } })),
];

function withFile<T>(data: Uint8Array, f: (file: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "audit-blank-"));
  try {
    const file = join(dir, "in.pdf");
    writeFileSync(file, data);
    return f(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 数（qpdf の JSON の値） */
const num = (p: unknown): number => {
  if (typeof p === "number") return p;
  if (p && typeof p === "object" && "num" in p) return Number((p as { num: unknown }).num);
  if (p && typeof p === "object" && "real" in p) return Number((p as { real: unknown }).real);
  throw new Error(`数でない：${JSON.stringify(p)}`);
};

describe.each(SHEETS.map((s) => [s.name, s] as const))("白紙：%s", (_n, s) => {
  const want = s.size ?? A4;
  const data = s.size ? createBlankPdf(s.size) : createBlankPdf();

  it("§7.5 qpdf --check が誤りも警告もなく読む", () => {
    const c = withFile(data, (f) => qpdfCheck(f));
    expect(c.ok, c.output).toBe(true);
    expect(c.output).toContain("No syntax or stream encoding errors found");
    expect(c.output).not.toMatch(/WARNING/u);
  });

  it("§7.5.2 ヘッダーは %PDF-1.x か %PDF-2.0 で始まる", () => {
    expect(new TextDecoder("latin1").decode(data.subarray(0, 8))).toMatch(/^%PDF-(1\.[0-7]|2\.0)$/u);
  });

  it("§7.7.3 ページは1つ、MediaBox は [0 0 幅 高さ]（qpdf・pdfinfo・MuPDF が同じに読む）", () => {
    withFile(data, (f) => {
      const d = qpdfDocument(f);
      expect(d.pages.length).toBe(1);
      const json = JSON.parse(execFileSync("qpdf", ["--json=2", "--json-key=pages", "--json-key=qpdf", f], { encoding: "utf8" })) as {
        qpdf: [unknown, Record<string, { value?: Record<string, unknown> }>];
      };
      const objs = json.qpdf[1];
      const page = Object.entries(objs).find(([, o]) => (o.value as { "/Type"?: string } | undefined)?.["/Type"] === "/Page")?.[1].value;
      expect(page, "ページのオブジェクト").toBeDefined();
      // MediaBox は §7.7.3.4 で継承できるので、ページになければ親から
      let box = page!["/MediaBox"] as unknown;
      if (box === undefined) {
        const parent = objs[`obj:${String(page!["/Parent"])}`]?.value;
        box = parent?.["/MediaBox"];
      }
      expect(Array.isArray(box), `MediaBox：${JSON.stringify(box)}`).toBe(true);
      const mb = (box as unknown[]).map(num);
      expect(mb).toEqual([0, 0, want.width, want.height]);
      // pdfinfo（poppler）：小数2桁で出す
      const info = execFileSync("pdfinfo", [f], { encoding: "utf8" });
      const m = /Page size:\s+([\d.]+) x ([\d.]+) pts/u.exec(info);
      expect(m, info).not.toBeNull();
      expect(Math.abs(Number(m![1]) - want.width)).toBeLessThanOrEqual(0.005);
      expect(Math.abs(Number(m![2]) - want.height)).toBeLessThanOrEqual(0.005);
      expect(info).toMatch(/Pages:\s+1\n/u);
      // MuPDF：直さずに読めること（壊れたファイルを直して読むと、mutool は stderr に知らせる）
      const mu = execFileSync("mutool", ["info", f], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      expect(mu).toMatch(/Pages:\s*1\b/u);
      let err = "";
      try {
        execFileSync("mutool", ["show", f, "trailer"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        err = String((e as { stderr?: string }).stderr ?? e);
      }
      expect(err).toBe("");
    });
  });

  it("描画系5つが、ページの全画素を白に描く（何も描かれていない）", async () => {
    // 長い辺が 400 画素ほどになる解像度
    const dpi = Math.max(4, Math.floor((400 * 72) / Math.max(want.width, want.height)));
    await Promise.all(
      RENDERERS.map(async (rd) => {
        const pages = await renderBytes(rd, data, dpi);
        expect(pages.length, `${rd.name}：ページの数`).toBe(1);
        const p = pages[0]!;
        // 描いた大きさが紙の大きさ（解像度での丸めの差は 1 画素まで）
        expect(Math.abs(p.width - (want.width * dpi) / 72), `${rd.name}：幅 ${p.width}`).toBeLessThanOrEqual(1);
        expect(Math.abs(p.height - (want.height * dpi) / 72), `${rd.name}：高さ ${p.height}`).toBeLessThanOrEqual(1);
        let notWhite = 0;
        for (const v of p.data) if (v !== 255) notWhite++;
        expect(notWhite, `${rd.name}：白でない値`).toBe(0);
      }),
    );
  }, 300_000);

  it("ほかの PDF と同じ入口で開け、何もしないで保存するとバイト列は同じ", async () => {
    const { doc, editor } = await openForEdit(data);
    expect(editor.pageCount).toBe(1);
    expect(doc.getPages().length).toBe(1);
    expect(editor.page(0).lines.length).toBe(0);
    expect(hex(doc.save({ randomBytes: fixedRandom(3) }))).toBe(hex(data));
  });

  it("2-1 足した字は、pdftotext・MuPDF・pdf.js で読むと入れた文字列になり、qpdf --check が通る", async () => {
    const font = new Uint8Array(readFileSync(fileURLToPath(new URL("../fixtures/fonts/AuditSans.ttf", import.meta.url))));
    const text = "Audit 17";
    // ページの幅に収まる大きさ（AuditSans の字の送りは 1 em 以下）
    const at = { x: 10, y: want.height / 2 };
    const size = Math.min(12, (want.width - 2 * at.x) / text.length);
    const { doc } = await openForEdit(data);
    const res = addToPage(doc, 0, [{ kind: "text", x: at.x, y: at.y, text, size, font }]);
    if (!res.ok) throw new Error(`書き足せない：${res.reason}（${res.message}）`);
    const saved = doc.save({ randomBytes: fixedRandom(5) });
    withFile(saved, (f) => expect(qpdfCheck(f).ok).toBe(true));
    // 字の範囲：送りの和は大きさ × 字数より小さい
    const box: [number, number, number, number] = [at.x - 2, at.y - size, at.x + size * text.length + 2, at.y + size * 1.5];
    expect(squash(popplerText(saved, 1, box, want.height))).toBe(text);
    expect(mupdfGlyphs(saved, 1).map((g) => g.unicode).join("").replace(/\s/gu, "")).toBe(text.replace(/\s/gu, ""));
    expect(squash(pdfjsText(saved)[0]!.map((t) => t.str).join(" "))).toBe(text);
  }, 120_000);
});
