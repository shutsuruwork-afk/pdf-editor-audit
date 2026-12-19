// 段を縦の1本につなぐ道具（requirements.md 1-3、2026-12-19 ユーザーの決定：段をまたいで続く段落が段からあふれたら、
// あふれた行を次の段の頭へ流し、次の段の行は形を保って同じ長さだけ下がる。最後の段からあふれたら、1ページ足して、その
// 最初の段へ流す）。実在のPDFの段落の検査（paragraph.ts）が、段へ流した組みを、ページを足すときと同じ判定で見るために使う。
//
// 読み方（監査役。requirements.md 1-3 に書いたもの）：段を上から順に縦につないだ1本の上で、ほかの場面と同じ判定をする。
//   1本：直した段落の段から、同じページの右の段を順に、足したページがあればその段を左から順に、つないだもの。i 番目の段の
//   頭の行のベースラインは、i−1 番目の段の下の端（つなぐ段のうちいちばん下の行のベースライン）から行送り1つ下。横は、
//   直した段落の段の左の端にそろえる（段の行の左の端・幅はその段のもの）。1本の外（前の段・段の上下の見出しや柱）は元のまま。
// 段をつなぐのは（監査役が MuPDF の字から決める。どれかが合わなければ、つながない）：
//   - 段：直した段落と同じ大きさの字の行の、左の端がそろった（字の大きさの 0.05 倍の内）並び。行は3つ以上。語は、左の端が
//     その段の左の端より右にある、いちばん右の段のもの（MuPDF の行は、段の間が狭いと隣の段の行とつながるため、語で分ける）
//   - 段の幅（左の端から、語の右の端のいちばん右まで）が、直した段落の段と字の大きさの 1.5 倍の内で同じ。語が次の段へ
//     はみ出さない
//   - 段の行は、その段の頭の行から行送りの整数倍の所にある（行送りの格子。空いた行があってもよい）。段の下の端も、どの段の
//     頭からも格子の上。つなぐ段の中に、ほかの大きさの字がない
//   - 段の境で文章が続く：前の段の終わりの行が段の下の端にあり、その後ろに、次の段の頭の行の初めの語が、語の間をいちばん
//     広くとっても入らない（作者が改行した所ではない）。次の段の頭の行は字下げしない・箇条書きの印で始まらない。続かない
//     境（作者の改行・段の途中で終わる段）から先はつながない（段どうしが別の文章かもしれない：対訳の左右・別々の記事）
import type { DeviceGlyph, PdfjsItem, PopplerWord } from "./corpus";
import type { PixelBox, Raster } from "./render";

/** 段の行（語で分けたもの） */
export interface Row {
  readonly y: number;
  readonly size: number;
  readonly words: readonly { readonly text: string; readonly x0: number; readonly x1: number }[];
}

/** 段落（paragraph.ts の Paragraph のうち、段を見つけるのに使うもの） */
export interface Para {
  readonly size: number;
  readonly pitch: number;
  readonly left: number;
  readonly lines: readonly { readonly y: number }[];
  /** 段落の語の間のいちばん狭いもの・広いもの（段の境で文章が続くかを見る） */
  readonly gmin: number;
  readonly gmax: number;
}

