import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// 検査対象の pdf-editor の場所は run.sh が PDF_EDITOR で渡す。
// 実装者の公開している入口（@pdf-editor/core）だけを使い、実装者のテストや設定は読まない。
const target = process.env.PDF_EDITOR;
if (!target) throw new Error("PDF_EDITOR が未設定。run.sh <pdf-editor のパス> から実行すること。");

export default defineConfig({
  resolve: {
    alias: { "@pdf-editor/core": resolve(target, "packages/core/src/index.ts") },
  },
  server: { fs: { allow: [resolve(target), resolve(".")] } },
  test: {
    // AUDIT_PENDING=1：既知の不一致（tests/requirements/known.ts）だけを回す。gate では回さない
    // tests/comfort（条件4：時間を測る）は、run.sh がほかのテストのあとに単独で回す（CPU の取り合いで遅く測らない）
    include: process.env.AUDIT_PENDING === "1" ? ["tests/requirements/**/*.test.ts", "tests/corpus/scenes.test.ts", "tests/crosscheck/signature.test.ts", "tests/comfort/**/*.test.ts"] : ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    // 結果が揺らがないよう、並列の順序に依存しない。
    sequence: { shuffle: false },
  },
});
