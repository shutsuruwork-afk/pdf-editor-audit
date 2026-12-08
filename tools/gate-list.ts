// gate の管理下の一覧（gate/managed.json）を見る・更新する。監査役が手で回す（gate の中では回さない）。規則は tests/lib/gate.ts の先頭。
//
//   node tools/gate-list.ts <pdf-editor>
//       一覧と今の状態の違い（承認どおりでないもの・規則で新たに入るもの・足された gate のテスト）を出す。何も書かない。
//   node tools/gate-list.ts <pdf-editor> --write "<メモ>" [--manage <テスト>]... [--leave <テスト> "<理由>"]... [--release <ファイル> "<理由>"]...
//       その版の状態を、そのまま承認した一覧にする（前の指紋は残さない）。--manage で gate のテストを管理に入れ、
//       --leave で管理しないと決める。--release で、共通の補助の型が拾うが left のテストだけが読むファイルを外す。
//   node tools/gate-list.ts <pdf-editor> --add "<メモ>"
//       その版（main に入る前のブランチなど）の、管理下のファイルの指紋を、今の一覧に足して承認する（新しいファイルは
//       管理に入れない）。main に入ったら --write で整理する。
//
// 更新する前に、違いの中身（git diff）を読んで、gate を弱めていないかを確かめること。
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ABSENT, candidates, compare, managedTests, MANIFEST, readManifest, sha256, type Manifest } from "../tests/lib/gate.ts";

const args = process.argv.slice(2);
const targetArg = args.shift();
let mode: "--write" | "--add" | undefined;
let note = "";
const manage: string[] = [];
const leave: Record<string, string> = {};
const release: Record<string, string> = {};
while (args.length) {
  const a = args.shift()!;
  if (a === "--write" || a === "--add") [mode, note] = [a, args.shift() ?? ""];
  else if (a === "--manage") manage.push(args.shift()!);
  else if (a === "--leave") leave[args.shift()!] = args.shift()!;
  else if (a === "--release") release[args.shift()!] = args.shift()!;
  else throw new Error(`知らない引数：${a}`);
}
const decided = manage.length + Object.keys(leave).length + Object.keys(release).length;
if (!targetArg || (mode && !note) || (mode !== "--write" && decided)) {
  console.error('使い方: node tools/gate-list.ts <pdf-editor> [--write "<メモ>" [--manage <テスト>]... [--leave <テスト> "<理由>"]... [--release <ファイル> "<理由>"]... | --add "<メモ>"]');
  process.exit(2);
}
const target = resolve(targetArg);
const commit = execFileSync("git", ["-C", target, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const manifest = readManifest();
const left: Record<string, string> = { ...manifest.left, ...leave };
for (const t of manage) delete left[t];
const tests = [...new Set([...managedTests(manifest), ...manage])].filter((t) => !(t in leave));
const released: Record<string, string> = { ...(manifest.released ?? {}), ...release };
const c = candidates(target, tests, Object.keys(left), Object.keys(released));

const managed = new Set(Object.keys(manifest.files));
const fresh = [...c.files, ...c.absent].filter((f) => !managed.has(f));
const gone = [...managed].filter((f) => !c.files.includes(f) && !c.absent.includes(f));
const freshScripts = Object.keys(c.scripts).filter((k) => !(k in manifest.scripts));
const diffs = compare(target, manifest);

console.log(`pdf-editor ${commit.slice(0, 7)}：管理する gate のテスト ${tests.length} 本・管理しない ${Object.keys(left).length} 本`);
console.log(`一覧：${managed.size} ファイル・scripts ${Object.keys(manifest.scripts).length} 個／規則どおりの候補：${c.files.length} ファイル・scripts ${Object.keys(c.scripts).length} 個`);
const show = (title: string, rows: string[]) => {
  console.log(`\n${title}（${rows.length}）`);
  for (const r of rows) console.log(`  ${r}`);
};
show("承認どおりでない（変わった・消えた）", diffs.map((d) => `${d.what}　${d.path}${d.detail ? `　${d.detail}` : ""}`));
show("足された gate のテスト（管理するか left にするかを決める）", c.added);
show("規則で新たに入る（管理するテストが使い始めたもの）", [...fresh, ...freshScripts.map((k) => `${k} = ${JSON.stringify(c.scripts[k])}`)]);
show("規則から外れる（もう使われていない）", gone);

if (mode) {
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10); // JST
  const files: Record<string, string[]> = {};
  const scripts: Record<string, string[]> = {};
  if (mode === "--add") {
    for (const [k, v] of Object.entries(manifest.files)) files[k] = [...v];
    for (const [k, v] of Object.entries(manifest.scripts)) scripts[k] = [...v];
  }
  // --add は承認：管理下のファイルに、承認した版を足すだけ（新しいファイルを管理に入れるのは --write。main に入ったあとの版で）
  const take = (f: string) => mode === "--write" || f in manifest.files;
  for (const f of c.files) if (take(f)) files[f] = [...new Set([...(files[f] ?? []), sha256(join(target, f))])];
  for (const f of c.absent) if (take(f)) files[f] = [...new Set([...(files[f] ?? []), ABSENT])];
  for (const [k, v] of Object.entries(c.scripts)) if (mode === "--write" || k in manifest.scripts) scripts[k] = [...new Set([...(scripts[k] ?? []), v])];
  const sort = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  const out: Manifest = {
    about: manifest.about,
    approved: [...(mode === "--add" ? manifest.approved : []), { commit, date: today, note }],
    files: sort(files),
    scripts: sort(scripts),
    left: sort(left),
    released: sort(released),
  };
  writeFileSync(MANIFEST, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`\n${MANIFEST} を更新した（${mode}：${Object.keys(out.files).length} ファイル・scripts ${Object.keys(out.scripts).length} 個・管理しない ${Object.keys(out.left).length} 本）`);
}