/** ページの段（表示の座標） */
export interface Column {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** 1本の一部：sheet（0 は直したページ、k は k 枚目の足したページ）の矩形 [x0, x1) × [y0, y1) を、(dx, dy) だけ動かして置く */
export interface Region {
  readonly sheet: number;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly dx: number;
  readonly dy: number;
}

export interface Strip {
  /** ページの段（左から） */
  readonly columns: readonly Column[];
  /** 直した段落の段の番号 */
  readonly from: number;
  /** 元の1本（直したページの、直した段落の段から、つなぐ段まで） */
  readonly regions: readonly Region[];
  /** 1本が、ページの終わりの段までつながる（あふれた分を足したページへ流せる） */
  readonly open: boolean;
  /**
   * 直した段落の段の境で、段落が続くと決まる（前の段の終わりの行の後ろに、次の段の初めの語が、語の間をいちばん狭くとっても
   * 余裕をもって入らない：paragraph.ts の「入らないので送った所」）。決まれば、その段からあふれた行は次の段へ流すのが要件
   * （段の下の端より下へ伸ばすのは満たさない）。決まらなければ（際どい行の終わり）、流しても流さなくてもよい
   */
  readonly sure: boolean;
  readonly pitch: number;
  /** 段の下の端（ベースライン） */
  readonly bottom: number;
  /** 段の間の半分（1本の矩形の左右の余白） */
  readonly half: number;
  /**
   * 段の矩形の、頭の行のベースラインから上・段の下の端のベースラインから下の広さ。行送りの境（上 pitch − below・下 below）
   * より字の大きさの 0.6 倍ずつ広げる（字の高さは行送りに収まるとは限らない：AuditSerif 10pt・行送り 12pt で、上の端が
   * ベースラインの 9pt より上へ出る）。1本の上では、隣の段の矩形と重なる：描画を並べるとき、地でない画素を重ねる
   */
  readonly above: number;
  readonly below: number;
}

const sameSize = (a: number, b: number) => Math.abs(a - b) < 0.01 * a;
/** 箇条書きの印・番号（paragraph.ts の MARKER と同じ決まり） */
const MARKER = /^(?:[•◦▪▫‣⁃∙●○■□–—*>-]|\((?:\d+|[a-zA-Z]|[ivxIVX]+)\)|(?:\d+|[a-zA-Z]|[ivxIVX]+)[.)]|\d+(?:\.\d+)+\.?)$/u;
/** 行の終わりの見分けの余裕（paragraph.ts の MARGIN と同じ） */
const MARGIN = 0.3;

/**
 * 段落 p の段と、そこからつながる段（上の説明）。つなげなければ理由。rows はページの行（MuPDF の行を語に分けたもの）、
 * glyphs はページのすべての字（つなぐ段の中に、ほかの大きさの字がないかを見る）
 */
