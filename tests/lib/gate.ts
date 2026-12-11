// pdf-editor の gate のうち、実装者のリポジトリにある検査（pnpm gate）を監査役の管理下に置くための部品。
//
// 根拠（2026-12-07 ユーザー）：「gate はこちらで管理する」「付け足すことを許可させ、承認、管理はこちら。
// 付け足されたテストは、そのまま許可する。ただ、毎回の定期実行で、毎回自分の管理下に入れる」。
// 同日、ユーザーは「Gateを緩められるなら、それは意味がない」とした。そこで：
//   - 管理する：実装者の gate のテストのうち、gate にあたる検査（壊れた入力・仕様の適合テスト・外の元データとの整合・
//     独立した実装との突き合わせ・実在のPDFでの読み取りと直し・画面の表示）すべてと、それが使う補助・道具・見本・
//     基準表、gate の仕組み。一覧（gate/managed.json）に指紋（SHA-256）と scripts の文字列を載せ、gate の中で承認どおりかを
//     確かめる（tests/gate/managed.test.ts）。変わった・消えたら gate を止め、監査役が中身を見て承認したら一覧を直す。
//   - 「ファイルごとの今日の結果」の表で判定する検査は、良くなるたびに表の書き換え（＝承認）が要る。そこで監査側が
//     同じ公開のPDF群で、要件と独立した実装を根拠に「満たす／既知の不一致」で判定する検査を作って置き換えていく
//     （良くなれば自動で通り、満たしていたものが崩れたときだけ止まる）。置き換えた範囲の実装者のテストは left に移す。
//   - 管理しないもの（一覧の left）：実装者が自分の機能を確かめるテスト（gate にあたらない。要件は監査が確かめる）と、
//     監査側の検査に置き換え終えたもの。
//   - 一覧にも left にもない gate のテストを足すのは自由（pnpm gate がそのまま回す）。毎日の監査で中身を見て、
//     管理するか left にするかを決める。
//
// 監査テストとしての独立性：gate の中では、実装者のファイルの中身を検査に「使わない」。指紋を取るだけ。
// 補助をたどるために読むのは、一覧の候補を作るとき（tools/gate-list.ts、監査役が手で回す）だけ。
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

export const MANIFEST = fileURLToPath(new URL("../../gate/managed.json", import.meta.url));

export interface Approval {
  commit: string;
  date: string;
  note: string;
}

export interface Manifest {
  about: string;
  // 承認した pdf-editor の版（どの版を見て一覧にしたか）
  approved: Approval[];
  // パス → 承認した指紋（ふつうは1つ。前もって承認した変更があると2つ以上）
  files: Record<string, string[]>;
  // "package.json#gate" → 承認した scripts の文字列
  scripts: Record<string, string[]>;
  // 管理しないと決めた gate のテスト → 理由
  left: Record<string, string>;
  // 規則（"dir/${…}" の dir の中身）では候補に入るが、管理しないと決めたファイル → 理由。共通の補助の型（例：
  // `../corpus/${kind}-${shard}.tsv`）が拾う基準表のうち、left のテストだけが読むもの。管理するテストの中身は
  // 承認なしに変えられないので、それが新たにこれを読むことはない（読むように変えるには承認が要る）
  released?: Record<string, string>;
}

export const readManifest = (): Manifest => JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;

export const ABSENT = "absent";

export const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * "package.json#gate" の形の名前から、その scripts の文字列を読む（ファイル・項目がなければ undefined）。
 * "package.json@pnpm" の形は、その項目（scripts の外）を JSON にしたもの（なければ "null"。足されたことも分かるように）。
 */
export function scriptOf(target: string, key: string): string | undefined {
  const field = key.includes("@") ? key.split("@") : undefined;
  const [file, name] = (field ?? key.split("#")) as [string, string];
  const path = join(target, file);
  if (!existsSync(path)) return undefined;
  const pkg = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> & { scripts?: Record<string, string> };
  if (field) return JSON.stringify(pkg[name] ?? null);
  return pkg.scripts?.[name];
}

export interface Difference {
  path: string;
  what: "消えた" | "変わった";
  detail?: string;
}

