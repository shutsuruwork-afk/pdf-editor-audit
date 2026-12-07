// 条件4（requirements.md 4-1〜4-4）の監査に使う、重さの違う文書。監査役が §7〜§9 の文法どおりに書く。
// 実際に受け取る文書の重さの上の方を、監査役のフォント（docs.ts の F1・F2）で作る：
//   細かい字のページ：A4 の3段組み、6pt（約款・説明書の小さな字。論文のページの2〜3倍の字）
//   図形の多いページ：A4 に、色の升目 8,000 個と、折れ線 200 本（線分 1万）、見出し・注記・目盛りの字
//   長い文書：A5 で 200 ページ（本・報告書）
// 字の位置は docs.ts と同じく §9.4.4 のとおりに監査役が持つ（LineSpec）。どれも決まった種から作る。
import { flate } from "./pdfgen";
import { streamObject, writePdf, type Part } from "./pdfwrite";
import { breakWords, fontObjects, num, paragraphOps, type Doc, type FontKey, type LineSpec } from "./docs";
import { b, rng } from "./util";

const WORDS = (
  "the of and to in is that for it as was with be by on not he this are or his from at which but have an they you were her " +
  "she there been one all would their will if when so no more out up into do has could time two may then other these about " +
  "over such only new some like first now any made after also did many before must through where back years most should " +
  "people because each well work under very still between part during right without being both place same order another " +
  "number found point thought while given less house world public along present against several general possible system " +
  "account paper report provided notice payment period service customer agreement payable balance written however further " +
  "document section clause supplier delivery liability reasonable within following applicable including relevant"
).split(" ");

/** 決まった種で、それらしい英文を作る（語の並び・句読点・大文字） */
function prose(r: () => number, words: number): string {
  const out: string[] = [];
  let sentence = 0;
  for (let i = 0; i < words; i++) {
    let w = WORDS[Math.floor(r() * WORDS.length)]!;
    if (sentence === 0) w = w[0]!.toUpperCase() + w.slice(1);
    sentence++;
    const end = sentence > 6 && r() < 0.12;
    if (end || i === words - 1) {
      w += ".";
      sentence = 0;
    } else if (sentence > 3 && r() < 0.08) w += ",";
    out.push(w);
  }
  return out.join(" ");
}

interface PageSpec {
  readonly width: number;
  readonly height: number;
  readonly ops: string[];
}

function compose(pages: readonly PageSpec[], lines: LineSpec[]): Doc {
  const objs: Part[][] = [];
  const alloc = () => objs.push([]);
  const set = (n: number, parts: Part[]) => (objs[n - 1] = parts);
  const CATALOG = alloc();
  const PAGES = alloc();
  const pageNums = pages.map(() => alloc());
  const contentNums = pages.map(() => alloc());
  const { F1, F2, F3 } = fontObjects(alloc, set);
  set(CATALOG, [`<< /Type /Catalog /Pages ${PAGES} 0 R >>`]);
  set(PAGES, [`<< /Type /Pages /Kids [${pageNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>`]);
  const res = `/Resources << /Font << /F1 ${F1} 0 R /F2 ${F2} 0 R /F3 ${F3} 0 R >> >>`;
  pages.forEach((p, i) => {
    set(pageNums[i]!, [`<< /Type /Page /Parent ${PAGES} 0 R /MediaBox [0 0 ${p.width} ${p.height}] ${res} /Contents ${contentNums[i]} 0 R >>`]);
    set(contentNums[i]!, streamObject("/Filter /FlateDecode", flate(b(p.ops.join("\n") + "\n"))));
  });
  return {
    data: writePdf(objs, "1.7"),
    lines,
    crop: pages.map((p) => [0, 0, p.width, p.height] as const),
    rotate: pages.map(() => 0),
  };
}

/** 段落を組んで LineSpec にする（左寄せ、Td で行を送る） */
function setParagraph(key: string, page: number, text: string, font: FontKey, size: number, lead: number, x0: number, x1: number, top: number): LineSpec[] {
  return breakWords(text, font, size, x1 - x0).map(
    (t, i): LineSpec => ({ key: `${key}-${i}`, page, runs: [{ font, text: t }], size, align: "left", ax: x0, y: top - i * lead, frame: [x0, x1], paragraph: key }),
  );
}

