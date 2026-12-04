// 壊れた・悪意のある入力でも、止まって、結果か宣言されたエラー（PdfSyntaxError）を返すこと。
// 根拠3：独立した実装（qpdf）は同じ入力で止まり、結果かエラーを報告する（この中で確かめる）。
// 根拠1：§7.3 の文法は入れ子の深さや長さに上限を置かないので、深さや長さは入力側が自由に作れる。
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PdfSyntaxError, parseObject } from "@pdf-editor/core";
import { buildPdf } from "../lib/qpdf";
import { b, rng } from "../lib/util";

/** 返るか、PdfSyntaxError を投げるか。それ以外（スタック溢れなど）は不合格。 */
function outcome(data: Uint8Array): "ok" | "syntax-error" {
  try {
    parseObject(data);
    return "ok";
  } catch (e) {
    if (e instanceof PdfSyntaxError) return "syntax-error";
    throw new Error(`PdfSyntaxError 以外の失敗: ${(e as Error)?.constructor?.name}: ${(e as Error)?.message}`);
  }
}

/** qpdf が止まる（シグナルで落ちない）ことを確かめる。 */
function qpdfTerminates(src: string): void {
  const dir = mkdtempSync(join(tmpdir(), "audit-qpdf-"));
  try {
    const file = join(dir, "in.pdf");
    writeFileSync(file, buildPdf([src]));
    try {
      execFileSync("qpdf", ["--check", file], { stdio: "pipe", timeout: 60_000 });
    } catch (e) {
      const err = e as { status: number | null; signal: string | null };
      expect(err.signal).toBeNull();
      expect(err.status).not.toBeNull();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const DEEP = 100_000;

describe("深い入れ子", () => {
  for (const [label, open] of [["配列", "["], ["辞書", "<</K "]] as const) {
    it(`${label}を ${DEEP} 段入れ子にしても止まる`, () => {
      const src = open.repeat(DEEP);
      qpdfTerminates(src);
      expect(["ok", "syntax-error"]).toContain(outcome(b(src)));
    });
    it(`${label}を ${DEEP} 段入れ子にして閉じても止まる`, () => {
      const close = open === "[" ? "]" : ">>";
      const src = open.repeat(DEEP) + "1" + close.repeat(DEEP);
      qpdfTerminates(src);
      expect(["ok", "syntax-error"]).toContain(outcome(b(src)));
    });
  }
});

describe("長い入力", () => {
  const big = 8 * 1024 * 1024;
  it("8MiB のリテラル文字列", () => {
    expect(outcome(b(`(${"a".repeat(big)})`))).toBe("ok");
  });
  it("8MiB の16進文字列", () => {
    expect(outcome(b(`<${"0".repeat(big)}>`))).toBe("ok");
  });
  it("8MiB の名前", () => {
    expect(outcome(b(`/${"N".repeat(big)}`))).toBe("ok");
  });
  it("要素 100万個の配列", () => {
    expect(outcome(b(`[${"1 ".repeat(1_000_000)}]`))).toBe("ok");
  });
  it("閉じない文字列・配列・辞書・16進文字列", () => {
    for (const s of ["(abc", "[1 2", "<</A 1", "<4142", "(a(b(c", "/"]) expect(["ok", "syntax-error"]).toContain(outcome(b(s)));
  });
});

describe("でたらめなバイト列（種 20261204）", () => {
  it("2万個の入力のどれでも止まり、PdfSyntaxError 以外で失敗しない", () => {
    const r = rng(20261204);
    const alphabet = b("[]<>()/{}%\\#0123456789.+-RnulltrfasoebjEO \r\n\t\x00\x0c");
    for (let i = 0; i < 20_000; i++) {
      const len = Math.floor(r() * 64);
      const data = new Uint8Array(len);
      for (let j = 0; j < len; j++) data[j] = r() < 0.7 ? alphabet[Math.floor(r() * alphabet.length)]! : Math.floor(r() * 256);
      outcome(data);
    }
  });
});
