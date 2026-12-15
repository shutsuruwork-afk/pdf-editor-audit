// gate を何台かの機械に分けて同時に回すための割り振り（.github/workflows/gate.yml の plan の段）。
//
// 根拠（2026-12-15 ユーザー）：「同じテストの内容、信頼性で、かかる時間を三分の一にできない？」。
// 1台の機械で順に回すと、実装者の pnpm gate（約30分）と監査テスト（約20分）で50分ほどかかる。中身は変えずに、
// テストのファイルを機械ごとに分けて同時に回す。何を回すかは変えない：
//   - 実装者の gate（package.json の gate）は `bash scripts/corpus.sh && pnpm -r typecheck && GATE=1 pnpm -r test && pnpm -r build`。
//     これを、packages/core の `GATE=1 vitest run` のファイルを core-1〜n に分け、残り（corpus.sh・typecheck・core 以外の
//     パッケージの test・build）を rest で回す。gate の文字列や test の文字列が変わったら、分け方が同じ中身にならないので止める
//     （どちらも監査役の管理下。承認するときにこの分け方を合わせる）。
//   - 監査テスト（run.sh）は、tests/comfort 以外のファイルを audit-1〜n に分け、tests/comfort（条件4：時間を測る）は
//     comfort の機械で単独で回す（前と同じく、ほかの検査と CPU を取り合わない）。
// 割り振りは、ファイルの一覧（それぞれの vitest が数えるもの）を、前に測った時間（gate/timings.json）で釣り合うように
// 分ける（長いものから順に、いちばん空いている機械へ）。どのファイルもちょうど1つの機械に入ること、各機械の vitest が
// 渡したファイルだけを数えることを、ここで確かめる。
//
// 使い方：node tools/gate-shards.ts <pdf-editor> [core の台数] [監査の台数]
//   標準出力に、GitHub Actions の matrix（{"include":[{"name","kind","files"}]}）を1行の JSON で出す。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const AUDIT = fileURLToPath(new URL("..", import.meta.url));

/** 実装者の gate の中身。分け方はこの文字列の中身と同じになるように作ってある */
export const GATE_SCRIPT = "bash scripts/corpus.sh && pnpm -r typecheck && GATE=1 pnpm -r test && pnpm -r build";
export const CORE_TEST = "vitest run";

export interface Shard {
  name: string;
  kind: "core" | "rest" | "audit" | "comfort";
  files: string[];
}

