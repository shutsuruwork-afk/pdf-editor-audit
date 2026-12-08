// 根拠3：pdf.js（Firefox）の getTextContent で、1ページの字のまとまりを、ビューアと同じ表示の座標（CropBox の左上が原点、
// y は下向き、1 = 1/72 インチ、ページの回転を含む）で読み、JSON で書き出す（実在のPDFのコーパス：tests/corpus）。
// 使い方：node pdfjs-page-text.mjs <pdf> <ページ（1 から。カンマで区切って複数）> [パスワード]。
// 出力：{ pages: { <ページ>: { width, height, items: [{ str, x, y, size, upright }] } } }（x・y は字のまとまりの原点＝
// ベースラインの始まり）。文書にないページ・読めないページは pages に入れない。
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { getDocument, Util } from "pdfjs-dist/legacy/build/pdf.mjs";

const [file, pageText, password] = process.argv.slice(2);
if (!file || !pageText) {
  console.error("使い方: node pdfjs-page-text.mjs <pdf> <ページ> [パスワード]");
  process.exit(2);
}
const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const task = getDocument({
  data: new Uint8Array(readFileSync(file)),
  password,
  standardFontDataUrl: `${join(root, "standard_fonts")}/`,
  cMapUrl: `${join(root, "cmaps")}/`,
  cMapPacked: true,
  useSystemFonts: false,
  isEvalSupported: false,
  verbosity: 0,
});
try {
  const doc = await task.promise;
  const pages = {};
  for (const n of pageText.split(",").map(Number)) {
    if (!(n >= 1 && n <= doc.numPages)) continue;
    try {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items = [];
      for (const i of content.items) {
        if (!("str" in i)) continue;
        const [a, b, c, d, e, f] = Util.transform(viewport.transform, i.transform);
        // 表示の座標で、字が正立して左から右へ並ぶか（y は下向きなので d が負）
        const upright = Math.abs(b) < 1e-6 && Math.abs(c) < 1e-6 && a > 0 && d < 0;
        items.push({ str: i.str, x: e, y: f, size: Math.hypot(c, d), upright });
      }
      pages[n] = { width: viewport.width, height: viewport.height, items };
      page.cleanup();
    } catch {
      // 読めないページは入れない
    }
  }
  process.stdout.write(JSON.stringify({ pages }));
} finally {
  await task.destroy();
}
