// gate の管理：pdf-editor の gate のうち、監査役の管理下にあるもの（gate/managed.json）が、承認どおりか。
//
// 根拠（2026-12-07 ユーザー）：「gate はこちらで管理する」「付け足すことを許可させ、承認、管理はこちら。
// 付け足されたテストは、そのまま許可する。ただ、毎回の定期実行で、毎回自分の管理下に入れる」。
// 規則は tests/lib/gate.ts の先頭。ここでは実装者のファイルの指紋を取るだけで、中身は使わない。
//
// - 一覧のファイル（gate のテスト・それが使う補助・道具・見本・gate の仕組み）の SHA-256 が、承認したもののどれかと同じ
// - package.json の scripts（ルートの gate、各パッケージの test・typecheck・build）の文字列が、承認したもののどれかと同じ
// 一覧にない gate のテストを足すのは自由（このテストは止めない）。
import { describe, expect, it } from "vitest";
import { compare, readManifest } from "../lib/gate";

const target = process.env.PDF_EDITOR!;
const manifest = readManifest();

describe("gate の管理（2026-12-07 ユーザー：gate は監査役が管理する）", () => {
  it("管理下のファイルと scripts が、監査役の承認どおり", () => {
    const diffs = compare(target, manifest);
    const message = diffs.length
      ? [
          `監査役の管理下にある gate のファイルが、承認なしに${diffs.some((d) => d.what === "消えた") ? "変わった・消えた" : "変わった"}（${diffs.length} 件）：`,
          ...diffs.map((d) => `  ${d.what}　${d.path}`),
          "変える・消すには、pdf-editor に audit ラベルの issue を立てて監査役の承認を求める（変えたいブランチかコミットと、理由）。",
          "承認されると監査役の一覧（pdf-editor-audit の gate/managed.json）が直り、この検査が通る。",
          "管理下にない gate のテスト（*.gate.test.ts）を足すのは、承認なしでよい。",
        ].join("\n")
      : "";
    expect(message).toBe("");
  });

  it("一覧そのものが空でない（管理が外れていない）", () => {
    // 一覧を誤って空にすると、上の検査は何も見ずに通る。2026-12-07 は 109 ファイル（gate のテスト 33 本）・scripts 6 個。
    // 表で判定する20本を監査側の検査に置き換えると left に移るので、gate のテストの下限は表を使わない13本。
    expect(Object.keys(manifest.files).length).toBeGreaterThanOrEqual(50);
    expect(Object.keys(manifest.files).filter((f) => f.endsWith(".gate.test.ts")).length).toBeGreaterThanOrEqual(13);
    expect(Object.keys(manifest.scripts)).toContain("package.json#gate");
    expect(Object.keys(manifest.files)).toContain(".github/workflows/promote.yml");
  });
});