/** 一覧のものが承認どおりかを見る。食い違いを返す（なければ空）。 */
export function compare(target: string, manifest: Manifest): Difference[] {
  const out: Difference[] = [];
  for (const [path, hashes] of Object.entries(manifest.files)) {
    const full = join(target, path);
    // "absent"：ないことを承認したもの（足されると gate の動きが変わりうる。例：.npmrc の node-options）
    if (!existsSync(full)) {
      if (!hashes.includes(ABSENT)) out.push({ path, what: "消えた" });
    } else if (statSync(full).isDirectory()) out.push({ path, what: "変わった", detail: "ファイルではなくフォルダ" });
    else {
      const h = sha256(full);
      if (!hashes.includes(h)) out.push({ path, what: "変わった", detail: `sha256 ${h}` });
    }
  }
  for (const [key, values] of Object.entries(manifest.scripts)) {
    const v = scriptOf(target, key);
    if (v === undefined) out.push({ path: key, what: "消えた" });
    else if (!values.includes(v)) out.push({ path: key, what: "変わった", detail: JSON.stringify(v) });
  }
  return out;
}

// ---- 候補を出す（監査役が一覧を更新するときに使う。gate の中では使わない） -------------------------------

// gate の仕組み：これが変わると、何がどう回るかが変わる
// （.github/workflows/promote.yml は 2026-12-08 から gate ではない。main への入口は監査リポジトリの gate.yml）
const MACHINERY = [
  "scripts/corpus.sh",
  "scripts/fonts.mts", // corpus.sh が呼び、gate が使う書体を取る（pdf-editor#6）
  "scripts/documents.mts", // corpus.sh が呼び、対象の文書を取って sha256 で確かめる（2026-12-11 に足した：一覧から漏れていた）
  "pnpm-workspace.yaml",
  ".npmrc",
  "packages/core/test/corpus/sources.json", // 実在のPDF・pdf.js の表を取る版
  "packages/core/test/tools/requirements.txt", // 独立した実装（pikepdf・fontTools）の版
];
const CODE = /\.(ts|mts|cts|js|mjs|cjs|py)$/;

