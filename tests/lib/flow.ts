// ページをまたぐ流れを、独立した実装で確かめる道具（requirements.md 1-3。2026-12-11 ユーザーの決定：送ると収まらない分は、
// 直しているページのすぐ後ろにページを足して、そこへずらす。警告なし。ページが増えることで分かる。足すのは、直している
// ページのすぐ後ろ（後ろの元のページへ送り込まない）。2026-12-18、pdf-editor#69 で作られたので、足したページも見る検査を足した）。
//
// 読み方（監査役）：
//   - ページの数は減らない。増えたら、足したページは直したページのすぐ後ろに並び、ほかのページ（前のページ・後ろの元の
//     ページ）は、並びがずれるだけで、字（MuPDF）も描画（5つの描画系）も元と同じ
//   - 足したページは、直したページと同じ大きさ（描画の範囲）。見える字がページの外へ出ない。何も載っていないページはない
//   - 縦に続く1枚（直したページの下に、足したページを続けたもの）の上では、足したページのものは、元のページの下の端を
//     なくしたときの位置に、ページごとに同じだけ上へずらして描かれる（ずれは、ページごとに1つ）。そのずれは、字を
//     1つずつ組にして求める（実装者の答えによらない）。1枚の上で、ページの境は行の間にあり、元のページに残ったものより
//     前のものが、足したページに行くことはない
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import type { DeviceGlyph } from "./corpus";
import type { Raster } from "./render";

/** qpdf が数えるページの数（読めなければ NaN） */
export function pageCount(file: string, password?: string): Promise<number> {
  return new Promise((ok) =>
    execFile("qpdf", ["--show-npages", ...(password !== undefined ? [`--password=${password}`] : []), file], { timeout: 120_000 }, (e, out) => {
      const n = Number(String(out).trim());
      ok(Number.isInteger(n) && n > 0 && (!e || (e as { code?: number }).code === 3) ? n : NaN);
    }),
  );
}

const qpdfOut = (args: string[]): Promise<string> =>
  new Promise((ok, no) =>
    execFile("qpdf", args, { timeout: 120_000, maxBuffer: 1 << 28 }, (e, out) => (e && (e as { code?: number }).code !== 3 ? no(e) : ok(String(out)))),
  );

/**
 * 元のページから注釈（/Annots）を外したもの（qpdf の JSON で、ページの辞書から /Annots だけを消す。§12.5.2）を out に書く。
 * 注釈がなければ false。足したページの描画と比べる元の描画に使う：描画系によっては、ページのどこかに透明（§11）のある
 * 注釈があると、ページ全体を別の道で描き、字の縁の明るさが 1〜2 段ずれる（MuPDF。2026-12-18、issue19239 の Firefox の
 * 注釈で、注釈のない足したページと比べて見つけた）。足したページは直したページの注釈を持たないので、注釈を外した元の
 * ページと比べる（注釈を持つ足したページは、元のままのページとも比べる）
 */
export async function withoutAnnots(file: string, page: number, out: string, password?: string): Promise<boolean> {
  const pw = password !== undefined ? [`--password=${password}`] : [];
  const pages = JSON.parse(await qpdfOut([...pw, "--json=2", "--json-key=pages", file])) as { pages: { object: string }[] };
  const ref = pages.pages[page - 1]?.object;
  if (!ref) return false;
  const [num, gen] = ref.split(" ");
  const got = JSON.parse(await qpdfOut([...pw, "--json-output=2", "--json-key=qpdf", `--json-object=${num},${gen}`, file])) as { qpdf: [unknown, Record<string, { value: Record<string, unknown> }>] };
  const value = got.qpdf[1][`obj:${ref}`]?.value;
  if (!value || !("/Annots" in value)) return false;
  delete value["/Annots"];
  const json = `${out}.json`;
  writeFileSync(json, JSON.stringify({ qpdf: [got.qpdf[0], { [`obj:${ref}`]: { value } }] }));
  await qpdfOut([...pw, file, `--update-from-json=${json}`, out]);
  return true;
}

