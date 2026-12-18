// 条件1（requirements.md 1-3）：見えている行を直しても、直していない見えている部分は元と同じに見える。
// 場面：ページの外（上の端より上）に、見えない行がある文書（スライドを PDF にした文書の柱など。pdf-editor#70 で、対象の
// 文書 digital-17d22a3a2cfc.pdf の1ページ目に見つけたもの）。見えている最初の行の初めで前へ消す（Backspace）と、その行が
// 見えない行につながってページの外へ出て、見えていた字が消える。
// 文書は監査役が書く（docs.ts の composeDocument・paragraphOps。字の位置は §9.4.4 のとおり）。見えない行は、内容の
// ストリームで見えている行より前にあり、同じ書体・大きさ（字の大きさの違いで断る、で隠れないように）。
// 期待：見えている行の前には見えている行がないので、前へ消しても見えているものは何も変わらない（断るか、何もしない）。
// 根拠：requirements.md 1-3（直していない部分は1ピクセルも変わらない）。比べるのは、描画系5つ（poppler・MuPDF・
// Ghostscript・pdf.js・PDFium）のページ全体の画素（許容差なし）と、MuPDF の trace のページの中の字。
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EditError } from "@pdf-editor/core";
import { composeDocument, num, paragraphOps, type LineSpec } from "../lib/docs";
import { findLine, openForEdit } from "../lib/editing";
import { tracePage, type DeviceGlyph } from "../lib/corpus";
import { difference, RENDERERS } from "../lib/render";
import { runs } from "./known";

const W = 480;
const H = 270;
const FOOTER = "(c)2026 Audit Office. All rights reserved.";

/** 見えない行（ベースラインが上の端より 4.78pt 上。字はどれもページの外）と、下の端の見えている行。間に図形 */
function hiddenLineDocument() {
  const hidden: LineSpec = { key: "hidden", page: 0, runs: [{ font: "F1", text: "15.40" }], size: 9, align: "left", ax: 36, y: H + 4.78, frame: [36, W - 36] };
  const footer: LineSpec = { key: "footer", page: 0, runs: [{ font: "F1", text: FOOTER }], size: 9, align: "left", ax: 36, y: 16.5, frame: [36, W - 36] };
  const ops = [paragraphOps([hidden], "Tm", 0), `0.85 g 36 ${num(60)} ${num(W - 72)} 170 re f 0 g`, paragraphOps([footer], "Tm", 0)];
  return composeDocument([{ width: W, height: H, ops }], [hidden, footer]);
}

describe("見えない行の後ろの行（requirements.md 1-3）", () => {
  const name = "場面:ページの外の見えない行の後ろの、見えている最初の行の初めで前へ消しても、見えているものは元のまま";
  it.runIf(runs(name))(name, async () => {
    const dir = mkdtempSync(join(tmpdir(), "audit-hidden-"));
    try {
      const doc0 = hiddenLineDocument();
      const before = join(dir, "before.pdf");
      writeFileSync(before, doc0.data);
      // 見本の確かめ：MuPDF で、見えない行の字はどれもページの外、見えている行はページの中
      const t0 = await tracePage(before, 1);
      const inPage = (g: DeviceGlyph) => g.x + g.adv > 0 && g.x < t0.width && g.y > 0 && g.y - g.size < t0.height;
      expect(t0.glyphs.filter((g) => g.unicode.trim() !== "" && !inPage(g)).map((g) => g.unicode).join(""), "ページの外の字").toBe("15.40");
      expect(t0.glyphs.filter(inPage).map((g) => g.unicode).join(""), "ページの中の字").toBe(FOOTER);

      const { doc, editor } = await openForEdit(doc0.data);
      const pe = editor.page(0);
      const i = findLine(pe, FOOTER);
      try {
        const r = pe.erase({ line: i, index: 0 }, -1);
        if (!r.changed || r.refused) return; // 断る・何もしないのは要件どおり
      } catch (e) {
        if (!(e instanceof EditError)) throw e;
        return;
      }
      const after = join(dir, "after.pdf");
      writeFileSync(after, doc.save());
      const key = (g: DeviceGlyph) => `${g.unicode}|${g.font}|${g.size.toFixed(2)}|${g.x.toFixed(2)}|${g.y.toFixed(2)}`;
      const t1 = await tracePage(after, 1);
      expect(t1.glyphs.filter(inPage).map(key), "ページの中の字（MuPDF trace）").toEqual(t0.glyphs.filter(inPage).map(key));
      const diffs = await Promise.all(
        RENDERERS.map(async (r) => {
          const [[a], [b]] = await Promise.all([r.render(before, 96), r.render(after, 96)]);
          const d = difference(a!, b!);
          return d.pixels === 0 ? null : `${r.name}：${d.pixels} 画素（${d.box!.join(",")}）`;
        }),
      );
      expect(diffs.filter((d) => d !== null), "描画（96dpi、ページ全体）").toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 600_000);
});
