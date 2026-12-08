// 根拠3：pdf.js（Firefox の描画）でPDFの全ページを描き、PPM（P6、白地に合成した RGB）で書き出す。
// 使い方：node pdfjs.mjs <pdf> <出力先> <dpi> [パスワード]。出力は <出力先>/page-<番号>.ppm。
//         node pdfjs.mjs --serve：標準入力の1行ごとの JSON（{"file","outdir","dpi","password","page"}。page があればその1ページだけ）を順に描き、1行ずつ
//         「@@audit ok」か「@@audit error <理由>」を返す（起動の時間を1回で済ませる。文書ごとに開いて閉じるので、描画は1回だけのときと同じ）。
// 監査役の lockfile で固定した pdfjs-dist と @napi-rs/canvas を使う（実装者の node_modules は使わない）。
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { AnnotationMode, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));

async function render(file, outdir, dpi, password, only) {
  const task = getDocument({
    data: new Uint8Array(readFileSync(file)),
    password,
    standardFontDataUrl: `${join(root, "standard_fonts")}/`,
    cMapUrl: `${join(root, "cmaps")}/`,
    cMapPacked: true,
    wasmUrl: `${join(root, "wasm")}/`,
    iccUrl: `${join(root, "iccs")}/`,
    useSystemFonts: false,
    isEvalSupported: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    for (let n = only ?? 1; n <= (only ?? doc.numPages); n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: dpi / 72 });
      const width = Math.floor(viewport.width);
      const height = Math.floor(viewport.height);
      const { canvas, context } = doc.canvasFactory.create(width, height);
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      await page.render({ canvas, canvasContext: context, viewport, annotationMode: AnnotationMode.ENABLE, background: "#ffffff" }).promise;
      const rgba = context.getImageData(0, 0, width, height).data;
      const rgb = Buffer.alloc(width * height * 3);
      for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
        const a = rgba[i + 3];
        // 白地に合成（不透明なら値そのまま）
        rgb[j] = a === 255 ? rgba[i] : Math.round((rgba[i] * a + 255 * (255 - a)) / 255);
        rgb[j + 1] = a === 255 ? rgba[i + 1] : Math.round((rgba[i + 1] * a + 255 * (255 - a)) / 255);
        rgb[j + 2] = a === 255 ? rgba[i + 2] : Math.round((rgba[i + 2] * a + 255 * (255 - a)) / 255);
      }
      writeFileSync(join(outdir, `page-${n}.ppm`), Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`, "latin1"), rgb]));
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
}

if (process.argv[2] === "--serve") {
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    if (line.trim() === "") continue;
    try {
      const r = JSON.parse(line);
      await render(r.file, r.outdir, Number(r.dpi), r.password ?? undefined, r.page ?? undefined);
      process.stdout.write("@@audit ok\n");
    } catch (e) {
      process.stdout.write(`@@audit error ${String(e?.message ?? e).replace(/\s+/g, " ")}\n`);
    }
  }
} else {
  const [file, outdir, dpiText, password] = process.argv.slice(2);
  if (!file || !outdir || !dpiText) {
    console.error("使い方: node pdfjs.mjs <pdf> <出力先> <dpi> [パスワード] | node pdfjs.mjs --serve");
    process.exit(2);
  }
  await render(file, outdir, Number(dpiText), password);
}