/** 見える字（空白でなく、送りのある字） */
export const visible = (g: DeviceGlyph) => !/^\s*$/u.test(g.unicode);

/**
 * 1-3：ページ（描画の範囲。高さ height・幅 width、表示の座標）の外にある見える字が、元より増えた数。
 * 元からページの外にある字（CropBox の外の字）と、それと同じ書体・大きさの字は数えない（斜めにページを横切る行・ページの
 * 外に置かれた行を直すと、続きの字も同じく外へ出る：作者が初めからこう書いていても外へ出る）。
 */
export function offPage(before: readonly DeviceGlyph[], after: readonly DeviceGlyph[], height: number, width = Infinity): number {
  // 0.01pt は数の誤差（ページの端ちょうどの字を、直した側が −1.4e−14 などと書く：2026-12-18、issue9949 の足したページ）
  const e = 0.01;
  const out = (gs: readonly DeviceGlyph[]) => gs.filter((g) => visible(g) && (g.y > height + e || g.y < -e || g.x < -e || g.x + Math.max(g.adv, 0) > width + e));
  const kind = (g: DeviceGlyph) => `${g.font}|${g.size.toFixed(2)}`;
  const already = new Set(out(before).map(kind));
  return out(after).filter((g) => !already.has(kind(g))).length;
}

/**
 * ページの見える字（空白でない字）の組みが同じか：字ごとに、書体・字・大きさが同じで、位置が 0.05pt の内のものが
 * 1つずつ対になる。違えば、対にならなかった初めの字。0.05pt は、書き戻すときの数の丸めと、trace の桁（0.01pt）を
 * 見込んだもの（72 dpi で 1/20 画素。行の切れ目・語の位置・語の間の違いは、これより大きい）
 */
export function sameGlyphs(a: readonly DeviceGlyph[], b: readonly DeviceGlyph[]): string | null {
  const key = (g: DeviceGlyph) => `${g.kind}|${g.font}|${g.color}|${g.size.toFixed(3)}|${g.glyph}|${g.unicode}`;
  const seen = (gs: readonly DeviceGlyph[]) => {
    const m = new Map<string, DeviceGlyph[]>();
    for (const g of gs) if (g.unicode.trim() !== "") m.set(key(g), [...(m.get(key(g)) ?? []), g]);
    return m;
  };
  const [ma, mb] = [seen(a), seen(b)];
  const show = (g: DeviceGlyph, side: string) => `${side}の ${JSON.stringify(g.unicode)}（${g.x.toFixed(2)}, ${g.y.toFixed(2)}）`;
  for (const [k, xs] of ma) {
    const ys = [...(mb.get(k) ?? [])];
    for (const g of xs) {
      const i = ys.findIndex((h) => Math.abs(h.x - g.x) < 0.05 && Math.abs(h.y - g.y) < 0.05);
      if (i < 0) return show(g, "前");
      ys.splice(i, 1);
    }
    if (ys.length > 0) return show(ys[0]!, "後");
    mb.delete(k);
  }
  for (const ys of mb.values()) if (ys.length > 0) return show(ys[0]!, "後");
  return null;
}

/** ページの字と大きさ（tracePage の答え） */
export interface TracedPage {
  readonly glyphs: DeviceGlyph[];
  readonly width: number;
  readonly height: number;
}

/**
 * 足したページの確かめ（字の読み手：MuPDF）。base は元のページの数、page は直したページ（0 から）、n は直したもののページの数。
 * trace(file, i) は i ページ（1 から）の字と大きさ。満たさなければ [理由, 手がかり]、満たせば足したページ（順に）
 */
