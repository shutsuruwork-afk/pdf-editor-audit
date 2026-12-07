// gate の管理の確かめだけを、依存なしで先に回す（.github/workflows/gate.yml の最初の段。重い検査の前に止めるため）。
// 使い方：node tools/gate-check.ts <pdf-editor>。承認どおりなら終了コード0。中身は tests/gate/managed.test.ts と同じ。
import { compare, readManifest } from "../tests/lib/gate.ts";

const target = process.argv[2];
if (!target) {
  console.error("使い方: node tools/gate-check.ts <pdf-editor>");
  process.exit(2);
}
const manifest = readManifest();
const diffs = compare(target, manifest);
if (Object.keys(manifest.files).length < 50 || !("package.json#gate" in manifest.scripts)) {
  console.error("監査役の一覧（gate/managed.json）が壊れている。");
  process.exit(1);
}
if (diffs.length) {
  console.error(`監査役の管理下にある gate のファイルが、承認なしに変わった・消えた（${diffs.length} 件）：`);
  for (const d of diffs) console.error(`  ${d.what}　${d.path}`);
  console.error("変える・消すには、pdf-editor に audit ラベルの issue を立てて監査役の承認を求める（変えたいブランチかコミットと、理由）。");
  process.exit(1);
}
console.log(`gate の管理：${Object.keys(manifest.files).length} ファイル・scripts ${Object.keys(manifest.scripts).length} 個が承認どおり`);