export function columnStrip(rows: readonly Row[], glyphs: readonly DeviceGlyph[], p: Para): Strip | string {
  const s = p.size;
  const same = rows.filter((r) => sameSize(r.size, s) && r.words.length > 0);
  // 段の左の端：行の初めの語の左の端が、字の大きさの 0.05 倍の内でそろう行が3つ以上ある所（字下げした行は、その段の左の端
  // から字の大きさの 8 倍の内）
  const starts = same.map((r) => r.words[0]!.x0).sort((a, b) => a - b);
  const lefts: number[] = [];
  for (const x of starts) {
    if (lefts.some((l) => x >= l - 0.05 * s && x < l + 8 * s)) continue;
    if (starts.filter((y) => Math.abs(y - x) < 0.05 * s).length >= 3) lefts.push(x);
  }
  lefts.sort((a, b) => a - b);
  const from = lefts.findIndex((l) => Math.abs(l - p.left) < 0.05 * s);
  if (from < 0) return "段の左の端がない";
  if (lefts.length < 2) return "段が1つ";
  // 語を段に分ける：左の端が段の左の端（の 0.05 倍手前）より右にある、いちばん右の段
  const col = (x0: number) => lefts.reduce((j, l, i) => (x0 >= l - 0.05 * s ? i : j), -1);
  const parts = lefts.map(() => [] as { y: number; words: Row["words"] }[]);
  for (const r of same) {
    const by = new Map<number, Row["words"][number][]>();
    for (const w of r.words) {
      const j = col(w.x0);
      if (j < 0) return `段の左に語がある（${JSON.stringify(w.text)}）`;
      by.get(j)?.push(w) ?? by.set(j, [w]);
    }
    for (const [j, ws] of by) parts[j]!.push({ y: r.y, words: ws });
  }
  const columns: Column[] = [];
  for (const [j, ps] of parts.entries()) {
    if (ps.length < 3) return `${j + 1} 番目の段の行が少ない`;
    ps.sort((a, b) => a.y - b.y);
    const right = Math.max(...ps.flatMap((q) => q.words.map((w) => w.x1)));
    if (j + 1 < lefts.length && right > lefts[j + 1]! - 0.05 * s) return `${j + 1} 番目の段の語が次の段へはみ出す`;
    columns.push({ left: lefts[j]!, right, top: ps[0]!.y, bottom: ps[ps.length - 1]!.y });
  }
  const width = columns[from]!.right - columns[from]!.left;
  for (const [j, c] of columns.entries()) if (Math.abs(c.right - c.left - width) > 1.5 * s) return `${j + 1} 番目の段の幅が違う`;
  const pitch = p.pitch;
  const onGrid = (y: number, top: number) => Math.abs((y - top) / pitch - Math.round((y - top) / pitch)) * pitch < 0.03 * s;
  for (const [j, ps] of parts.entries()) for (const q of ps) if (!onGrid(q.y, columns[j]!.top)) return `${j + 1} 番目の段の行が行送りの格子にない（${q.y.toFixed(2)}）`;
  if (!onGrid(p.lines[0]!.y, columns[from]!.top)) return "段落が段の格子にない";
  // つなぐ段：直した段落の段から、境で文章が続くかぎり右へ
  const half = Math.min(...columns.slice(1).map((c, i) => c.left - columns[i]!.right)) / 2;
  if (!(half > 0.1 * s)) return "段の間がない";
  let last = from;
  const continues = (j: number, bottom: number): boolean => {
    const a = parts[j]!;
    const b = parts[j + 1]!;
    const end = a[a.length - 1]!;
    const head = b[0]!;
    if (Math.abs(end.y - bottom) > 0.03 * s) return false;
    const w = head.words[0]!;
    if (MARKER.test(w.text) || w.x0 > columns[j + 1]!.left + 0.5 * s) return false;
    return end.words[end.words.length - 1]!.x1 + p.gmax + (w.x1 - w.x0) > columns[j]!.right - MARGIN * s;
  };
  // 段の下の端：つなぐ段のうちいちばん下の行。つなぐ段が決まるまで、右の段を足しながら見直す
  let bottom = columns[from]!.bottom;
  for (let j = from; j + 1 < columns.length; j++) {
    const b = Math.max(bottom, columns[j + 1]!.bottom);
    if (!continues(j, b)) break;
    bottom = b;
    last = j + 1;
  }
  if (last === from) return "次の段へ文章が続かない";
  const end = parts[from]!.filter((q) => Math.abs(q.y - bottom) <= 0.03 * s).pop()!;
  const head = parts[from + 1]![0]!;
  const sure = end.words[end.words.length - 1]!.x1 + p.gmin + (head.words[0]!.x1 - head.words[0]!.x0) >= columns[from]!.right + MARGIN * s;
  for (let j = from; j <= last; j++) if (!onGrid(bottom, columns[j]!.top)) return `段の下の端が ${j + 1} 番目の段の格子にない`;
  const above = pitch - Math.min(0.3 * s, 0.5 * pitch) + 0.6 * s;
  const below = Math.min(0.3 * s, 0.5 * pitch) + 0.6 * s;
  const strip: Omit<Strip, "regions"> = { columns, from, open: last === columns.length - 1, sure, pitch, bottom, half, above, below };
  const regions = chain(strip, columns.slice(from, last + 1).map((c) => ({ sheet: 0, column: columns.indexOf(c), top: c.top })));
  // つなぐ段の中に、段の字のほかの字（大きさの違う字・正立していない字）がない
  for (const g of glyphs) {
    if (/^\s*$/u.test(g.unicode)) continue;
    const r = regionOf(regions, 0, g.x + Math.max(g.adv, 0) / 2, g.y);
    if (r && (!sameSize(g.size, s) || !g.upright)) return `段の中にほかの字がある（${JSON.stringify(g.unicode)}、${g.x.toFixed(1)},${g.y.toFixed(1)}）`;
  }
  return { ...strip, regions };
}