export async function addedPages(
  original: string,
  after: string,
  page: number,
  base: number,
  n: number,
  trace: (file: string, page: number) => Promise<TracedPage>,
): Promise<TracedPage[] | [string, string]> {
  if (!Number.isFinite(n)) return ["1-3 ページ", "直したもののページの数を qpdf が読めない"];
  if (n < base) return ["1-3 ページ", `ページの数が ${base} から ${n} に減った`];
  const added = n - base;
  if (added === 0) return [];
  // ほかのページ：直したページの前の1ページ・後ろの元の1ページ・終わりのページは、並びがずれるだけで同じ字
  const at = (i: number) => (i < page ? i : i + added);
  for (const i of new Set([page - 1, page + 1, base - 1])) {
    if (i < 0 || i >= base || i === page) continue;
    const [a, b] = await Promise.all([trace(original, i + 1), trace(after, at(i) + 1)]);
    if (a.width !== b.width || a.height !== b.height) return ["1-3 ほかのページ", `元の ${i + 1} ページ（直したもので ${at(i) + 1} ページ）の大きさが変わった`];
    const d = sameGlyphs(a.glyphs, b.glyphs);
    if (d) return ["1-3 ほかのページ", `元の ${i + 1} ページ（直したもので ${at(i) + 1} ページ）の字が変わった（${d}）`];
  }
  const own = await trace(original, page + 1);
  const pages: TracedPage[] = [];
  for (let s = 1; s <= added; s++) {
    const t = await trace(after, page + 1 + s);
    if (Math.abs(t.width - own.width) > 0.01 || Math.abs(t.height - own.height) > 0.01) {
      return ["1-3 足したページ", `足した ${page + 1 + s} ページの大きさ ${t.width.toFixed(2)} × ${t.height.toFixed(2)} が、直したページ（${own.width.toFixed(2)} × ${own.height.toFixed(2)}）と違う`];
    }
    const out = offPage(own.glyphs, t.glyphs, t.height, t.width);
    if (out > 0) return ["1-3 ページの外", `足した ${page + 1 + s} ページで、${out} 字がページの外へ出た`];
    pages.push(t);
  }
  return pages;
}

/**
 * 縦に続く1枚の上での、足したページのずれ（足したページの表示の座標の y に足すと、1枚の上の y）。
 * 直した段落が足したページに続くなら（paragraph）、足したページのいちばん上の、段落と同じ描き方・書体・色・大きさの字の
 * 行のベースラインが、段落の次の行（1枚の上の paragraph.next）。段落が前のページで終わっていれば、足したページの見える字を、
 * 元の字（直したページの元の字 before が、送った長さ sent だけ下へ動いたもの）と組にし（描き方・書体・色・字形・文字・
 * 横の位置・大きさが同じもの）、組になる字のいちばん多いずれ。決まらなければ null
 */
export function sheetOffset(sheet: readonly DeviceGlyph[], before: readonly DeviceGlyph[], sent: number, paragraph: { readonly style: string; readonly next: number } | null, style: (g: DeviceGlyph) => string): number | null {
  const gs = sheet.filter(visible);
  if (gs.length === 0) return null;
  if (paragraph) {
    const own = gs.filter((g) => style(g) === paragraph.style);
    if (own.length === 0) return null;
    return paragraph.next - Math.min(...own.map((g) => g.y));
  }
  const key = (g: DeviceGlyph) => `${g.kind}|${g.font}|${g.color}|${g.glyph}|${g.unicode}|${g.x.toFixed(2)}|${g.size.toFixed(3)}`;
  const byKey = new Map<string, DeviceGlyph[]>();
  for (const f of before) if (visible(f)) byKey.get(key(f))?.push(f) ?? byKey.set(key(f), [f]);
  const votes = new Map<string, number[]>();
  for (const g of gs) {
    for (const f of byKey.get(key(g)) ?? []) {
      const d = f.y + sent - g.y;
      votes.get(d.toFixed(2))?.push(d) ?? votes.set(d.toFixed(2), [d]);
    }
  }
  if (votes.size === 0) return null;
  const best = [...votes.values()].sort((x, y) => y.length - x.length)[0]!;
  return best.reduce((n, d) => n + d, 0) / best.length;
}

