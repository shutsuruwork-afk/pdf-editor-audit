// 根拠3：独立した実装で、ページに描かれる字を読む（requirements.md の条件2）。
//   MuPDF（mutool trace）：字ごとに、描き方（塗り・線・切り抜き・見えない）・色・フォントの名前・字形の名前・
//     大きさ（Trm の行列）・位置。
//   poppler（pdftotext）・pdf.js（getTextContent）：範囲の中の文字列（ビューアの検索・コピーで読まれる字）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface TracedGlyph {
  /** fill_text・stroke_text・clip_text・clip_stroke_text・ignore_text（見えない字） */
  readonly kind: string;
  readonly colorspace: string | null;
  readonly color: readonly number[] | null;
  readonly font: string;
  /** Trm の行列の拡大・回転の部分 [a b c d]（§9.4.4。位置は x・y） */
  readonly trm: readonly [number, number, number, number];
  readonly unicode: string;
  readonly glyph: string;
  /** 字の原点（ページのユーザー空間。MediaBox の左下が原点、回転なしのページ） */
  readonly x: number;
  readonly y: number;
}

const unescape = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" } as Record<string, string>)[e]!,
  );
const attr = (line: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(line);
  return m ? unescape(m[1]!) : null;
};
const nums = (s: string | null) => (s === null || s === "" ? null : s.trim().split(/\s+/).map(Number));

function withFile<T>(data: Uint8Array, f: (file: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "audit-trace-"));
  try {
    const file = join(dir, "in.pdf");
    writeFileSync(file, data);
    return f(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** mutool trace で、ページ（1 から）に描かれる字を読む */
export function mupdfGlyphs(data: Uint8Array, page: number, password?: string): TracedGlyph[] {
  const xml = withFile(data, (file) =>
    execFileSync("mutool", ["trace", ...(password !== undefined ? ["-p", password] : []), file, String(page)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 << 20 }),
  );
  const out: TracedGlyph[] = [];
  let height = 0;
  const stack: { kind: string; colorspace: string | null; color: number[] | null; ctm: number[] }[] = [];
  let font = "";
  let trm: [number, number, number, number] = [1, 0, 0, 1];
  for (const raw of xml.split("\n")) {
    const line = raw.trim();
    let m: RegExpExecArray | null;
    if ((m = /^<page\b/.exec(line))) {
      const box = nums(attr(line, "mediabox"))!;
      height = box[3]!;
    } else if ((m = /^<(fill_text|stroke_text|clip_text|clip_stroke_text|ignore_text)\b/.exec(line))) {
      stack.push({ kind: m[1]!, colorspace: attr(line, "colorspace"), color: nums(attr(line, "color")), ctm: nums(attr(line, "transform")) ?? [1, 0, 0, 1, 0, 0] });
    } else if (/^<\/(fill_text|stroke_text|clip_text|clip_stroke_text|ignore_text)>/.test(line)) {
      stack.pop();
    } else if (line.startsWith("<span ")) {
      font = attr(line, "font") ?? "";
      const t = nums(attr(line, "trm")) ?? [1, 0, 0, 1];
      trm = [t[0]!, t[1]!, t[2]!, t[3]!];
    } else if (line.startsWith("<g ")) {
      const top = stack[stack.length - 1];
      if (!top) continue;
      const gx = Number(attr(line, "x"));
      const gy = Number(attr(line, "y"));
      const [a, b, c, d, e, f] = top.ctm as [number, number, number, number, number, number];
      // 装置の空間（y が下向き、原点は左上）からページのユーザー空間へ：(dx, height − dy)
      const dx = a * gx + c * gy + e;
      const dy = b * gx + d * gy + f;
      out.push({ kind: top.kind, colorspace: top.colorspace, color: top.color, font, trm, unicode: attr(line, "unicode") ?? "", glyph: attr(line, "glyph") ?? "", x: dx, y: height - dy });
    }
  }
  return out;
}

/** pdftotext（poppler）で、ページ（1 から）の矩形（ユーザー空間 [x0, y0, x1, y1]、MediaBox の左下が原点）の中の文字列 */
export function popplerText(data: Uint8Array, page: number, box: readonly [number, number, number, number], pageHeight: number, password?: string): string {
  const [x0, y0, x1, y1] = box;
  return withFile(data, (file) =>
    execFileSync(
      "pdftotext",
      [
        "-f", String(page), "-l", String(page),
        "-x", String(Math.floor(x0)), "-y", String(Math.floor(pageHeight - y1)),
        "-W", String(Math.ceil(x1 - x0)), "-H", String(Math.ceil(y1 - y0)),
        "-enc", "UTF-8", "-nopgbrk",
        ...(password !== undefined ? ["-upw", password] : []),
        file, "-",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ),
  );
}

export interface PdfjsTextItem {
  readonly str: string;
  /** [a b c d e f]：字の大きさ・向きと原点（ページのユーザー空間） */
  readonly transform: readonly number[];
  readonly width: number;
  readonly fontName: string;
}

/** pdf.js の getTextContent（ビューアの検索・選択・コピーの元）で、全ページの字のまとまりを読む */
export function pdfjsText(data: Uint8Array, password?: string): PdfjsTextItem[][] {
  const script = fileURLToPath(new URL("./render/pdfjs-text.mjs", import.meta.url));
  const json = withFile(data, (file) =>
    execFileSync(process.execPath, [script, file, ...(password !== undefined ? [password] : [])], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 << 20 }),
  );
  return JSON.parse(json) as PdfjsTextItem[][];
}

/** 空白のまとまりを1つの空白にし、前後の空白を除く */
export const squash = (s: string) => s.replace(/\s+/gu, " ").trim();
