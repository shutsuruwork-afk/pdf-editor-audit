// 壊れたファイルでも、読み込み・オブジェクトの取得・ストリームの展開・ページ木の走査・保存が止まり、
// 失敗は宣言されたエラー（PdfError）で返ること。
// 根拠3：qpdf は同じ壊れたファイルで止まる（この中で確かめる）。根拠1：§7.5 の構造は入力側が自由に壊せる。
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PdfDict, PdfDocument, PdfError, PdfStream } from "@pdf-editor/core";
import { rng } from "../lib/util";
import { variants } from "../lib/variants";

function exercise(data: Uint8Array, password?: string): void {
  const guard = (f: () => void) => {
    try {
      f();
    } catch (e) {
      if (!(e instanceof PdfError)) throw new Error(`PdfError 以外の失敗: ${(e as Error)?.constructor?.name}: ${(e as Error)?.message}`);
    }
  };
  let doc: PdfDocument | null = null;
  guard(() => {
    doc = PdfDocument.load(data, password === undefined ? {} : { password });
  });
  if (!doc) return;
  const d = doc as PdfDocument;
  for (const [num] of d.entries) {
    if (num > 5000) break;
    guard(() => {
      const o = d.getObject(num, 0);
      if (o instanceof PdfStream) d.decodeStream(o);
    });
  }
  guard(() => void d.getPages());
  guard(() => {
    const root = d.trailer.get("Root");
    if (root && typeof root === "object" && "num" in root) {
      d.setObject(root, new PdfDict());
      d.save({ randomBytes: (n) => new Uint8Array(n) });
    }
  });
}

function mutate(src: Uint8Array, r: () => number): Uint8Array {
  const out = Array.from(src);
  const n = 1 + Math.floor(r() * 12);
  for (let i = 0; i < n; i++) {
    const at = Math.floor(r() * out.length);
    const op = r();
    if (op < 0.4) out[at] = Math.floor(r() * 256);
    else if (op < 0.6) out.splice(at, Math.floor(r() * 64));
    else if (op < 0.8) out.splice(at, 0, ...out.slice(Math.floor(r() * out.length), Math.floor(r() * out.length)).slice(0, 256));
    else out.splice(at, 0, ...Array.from("0 0 R 99999 0 obj << /Length 999999999 >> stream xref trailer startxref 1", (c) => c.charCodeAt(0)).slice(0, Math.floor(r() * 80)));
  }
  return Uint8Array.from(out);
}

describe("壊したファイル（種 20261205）", () => {
  it.each(variants().map((v, i) => [v.name, v, i] as const))("%s を 150 通りに壊しても止まり、PdfError 以外で失敗しない", (_n, v, i) => {
    const r = rng(20261205 + i);
    for (let k = 0; k < 150; k++) exercise(mutate(v.data, r), v.user);
  });

  it("qpdf も同じように壊したファイルで止まる（シグナルで落ちない）", () => {
    const dir = mkdtempSync(join(tmpdir(), "audit-broken-"));
    try {
      const r = rng(20261205);
      const v = variants()[2]!;
      for (let k = 0; k < 20; k++) {
        const f = join(dir, `b${k}.pdf`);
        writeFileSync(f, mutate(v.data, r));
        try {
          execFileSync("qpdf", ["--check", f], { stdio: "pipe", timeout: 60_000 });
        } catch (e) {
          expect((e as { signal: string | null }).signal).toBeNull();
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("循環と巨大な宣言", () => {
  const mk = (body: string, trailer: string) => {
    const head = "%PDF-1.7\n";
    const xref = head.length + body.length;
    return new TextEncoder().encode(`${head}${body}xref\n0 1\n0000000000 65535 f \ntrailer\n${trailer}\nstartxref\n${xref}\n%%EOF\n`);
  };
  it("ページ木の循環（Kids が自分を指す）", () => {
    exercise(mk("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [2 0 R] /Count 1 >>\nendobj\n", "<< /Size 3 /Root 1 0 R >>"));
  });
  it("参照の連鎖の循環（1 0 R が 2 0 R を、2 0 R が 1 0 R を指す）", () => {
    exercise(mk("1 0 obj\n2 0 R\nendobj\n2 0 obj\n1 0 R\nendobj\n", "<< /Size 3 /Root 1 0 R >>"));
  });
  it("/Prev が自分の xref を指す", () => {
    const body = "1 0 obj\n<< /Type /Catalog >>\nendobj\n";
    const head = "%PDF-1.7\n";
    const x = head.length + body.length;
    const data = new TextEncoder().encode(`${head}${body}xref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R /Prev ${x} >>\nstartxref\n${x}\n%%EOF\n`);
    exercise(data);
  });
  it("/Size と /Length が巨大", () => {
    exercise(mk("1 0 obj\n<< /Length 99999999999 >>\nstream\nabc\nendstream\nendobj\n", "<< /Size 999999999999 /Root 1 0 R >>"));
  });
});