/**
 * 元の字から足したページの字までの縦の動き（表示の座標、下へ正）：足したページの見える字を、元の字（sheetOffset と同じく
 * 描き方・書体・色・字形・文字・横の位置・大きさが同じもの）と組にし、approx から tol の内にある動きの平均。組がなければ approx
 * （画素を比べる解像度を、この動きがちょうど整数の画素になるように選ぶため。ずれの決まりは sheetOffset と、字の確かめ）
 */
export function sheetShift(sheet: readonly DeviceGlyph[], before: readonly DeviceGlyph[], approx: number, tol = 0.5): number {
  const key = (g: DeviceGlyph) => `${g.kind}|${g.font}|${g.color}|${g.glyph}|${g.unicode}|${g.x.toFixed(2)}|${g.size.toFixed(3)}`;
  const byKey = new Map<string, DeviceGlyph[]>();
  for (const f of before) if (visible(f)) byKey.get(key(f))?.push(f) ?? byKey.set(key(f), [f]);
  const ds: number[] = [];
  for (const g of sheet) if (visible(g)) for (const f of byKey.get(key(g)) ?? []) if (Math.abs(g.y - f.y - approx) < tol) ds.push(g.y - f.y);
  return ds.length > 0 ? ds.reduce((n, d) => n + d, 0) / ds.length : approx;
}

/**
 * 足したページの描画（requirements.md 1-3：送った物は、形を保って動く）。a は元のページ、b は足したページ（同じ解像度）、
 * m は、元の位置から足したページの位置まで動いた画素の数（行送りの向き、下へ正。ちょうど整数になる解像度で描く）、
 * from は、足したページへ行った物の、元の上の端（画素。これより上の物は、足したページに来ない）。
 *   b の画素は、a の物（上の端が from より下）が m 画素動いたものか、地か、a の同じ所の画素と同じ（ページの地・ページの枠）。
 *   同じ所の画素は、furniture（元のほかのページ、同じ解像度）があれば、そこでも同じ色のものだけ（ほかのページにもある物
 *   だけが、ページの地・枠。直したページだけにある図などを、足したページに同じ所で写すのは満たさない。ほかのページがない
 *   1ページの文書では、地か枠かを分けられないので、同じ所の画素を認める。写した字は、字の確かめで見つかる）。
 *   aSkip（元の段落の帯）の a の画素は物に数えず、bSkip（足したページの、段落の続きの行の帯）の b の画素は比べない
 *   （段落の字は、組みと読み取りで確かめてある）。
 *   直したページから消えた物が、足したページに来たかは、呼ぶ側が arrived（来た物の、a での矩形）と突き合わせる。
 * 違う画素の数と、来た物を返す。
 */