/** 段を順につなぐ：i 番目の段の頭の行（top）を、i−1 番目の段の下の端から行送り1つ下に置く */
function chain(strip: Omit<Strip, "regions">, parts: readonly { sheet: number; column: number; top: number }[], start?: { dy: number }): Region[] {
  const base = strip.columns[strip.from]!.left;
  const out: Region[] = [];
  let end = start ? strip.bottom + start.dy : null;
  for (const q of parts) {
    const c = strip.columns[q.column]!;
    const dy = end === null ? 0 : end + strip.pitch - q.top;
    out.push({ sheet: q.sheet, x0: c.left - strip.half, x1: c.left + (strip.columns[strip.from]!.right - base) + strip.half, y0: q.top - strip.above, y1: strip.bottom + strip.below, dx: base - c.left, dy });
    end = strip.bottom + dy;
  }
  return out;
}

/**
 * 直したものの1本：元の1本に、足したページの段を左から順につなぐ（1本がページの終わりの段までつながるときだけ）。
 * 足したページの段の頭は、その段の矩形の左右の内で、直した段落と同じ大きさのいちばん上の字の行（実装者が足したページの
 * どこから組むかは決めない：ページを足すときと同じく、ずれは字から求める）。字のない段から先はつながない
 */
export function editedRegions(strip: Strip, sheets: readonly (readonly DeviceGlyph[])[], size: number): Region[] {
  const out = [...strip.regions];
  if (!strip.open) return out;
  for (const [k, gs] of sheets.entries()) {
    for (const [j, c] of strip.columns.entries()) {
      const x0 = c.left - strip.half;
      const x1 = c.left + (strip.columns[strip.from]!.right - strip.columns[strip.from]!.left) + strip.half;
      const ys = gs.filter((g) => !/^\s*$/u.test(g.unicode) && sameSize(g.size, size) && g.x >= x0 && g.x < x1).map((g) => g.y);
      if (ys.length === 0) return out;
      out.push(...chain(strip, [{ sheet: k + 1, column: j, top: Math.min(...ys) }], { dy: out[out.length - 1]!.dy }));
    }
  }
  return out;
}

/** 点（sheet の表示の座標）の入る1本の矩形 */
export function regionOf(regions: readonly Region[], sheet: number, x: number, y: number): Region | undefined {
  return regions.find((r) => r.sheet === sheet && x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1);
}

/** 1本の外の物を置く所（1本とページのどこからも遠い上）：元のままかを、1本の物と取り違えずに見るため */
export const AWAY = -1e6;

/**
 * 字を1本の上へ置く（sheets[k] は k 枚目（0 は直したページ）の字）。1本の外の字は、直したページのものは AWAY だけ上へ
 * （元のままでなければならない）、足したページのものは outside に返す
 */
export function glyphsOnStrip(regions: readonly Region[], sheets: readonly (readonly DeviceGlyph[])[]): { glyphs: DeviceGlyph[]; outside: DeviceGlyph[][] } {
  const glyphs: DeviceGlyph[] = [];
  const outside = sheets.map(() => [] as DeviceGlyph[]);
  for (const [k, gs] of sheets.entries()) {
    for (const g of gs) {
      const r = regionOf(regions, k, g.x + Math.max(g.adv, 0) / 2, g.y);
      if (r) glyphs.push({ ...g, x: g.x + r.dx, y: g.y + r.dy });
      else if (k === 0) glyphs.push({ ...g, y: g.y + AWAY });
      else outside[k]!.push(g);
    }
  }
  return { glyphs, outside };
}

/** pdf.js の字のまとまりを1本の上へ（1本の外のものは AWAY だけ上へ） */
export function itemsOnStrip(regions: readonly Region[], sheets: readonly (readonly PdfjsItem[])[]): PdfjsItem[] {
  return sheets.flatMap((is, k) =>
    is.map((i) => {
      const r = regionOf(regions, k, i.x + 0.1 * i.size, i.y);
      return r ? { ...i, x: i.x + r.dx, y: i.y + r.dy } : { ...i, y: i.y + AWAY };
    }),
  );
}