/** 細かい字のページ：A4、3段組み、F1 6pt・行送り 7.2pt */
export function finePrintDocument(): Doc {
  const W = 595, H = 842, M = 36, G = 14;
  const colW = (W - 2 * M - 2 * G) / 3;
  const r = rng(20261208);
  const lines: LineSpec[] = [];
  const ops: string[] = [];
  const size = 6, lead = 7.2;
  const head: LineSpec = { key: "head", page: 0, runs: [{ font: "F2", text: "General terms and conditions of supply" }], size: 12, align: "left", ax: M, y: H - M - 12, frame: [M, W - M] };
  lines.push(head);
  ops.push(paragraphOps([head], "Tm", 0));
  ops.push(`0.4 w 0 0 0 RG ${M} ${num(H - M - 18)} m ${W - M} ${num(H - M - 18)} l S`);
  let n = 0;
  for (let c = 0; c < 3; c++) {
    const x0 = M + c * (colW + G);
    let top = H - M - 30;
    while (top > M + lead * 4) {
      const words = 40 + Math.floor(r() * 50);
      const para = setParagraph(`fine-${n}`, 0, prose(r, words), "F1", size, lead, x0, x0 + colW, top);
      const fit = para.filter((l) => l.y > M);
      if (fit.length < 3) break;
      // 段の下で切れた段落は、入る行までにする（行の字は変えない）
      lines.push(...fit);
      ops.push(paragraphOps(fit, "Td", lead));
      top -= fit.length * lead + lead * 0.4;
      n++;
    }
  }
  return compose([{ width: W, height: H, ops }], lines);
}

/** 図形の多いページ：A4、色の升目 100×80（8,000 個）と折れ線 200 本（各50の線分）、見出し・注記・目盛りの字 */
export function chartDocument(): Doc {
  const W = 595, H = 842, M = 40;
  const r = rng(20261209);
  const lines: LineSpec[] = [];
  const ops: string[] = [];
  const title: LineSpec = { key: "title", page: 0, runs: [{ font: "F1", text: "Regional rainfall and river levels" }], size: 16, align: "left", ax: M, y: H - M - 16, frame: [M, W - M] };
  lines.push(title);
  ops.push(paragraphOps([title], "Tm", 0));
  // 升目（ヒートマップ）：1つずつ色と矩形
  const gx = M + 30, gy = 400, cw = 4.6, ch = 4.6, nx = 100, ny = 80;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const v = (Math.sin(i / 9) + Math.cos(j / 7) + 2) / 4 + r() * 0.1;
      ops.push(`${num(0.15 + 0.7 * v)} ${num(0.35 + 0.4 * (1 - v))} ${num(0.9 - 0.6 * v)} rg ${num(gx + i * cw)} ${num(gy + j * ch)} ${num(cw)} ${num(ch)} re f`);
    }
  }
  // 折れ線
  for (let k = 0; k < 200; k++) {
    const y0 = 105 + (k % 50) * 5;
    const pts: string[] = [`${num(gx)} ${num(y0)} m`];
    let y = y0;
    for (let s = 1; s <= 50; s++) {
      y += (r() - 0.5) * 6;
      pts.push(`${num(gx + s * 9.2)} ${num(y)} l`);
    }
    ops.push(`${num(0.3 + (k % 7) * 0.08)} ${num(0.2 + (k % 5) * 0.1)} ${num(0.5)} RG 0.35 w ${pts.join(" ")} S`);
  }
  // 目盛りの字
  for (let i = 0; i <= 10; i++) {
    const t: LineSpec = { key: `tick-x-${i}`, page: 0, runs: [{ font: "F1", text: String(i * 10) }], size: 6, align: "center", ax: gx + i * 46, y: gy - 9, frame: [M, W - M] };
    const u: LineSpec = { key: `tick-y-${i}`, page: 0, runs: [{ font: "F1", text: `${i * 8} km` }], size: 6, align: "right", ax: gx - 4, y: gy + i * 36.8 - 2, frame: [M, gx] };
    lines.push(t, u);
    ops.push(paragraphOps([t], "Tm", 0), paragraphOps([u], "Tm", 0));
  }
  // 注記（3行ほどの段落）
  const note = setParagraph("note", 0, prose(r, 60), "F1", 9, 12, M, W - M, 72);
  lines.push(...note);
  ops.push(paragraphOps(note, "Td", 12));
  return compose([{ width: W, height: H, ops }], lines);
}

/** 長い文書：A5、pages ページ。各ページに F2 10pt の段落（約30行）とページ番号 */
export function bookDocument(pages = 200): Doc {
  const W = 420, H = 595, M = 48;
  const r = rng(20261210);
  const lines: LineSpec[] = [];
  const specs: PageSpec[] = [];
  const size = 10, lead = 15;
  for (let p = 0; p < pages; p++) {
    const ops: string[] = [];
    let top = H - M - size;
    let k = 0;
    while (top > M + lead * 3) {
      const para = setParagraph(`book-${p}-${k}`, p, prose(r, 50 + Math.floor(r() * 60)), "F2", size, lead, M, W - M, top);
      const fit = para.filter((l) => l.y > M + lead);
      if (fit.length < 2) break;
      lines.push(...fit);
      ops.push(paragraphOps(fit, "Td", lead));
      top -= fit.length * lead + lead * 0.5;
      k++;
    }
    const folio: LineSpec = { key: `folio-${p}`, page: p, runs: [{ font: "F2", text: String(p + 1) }], size: 9, align: "center", ax: W / 2, y: M - 12, frame: [M, W - M] };
    lines.push(folio);
    ops.push(paragraphOps([folio], "Tm", 0));
    specs.push({ width: W, height: H, ops });
  }
  return compose(specs, lines);
}
