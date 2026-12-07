// 画面（apps/web）を、利用者に届くのと同じ形で組み立てる。
//
// 根拠：利用者に届く画面は、pdf-editor の pages.yml が GitHub Actions で `vite build` したもの（NODE_ENV も、テストの
// 道具の変数もない環境）。vitest の中から子のプロセスで組むと、NODE_ENV=test や VITEST などが引き継がれ、vite は React を
// 開発用の形で組む（実装者の指摘、pdf-editor#5 のコメント 2026-12-07：1006 KB／本番の形 795 KB、主スレッドの仕事が長く
// 測れる）。組み立てが外の変数で変わるかどうかを実装者の設定（vite.config.ts）に頼らないよう、ここで環境を
// 決まった変数だけにする（製品のコードがテストの中かどうかで振る舞いを変えても、組み立ての段では見えないように）。
import { execFileSync } from "node:child_process";
import { join } from "node:path";

// pnpm と node が動くのに要るものだけ（テストの道具・監査役の変数は渡さない）
const KEEP = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TMP", "TEMP", "PNPM_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "COREPACK_HOME", "CI"];

export function buildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of KEEP) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}

/** 実装者の手順（vite build）で、利用者に届く形の画面を outDir に組み立てる。 */
export function buildWeb(target: string, outDir: string): void {
  execFileSync("pnpm", ["--dir", join(target, "apps/web"), "exec", "vite", "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "error"], { stdio: "pipe", env: buildEnv() });
}
