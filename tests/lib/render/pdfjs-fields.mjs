// 根拠3：pdf.js（Firefox）の注釈の読み取り（getAnnotations の fieldName・fieldValue。ビューアの記入欄の層が見せる値）で、
// 全ページの記入欄の値を読み、{ 名前: 値 } の JSON で書き出す。
// 使い方：node pdfjs-fields.mjs <pdf>
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const [file] = process.argv.slice(2);
if (!file) {
  console.error("使い方: node pdfjs-fields.mjs <pdf>");
  process.exit(2);
}
const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const task = getDocument({
  data: new Uint8Array(readFileSync(file)),
  standardFontDataUrl: `${join(root, "standard_fonts")}/`,
  useSystemFonts: false,
  isEvalSupported: false,
  verbosity: 0,
});
const doc = await task.promise;
const out = {};
for (let n = 1; n <= doc.numPages; n++) {
  const page = await doc.getPage(n);
  for (const a of await page.getAnnotations()) {
    if (a.subtype !== "Widget" || !a.fieldName) continue;
    const v = a.fieldValue;
    out[a.fieldName] = v === undefined || v === null ? null : Array.isArray(v) ? v.join("\n") : String(v);
  }
  page.cleanup();
}
process.stdout.write(JSON.stringify(out));
await task.destroy();