const tracked = (target: string): string[] =>
  execFileSync("git", ["-C", target, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\0").filter(Boolean);

const isProduct = (path: string) => /(^|\/)src\//.test(path);

/** 相対パスの文字列を、ファイルに解決する（拡張子の省略・index を補う）。 */
function resolveRelative(files: Set<string>, from: string, spec: string): string | undefined {
  const base = normalize(join(dirname(from), spec)).replace(/\/$/, "");
  const tries = [base, ...[".ts", ".mts", ".js", ".mjs", ".json"].map((e) => base + e), ...[".ts", ".js"].map((e) => `${base}/index${e}`)];
  // import "./x.js" で x.ts を指す書き方
  if (/\.js$/.test(base)) tries.push(base.replace(/\.js$/, ".ts"));
  if (/\.mjs$/.test(base)) tries.push(base.replace(/\.mjs$/, ".mts"));
  return tries.find((t) => files.has(t));
}

export interface Candidates {
  files: string[];
  // gate の仕組みのうち、今はないもの（ないことを承認する）
  absent: string[];
  scripts: Record<string, string>;
  // 一覧にも left にもない gate のテスト（足されたもの）
  added: string[];
}

/**
 * 管理する gate のテスト（tests）から、規則どおりに管理下に入れる候補を出す：
 *   テストと、そこから相対パスでたどれるファイル（import・new URL(…, import.meta.url)・"dir/${…}" の dir の中身。
 *   src/ の下＝製品のコード、検査される側は入れない）、gate の仕組み、package.json の scripts。
 */
export function candidates(target: string, tests: string[], left: string[], released: string[] = []): Candidates {
  const all = tracked(target);
  const files = new Set(all);
  const picked = new Set<string>(tests.filter((t) => files.has(t)));
  const queue = [...picked];
  const freed = new Set(released);
  while (queue.length) {
    const f = queue.shift()!;
    if (!CODE.test(f)) continue;
    const text = readFileSync(join(target, f), "utf8");
    const take = (hit: string | undefined) => {
      if (!hit || isProduct(hit) || picked.has(hit) || freed.has(hit) || hit.endsWith(".md")) return;
      picked.add(hit);
      queue.push(hit);
    };
    // "./x"・"../x"
    for (const m of text.matchAll(/["'`](\.{1,2}\/[^"'`$\n]*)["'`]/g)) take(resolveRelative(files, f, m[1]!));
    // new URL("corpus/x.tsv", import.meta.url)
    for (const m of text.matchAll(/new URL\(\s*["'`]([^"'`$\n]+)["'`]\s*,\s*import\.meta\.url/g)) take(resolveRelative(files, f, m[1]!.startsWith(".") ? m[1]! : `./${m[1]!}`));
    // `fixtures/${name}`・`../corpus/edit-${shard}.tsv`：その dir の直下で、名前が前の部分で始まるファイルすべて
    for (const m of text.matchAll(/["'`]((?:\.{1,2}\/)*[\w.-]+(?:\/[\w.-]*)*)\$\{/g)) {
      if (!m[1]!.includes("/")) continue;
      // join は終わりの "/" を残すので、いったん外してから付け直す（`../corpus/${kind}-…` が "corpus//" にならないように）
      const prefix = normalize(join(dirname(f), m[1]!)).replace(/\/$/, "") + (m[1]!.endsWith("/") ? "/" : "");
      if (prefix.startsWith("..")) continue;
      const dir = prefix.slice(0, prefix.lastIndexOf("/") + 1);
      for (const g of all) if (g.startsWith(prefix) && !g.slice(dir.length).includes("/")) take(g);
    }
    // "../corpus/reading/"：dir の下のファイルすべて
    for (const m of text.matchAll(/["'`](\.{1,2}\/[^"'`$\n]*\/)["'`]/g)) {
      const dir = normalize(join(dirname(f), m[1]!)).replace(/\/$/, "") + "/";
      if (dir.startsWith("..") || dir === "./") continue;
      for (const g of all) if (g.startsWith(dir)) take(g);
    }
  }
  for (const f of MACHINERY) if (files.has(f)) picked.add(f);
  const absent = MACHINERY.filter((f) => !files.has(f) && !existsSync(join(target, f)));
  const packages = all.filter((f) => /^(apps|packages)\/[^/]+\/package\.json$/.test(f)).map((f) => dirname(f)).sort();
  for (const p of packages) for (const f of all) if (new RegExp(`^${p}/vitest\\.config\\.[cm]?[jt]s$`).test(f)) picked.add(f);
  // 型検査（pnpm -r typecheck）の強さを決める tsconfig と、道具そのものに手を入れる patches（pdf-editor#6）
  for (const f of all) if (/^((apps|packages)\/[^/]+\/)?tsconfig[^/]*\.json$/.test(f) || f.startsWith("patches/")) picked.add(f);
  const scripts: Record<string, string> = {};
  const want: [string, string][] = [["package.json", "gate"], ...packages.flatMap((p) => ["test", "typecheck", "build"].map((s) => [`${p}/package.json`, s] as [string, string]))];
  for (const [file, name] of want) {
    const v = scriptOf(target, `${file}#${name}`);
    if (v !== undefined) scripts[`${file}#${name}`] = v;
  }
  // 道具の上書き・手入れ（overrides・patchedDependencies など）。今はなくても、足されたら分かるように
  for (const file of ["package.json", ...packages.map((p) => `${p}/package.json`)]) scripts[`${file}@pnpm`] = scriptOf(target, `${file}@pnpm`)!;
  const known = new Set([...tests, ...left]);
  const added = all.filter((f) => /\.gate\.test\.ts$/.test(f) && !known.has(f)).sort();
  return { absent, files: [...picked].filter((f) => existsSync(join(target, f)) && statSync(join(target, f)).isFile()).sort(), scripts, added };
}

export const managedTests = (m: Manifest): string[] => Object.keys(m.files).filter((f) => /\.gate\.test\.ts$/.test(f));