/** 長いものから順に、いちばん空いている機械へ入れる。同じ入力なら同じ割り振り（同じ重さは名前の順） */
export function balance(files: readonly string[], weights: Readonly<Record<string, number>>, n: number): string[][] {
  const bins = Array.from({ length: Math.max(1, Math.min(n, files.length)) }, () => ({ load: 0, files: [] as string[] }));
  const w = (f: string) => weights[f] ?? 30;
  const sorted = [...files].sort((a, b) => w(b) - w(a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const f of sorted) {
    let best = bins[0];
    for (const b of bins) if (b.load < best.load) best = b;
    best.load += w(f);
    best.files.push(f);
  }
  return bins.map((b) => b.files.sort()).filter((b) => b.length > 0);
}

/** 割り振りが、どのファイルもちょうど1つの機械に入っているか。違えば説明を返す */
export function partitionError(all: readonly string[], parts: readonly (readonly string[])[]): string | null {
  const seen = new Map<string, number>();
  for (const p of parts) for (const f of p) seen.set(f, (seen.get(f) ?? 0) + 1);
  const twice = [...seen].filter(([, c]) => c > 1).map(([f]) => f);
  const missing = all.filter((f) => !seen.has(f));
  const extra = [...seen.keys()].filter((f) => !all.includes(f));
  if (twice.length || missing.length || extra.length)
    return `割り振りが一覧と合わない（重複 ${twice.join(" ") || "なし"}／抜け ${missing.join(" ") || "なし"}／余分 ${extra.join(" ") || "なし"}）`;
  return null;
}

function list(cwd: string, bin: string[], env: NodeJS.ProcessEnv, filters: string[] = []): string[] {
  const out = execFileSync(bin[0], [...bin.slice(1), "list", ...filters, "--filesOnly", "--json"], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 64 << 20,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const files = (JSON.parse(out) as { file: string }[]).map((e) => relative(cwd, e.file).split("\\").join("/"));
  return [...new Set(files)].sort();
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function main() {
  const [targetArg, coreArg = "6", auditArg = "4"] = process.argv.slice(2);
  if (!targetArg) fail("使い方: node tools/gate-shards.ts <pdf-editor> [core の台数] [監査の台数]");
  const target = resolve(targetArg);
  const pkg = (p: string) => JSON.parse(readFileSync(resolve(target, p), "utf8"));

  // 分け方が実装者の gate と同じ中身になる前提を確かめる
  const gate = pkg("package.json").scripts?.gate;
  if (gate !== GATE_SCRIPT)
    fail(`実装者の gate が「${gate}」に変わった。gate.yml の分け方（tools/gate-shards.ts）を、その中身に合わせてから通す。`);
  const coreTest = pkg("packages/core/package.json").scripts?.test;
  if (coreTest !== CORE_TEST)
    fail(`packages/core の test が「${coreTest}」に変わった。gate.yml の分け方（tools/gate-shards.ts）を、その中身に合わせてから通す。`);

  const weights = JSON.parse(readFileSync(resolve(AUDIT, "gate/timings.json"), "utf8")) as {
    core: Record<string, number>;
    audit: Record<string, number>;
  };

  // 実装者の core：GATE=1 の vitest が数えるファイル（実装者の vitest・設定のまま）
  const coreDir = resolve(target, "packages/core");
  // pnpm -r test と同じく、そのパッケージの場所の pnpm から vitest を起こす
  const coreBin = ["pnpm", "exec", "vitest"];
  const coreAll = list(coreDir, coreBin, { GATE: "1" });
  if (coreAll.length === 0) fail("packages/core の gate のテストが1つもない");
  const coreParts = balance(coreAll, weights.core, Number(coreArg));

  // 監査テスト：tests/comfort 以外（comfort は単独の機械で）
  const auditBin = [resolve(AUDIT, "node_modules/.bin/vitest")];
  const auditEnv = { PDF_EDITOR: target, AUDIT_PENDING: "" };
  const auditFiles = list(AUDIT, auditBin, auditEnv);
  const comfort = auditFiles.filter((f) => f.startsWith("tests/comfort/"));
  const auditAll = auditFiles.filter((f) => !f.startsWith("tests/comfort/"));
  if (comfort.length === 0 || auditAll.length === 0) fail("監査テストの一覧が足りない（tests/comfort か、それ以外が0）");
  const auditParts = balance(auditAll, weights.audit, Number(auditArg));

  for (const f of [...coreAll, ...auditFiles]) if (/\s/.test(f)) fail(`空白を含むテストのファイル名は扱えない：${f}`);
  for (const [all, parts] of [
    [coreAll, coreParts],
    [auditAll, auditParts],
  ] as const) {
    const e = partitionError(all, parts);
    if (e) fail(e);
  }
  // 各機械に渡すファイルの名前で、vitest がちょうどそのファイルだけを数えるか（名前の一部が別のファイルに当たらないか）
  for (const p of coreParts) {
    const got = list(coreDir, coreBin, { GATE: "1" }, p);
    if (got.join("\n") !== p.join("\n")) fail(`core の割り振り ${p.join(" ")} を vitest に渡すと ${got.join(" ")} になる`);
  }
  for (const p of [...auditParts, comfort]) {
    const got = list(AUDIT, auditBin, auditEnv, p);
    if (got.join("\n") !== p.join("\n")) fail(`監査の割り振り ${p.join(" ")} を vitest に渡すと ${got.join(" ")} になる`);
  }

  const w = (fs: string[], t: Record<string, number>) => Math.round(fs.reduce((s, f) => s + (t[f] ?? 30), 0));
  const shards: Shard[] = [
    ...coreParts.map((files, i) => ({ name: `core-${i + 1}`, kind: "core" as const, files })),
    { name: "rest", kind: "rest", files: [] },
    ...auditParts.map((files, i) => ({ name: `audit-${i + 1}`, kind: "audit" as const, files })),
    { name: "comfort", kind: "comfort", files: comfort },
  ];
  console.error(`実装者の gate のテスト ${coreAll.length} ファイル → ${coreParts.length} 台（前の時間で ${coreParts.map((p) => w(p, weights.core)).join("・")} 秒）`);
  console.error(`監査テスト ${auditAll.length} ファイル → ${auditParts.length} 台（${auditParts.map((p) => w(p, weights.audit)).join("・")} 秒）、条件4 は単独で1台`);
  for (const s of shards) console.error(`  ${s.name}: ${s.files.join(" ")}`);
  console.log(JSON.stringify({ include: shards }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