/** pdftotext の語を1本の上へ（1本の外のものは AWAY だけ上へ） */
export function wordsOnStrip(regions: readonly Region[], sheets: readonly (readonly PopplerWord[])[]): PopplerWord[] {
  return sheets.flatMap((ws, k) =>
    ws.map((w) => {
      const r = regionOf(regions, k, (w.x0 + w.x1) / 2, w.y1 - 0.25 * (w.y1 - w.y0));
      const [dx, dy] = r ? [r.dx, r.dy] : [0, AWAY];
      return { ...w, x0: w.x0 + dx, x1: w.x1 + dx, y0: w.y0 + dy, y1: w.y1 + dy };
    }),
  );
}

/**
 * 1本の描画を比べる解像度（72 dpi に対する倍率）：送った長さ sent・1本の矩形の動き（dx・dy）が、どれもちょうど整数の画素に
 * なるもの（形を保って動いたかを、1画素も違わないかで見るため）。送る画素の数を、near（72 dpi に近い）から順に増やして、
 * 倍率 4 までのうち、多くて count 個
 */
export function stripScales(regions: readonly Region[], sent: number, count: number): number[] {
  const out: number[] = [];
  const n0 = Math.max(1, Math.round(Math.abs(sent) * 0.75));
  // 字の位置の数の誤差（ベースラインを 754.399642 などと読む）の分だけ見込む：描画の違いにならない 0.005 画素まで
  const whole = (v: number) => Math.abs(v - Math.round(v)) < 0.005;
  for (let n = n0; out.length < count; n++) {
    const s = n / Math.abs(sent);
    if (s > 4) break;
    if (regions.every((r) => whole(r.dx * s) && whole(r.dy * s))) out.push(s);
  }
  return out;
}

/** 1本の矩形の、ページの描画の上の画素の矩形（倍率 s） */
export const regionPixels = (r: Region, s: number): PixelBox => [Math.floor(r.x0 * s), Math.floor(r.y0 * s), Math.floor(r.x1 * s), Math.floor(r.y1 * s)];

/**
 * 1本の描画：ページの描画（rasters[k] は k 枚目。0 は直したページ）から1本の矩形を切り出し、動きだけずらして縦に並べる。
 * 大きさは width × height、矩形の外は地の色 ground。隣の段の矩形と重なる所（段の下の端の行の下がりと、次の段の頭の行の
 * 上の端）は、地でない画素を重ねる（段の下・段の頭の上は、どちらも段の中に物のない所）
 */
export function stackRasters(regions: readonly Region[], rasters: readonly Raster[], s: number, width: number, height: number, ground: number): Raster {
  const data = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) (data[i * 3] = ground >> 16), (data[i * 3 + 1] = (ground >> 8) & 255), (data[i * 3 + 2] = ground & 255);
  for (const r of regions) {
    const src = rasters[r.sheet];
    if (!src) continue;
    const [x0, y0, x1, y1] = regionPixels(r, s);
    const dx = Math.round(r.dx * s);
    const dy = Math.round(r.dy * s);
    for (let y = Math.max(0, y0); y < Math.min(src.height, y1); y++) {
      const v = y + dy;
      if (v < 0 || v >= height) continue;
      for (let x = Math.max(0, x0); x < Math.min(src.width, x1); x++) {
        const u = x + dx;
        if (u < 0 || u >= width) continue;
        const i = (y * src.width + x) * 3;
        const j = (v * width + u) * 3;
        if (((src.data[i]! << 16) | (src.data[i + 1]! << 8) | src.data[i + 2]!) === ground) continue;
        data[j] = src.data[i]!;
        data[j + 1] = src.data[i + 1]!;
        data[j + 2] = src.data[i + 2]!;
      }
    }
  }
  return { width, height, data };
}

/** 1本の描画の高さ（画素） */
export const stackHeight = (regions: readonly Region[], s: number) => Math.max(...regions.map((r) => regionPixels(r, s)[3] + Math.round(r.dy * s)));

