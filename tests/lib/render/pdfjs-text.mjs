// 根拠3：pdf.js（Firefox）の getTextContent で、全ページの字のまとまりを読み、JSON で書き出す。
// 使い方：node pdfjs-text.mjs <pdf> [パスワード]。出力：ページごとの [{ str, transform, width, fontName }]。
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const [file, password] = process.argv.slice(2);
if (!file) {
  console.error("使い方: node pdfjs-text.mjs <pdf> [パスワード]");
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
const doc = await task.promise;
const pages = [];
for (let n = 1; n <= doc.numPages; n++) {
  const page = await doc.getPage(n);
  const content = await page.getTextContent();
  pages.push(content.items.filter((i) => "str" in i).map((i) => ({ str: i.str, transform: i.transform, width: i.width, fontName: i.fontName })));
  page.cleanup();
}
process.stdout.write(JSON.stringify(pages));
await task.destroy();