export function sheetDifference(
  a: Raster,
  b: Raster,
  m: number,
  from: number,
  aSkip: readonly [number, number, number, number] | null = null,
  bSkip: readonly [number, number, number, number] | null = null,
  furniture: Raster | null = null,
): { pixels: number; box: [number, number, number, number] | null; arrived: [number, number, number, number][] } {
  const arrived: [number, number, number, number][] = [];
  if (a.width !== b.width || a.height !== b.height) return { pixels: a.width * a.height, box: [0, 0, a.width, a.height], arrived };
  const { width: w, height: h } = a;
  const color = (r: Raster, i: number) => (r.data[i * 3]! << 16) | (r.data[i * 3 + 1]! << 8) | r.data[i * 3 + 2]!;
  const groundOf = (r: Raster) => {
    const counts = new Map<number, number>();
    for (let i = 0; i < w * h; i++) counts.set(color(r, i), (counts.get(color(r, i)) ?? 0) + 1);
    return [...counts].reduce((x, e) => (e[1] > x[1] ? e : x), [0xffffff, -1])[0];
  };
  const ground = groundOf(a);
  const inside = (q: readonly [number, number, number, number] | null, x: number, y: number) => q !== null && x >= q[0] && x < q[2] && y >= q[1] && y < q[3];
  const label = (r: Raster) => {
    const lab = new Int32Array(w * h).fill(-1);
    const boxes: [number, number, number, number][] = [];
    const stack: number[] = [];
    for (let i = 0; i < w * h; i++) {
      if (lab[i] !== -1 || color(r, i) === ground || inside(aSkip, i % w, Math.floor(i / w))) continue;
      const id = boxes.length;
      const bb: [number, number, number, number] = [w, h, 0, 0];
      lab[i] = id;
      stack.push(i);
      while (stack.length > 0) {
        const j = stack.pop()!;
        const x = j % w;
        const y = (j - x) / w;
        bb[0] = Math.min(bb[0], x);
        bb[1] = Math.min(bb[1], y);
        bb[2] = Math.max(bb[2], x + 1);
        bb[3] = Math.max(bb[3], y + 1);
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const u = x + dx;
            const v = y + dy;
            if (u < 0 || v < 0 || u >= w || v >= h) continue;
            const k = v * w + u;
            if (lab[k] !== -1 || color(r, k) === ground || inside(aSkip, u, v)) continue;
            lab[k] = id;
            stack.push(k);
          }
        }
      }
      boxes.push(bb);
    }
    return { lab, boxes };
  };
  const A = label(a);
  // a の物が、m 画素動いて b に来たか（物の画素が、どれも b の動いた先で同じ色）
  const came = A.boxes.map(([x0, y0, x1, y1], id) => {
    if (y0 < from || y0 + m < 0 || y1 + m > h) return false;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (A.lab[y * w + x] === id && color(b, (y + m) * w + x) !== color(a, y * w + x)) return false;
    return true;
  });
  // 期待する描画：来た物を m 画素動かして描く。ほかは、地か、a と同じ所の画素（ページの地・枠）
  const want = new Int32Array(w * h).fill(-1);
  A.boxes.forEach(([x0, y0, x1, y1], id) => {
    if (!came[id]) return;
    arrived.push([x0, y0, x1, y1]);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (A.lab[y * w + x] === id) want[(y + m) * w + x] = color(a, y * w + x);
  });
  let pixels = 0;
  let box: [number, number, number, number] | null = null;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (inside(bSkip, x, y)) continue;
      const c = color(b, i);
      const same = furniture && furniture.width === w && furniture.height === h ? c === color(a, i) && c === color(furniture, i) : c === color(a, i);
      if (want[i] !== -1 ? c === want[i] : c === ground || same) continue;
      pixels++;
      box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x + 1), Math.max(box[3], y + 1)] : [x, y, x + 1, y + 1];
    }
  }
  return { pixels, box, arrived };
}

/** addedPages の答えが、満たさなかった理由か */
export const isProblem = (x: TracedPage[] | [string, string]): x is [string, string] => typeof x[0] === "string";

/**
 * 1-1・1-3：ページを足したとき、直したページの前の1ページと後ろの元の1ページの描画が、5つの描画系で元と1画素も違わない
 * （並びがずれるだけ）。違えば [理由, 手がかり]
 */
export async function otherPagesDrawn(
  original: string,
  after: string,
  page: number,
  base: number,
  added: number,
  renderers: readonly { readonly name: string; renderPage(file: string, page: number, dpi: number, password?: string): Promise<Raster> }[],
  dpi: number,
  password: string | undefined,
  difference: (a: Raster, b: Raster) => { pixels: number; box: readonly number[] | null },
): Promise<[string, string] | null> {
  if (added === 0) return null;
  for (const i of [page - 1, page + 1]) {
    if (i < 0 || i >= base) continue;
    const j = i < page ? i : i + added;
    for (const r of renderers) {
      const a = await r.renderPage(original, i + 1, dpi, password).catch(() => null);
      if (!a) continue;
      const b = await r.renderPage(after, j + 1, dpi, password).catch(() => null);
      if (!b) return [`1-3 ほかのページ ${r.name}`, `元の ${i + 1} ページ（直したもので ${j + 1} ページ）を描けない`];
      const d = difference(a, b);
      if (d.pixels > 0) return [`1-3 ほかのページ ${r.name}`, `元の ${i + 1} ページ（直したもので ${j + 1} ページ）で ${d.pixels} 画素が違う（${d.box?.join(",")}）`];
    }
  }
  return null;
}