/** 描画でいちばん多い色（地） */
export function groundOf(r: Raster): number {
  const counts = new Map<number, number>();
  for (let i = 0; i < r.width * r.height; i++) {
    const c = (r.data[i * 3]! << 16) | (r.data[i * 3 + 1]! << 8) | r.data[i * 3 + 2]!;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return [...counts].reduce((m, e) => (e[1] > m[1] ? e : m), [0xffffff, -1])[0];
}

/**
 * 足したページの、1本の外の画素：地か、元のほかのページ（furniture。どのページにも同じ所にある柱・枠）の同じ所の画素と
 * 同じでなければならない。違う画素の数と矩形
 */
export function addedOutside(b: Raster, regions: readonly Region[], sheet: number, s: number, ground: number, furniture: Raster | null): { pixels: number; box: PixelBox | null } {
  const boxes = regions.filter((r) => r.sheet === sheet).map((r) => regionPixels(r, s));
  let pixels = 0;
  let box: [number, number, number, number] | null = null;
  for (let y = 0; y < b.height; y++) {
    for (let x = 0; x < b.width; x++) {
      if (boxes.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1)) continue;
      const i = (y * b.width + x) * 3;
      const c = (b.data[i]! << 16) | (b.data[i + 1]! << 8) | b.data[i + 2]!;
      if (c === ground) continue;
      if (furniture && furniture.width === b.width && furniture.height === b.height && furniture.data[i] === b.data[i] && furniture.data[i + 1] === b.data[i + 1] && furniture.data[i + 2] === b.data[i + 2]) continue;
      pixels++;
      box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x + 1), Math.max(box[3], y + 1)] : [x, y, x + 1, y + 1];
    }
  }
  return { pixels, box };
}

/**
 * 段の境をまたいで動いた物の画素（1本の描画 a・b、b は a の物を n 画素下へ送ったもの）：段を移った物は、ページの上では横にも
 * 動くので、描画系が字の横の位置を画素の何分の1かに丸める段（poppler は 1/4 画素）が、元の所と違う所で丸め、字の縁の明るさが
 * 変わる（段の左の端のように丸めのちょうど境にある位置では、数の誤差でどちらへも丸まる。2026-12-19、監査役の段組みの文書の
 * 作者の組みで見つけた：段の動きがちょうど整数の画素でも、どの解像度でも縁の明るさが違う）。そこで、段の境の帯（zones：a の
 * 画素の行 [y0, y1)）の物は、縁の明るさだけ違ってよい：b の地でない画素の n 画素上の、a の 3×3 の内に地でない画素があり、
 * a の地でない画素の n 画素下の、b の 3×3 の内に地でない画素がある（形が1画素の内で同じ）。字の位置は MuPDF の字で
 * 0.01pt まで確かめてある。except（段落の帯：a・b の座標）は比べない。違う画素の数と矩形
 */
export function phaseDifference(a: Raster, b: Raster, n: number, zones: readonly (readonly [number, number])[], except: readonly PixelBox[], ground: number): { pixels: number; box: PixelBox | null } {
  const { width: w, height: h } = a;
  const ink = (r: Raster, x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && ((r.data[(y * w + x) * 3]! << 16) | (r.data[(y * w + x) * 3 + 1]! << 8) | r.data[(y * w + x) * 3 + 2]!) !== ground;
  const near = (r: Raster, x: number, y: number) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (ink(r, x + dx, y + dy)) return true;
    return false;
  };
  const out = (x: number, y: number) => except.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
  let pixels = 0;
  let box: [number, number, number, number] | null = null;
  const bad = (x: number, y: number) => (pixels++, (box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x + 1), Math.max(box[3], y + 1)] : [x, y, x + 1, y + 1]));
  for (const [y0, y1] of zones) {
    for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
      for (let x = 0; x < w; x++) {
        const v = y + n;
        if (v < 0 || v >= h) continue;
        // a の y 行の物は、b の y + n 行へ来る
        if (!out(x, y) && !out(x, v) && ink(a, x, y) && !near(b, x, v)) bad(x, v);
        if (!out(x, v) && !out(x, y) && ink(b, x, v) && !near(a, x, y)) bad(x, v);
      }
    }
  }
  return { pixels, box };
}
