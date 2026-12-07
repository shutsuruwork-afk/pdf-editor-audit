// gate の管理：製品のコードが「テストの中かどうか」を見ない。
//
// 根拠（2026-12-07 ユーザー）：「Gateを緩められるなら、それは意味がない」。製品のコードがテストの道具の印
// （環境変数・自動操作のブラウザの印）を見て振る舞いを変えると、gate と利用者で違うものが動き、指紋の管理では見えない
// （実装者の指摘、pdf-editor#6）。利用者に届く画面は pages.yml の `vite build` で組まれ、そこにはテストの道具の変数が
// ない（監査役は tests/lib/webbuild.ts で同じ形に組む）。製品のコード（各パッケージの src/ と画面の index.html）に、
// テストの中を見分ける手がかりが書かれていないことを確かめる。ここでは中身を検査に使わず、決まった印を探すだけ。
// 見つかったら、使い道を pdf-editor に audit の issue で示してもらい、監査役が判断する。
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const target = process.env.PDF_EDITOR!;

// テストの中を見分ける手がかり
const SIGNS: [RegExp, string][] = [
  [/process\s*\.\s*env/, "環境変数（process.env）"],
  [/\bVITEST\b|__vitest|import\s*\.\s*meta\s*\.\s*vitest/, "vitest の印"],
  [/navigator\s*\.\s*webdriver/, "自動操作のブラウザの印（navigator.webdriver）"],
  [/HeadlessChrome|__playwright|__pw_/i, "Playwright・ヘッドレスのブラウザの印"],
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|html)$/.test(name)) out.push(p);
  }
  return out;
}

describe("gate の管理：製品のコードはテストの中かどうかを見ない", () => {
  it("各パッケージの src/ と画面の index.html に、テストの道具の印がない", () => {
    const files: string[] = [];
    for (const group of ["packages", "apps"]) {
      const root = join(target, group);
      if (!existsSync(root)) continue;
      for (const pkg of readdirSync(root)) {
        const src = join(root, pkg, "src");
        if (existsSync(src)) walk(src, files);
        const html = join(root, pkg, "index.html");
        if (existsSync(html)) files.push(html);
      }
    }
    expect(files.length).toBeGreaterThan(50);
    const found: string[] = [];
    for (const f of files) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, i) => {
        for (const [re, what] of SIGNS) if (re.test(line)) found.push(`${relative(target, f)}:${i + 1}　${what}`);
      });
    }
    expect(found.join("\n")).toBe("");
  });
});
