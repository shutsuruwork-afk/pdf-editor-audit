// 根拠3：独立した描画系（ビューアの描画の中身）でページを描き、画素を比べる（requirements.md の条件1）。
//   poppler（pdftoppm：Linux の多くのビューア）・MuPDF（mutool）・Ghostscript・pdf.js（Firefox）・PDFium（Chrome）。
// どれも、ビューアと同じく CropBox の範囲を描き、注釈の見た目（外観ストリーム）も描く。
// 描画系が使えなければ失敗させる（黙って飛ばすと監査が弱まる）。準備は run.sh が行う。
import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/** 描いたページ（RGB、1画素3バイト、上の行から） */
export interface Raster {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface Renderer {
  /** 表示名（どのビューアの描画か） */
  readonly name: string;
  /** 全ページを描く。password は開くためのパスワード */
  render(file: string, dpi: number, password?: string): Promise<Raster[]>;
  /** 1ページ（1 から）だけを描く（実在のPDFのコーパス：tests/corpus） */
  renderPage(file: string, page: number, dpi: number, password?: string): Promise<Raster>;
  version(): string;
}

const here = fileURLToPath(new URL("./render", import.meta.url));

function run(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: "pipe", maxBuffer: 64 << 20 });
  } catch (e) {
    const err = e as { status?: number; stderr?: string; stdout?: string; message: string };
    throw new Error(`${cmd} ${args.join(" ")} が失敗（${err.status ?? err.message}）: ${err.stderr ?? ""}${err.stdout ?? ""}`);
  }
}

/**
 * 描画系1つが使ってよいメモリ（3 GiB）。実在のPDF（tests/corpus）には、描くのに十数 GB を使うものがあり、並べて回す
 * 機械（GitHub の 16 GB）が止まる。超えたら、その描画は失敗にする（元を描けなければ、その描画系では比べない）。
 */
export const MEMORY_LIMIT = 3 * 2 ** 30;
/** 描画系1つが1回の描画に使ってよい時間。超えたら止めて、その描画は失敗にする（終わらない描画で監査が止まらないように） */
export const RENDER_TIMEOUT = 180_000;

/** 外の道具を1回動かす（終わるまで待つ。ほかの描画と同時に動ける）。アドレス空間を MEMORY_LIMIT までにする */
function runAsync(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("prlimit", [`--as=${MEMORY_LIMIT}`, "--", cmd, ...args], { encoding: "utf8", maxBuffer: 64 << 20, timeout: RENDER_TIMEOUT, killSignal: "SIGKILL" }, (e, stdout, stderr) => {
      if (e) reject(new Error(`${cmd} ${args.join(" ")} が失敗（${(e as { code?: unknown }).code ?? e.message}）: ${stderr}${stdout}`));
      else resolve();
    });
  });
}

/**
 * 続けて描く描画系（pdf.js・PDFium）のプロセス。起動（数百 ms）を1回で済ませる。要求は1行の JSON で送り、1行の答え
 * （「@@audit ok」か「@@audit error <理由>」）を順に受け取る。文書ごとに開いて閉じるので、描画は1回だけのときと同じ。
 */
class RenderServer {
  private child: ChildProcessWithoutNullStreams | null = null;
  private waiting: { resolve: () => void; reject: (e: Error) => void }[] = [];
  private stderr = "";
  constructor(
    private readonly cmd: () => string,
    private readonly args: string[],
  ) {}
  private start(): ChildProcessWithoutNullStreams {
    const child = spawn(this.cmd(), this.args, { stdio: ["pipe", "pipe", "pipe"] });
    child.stderr.on("data", (d: Buffer) => (this.stderr = (this.stderr + d.toString("utf8")).slice(-4000)));
    // 答えの行は「@@audit 」で始まる（描画系がほかに何か書いても、取り違えない）
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (!line.startsWith("@@audit ")) return;
      const w = this.waiting.shift();
      if (!w) return;
      if (line === "@@audit ok") w.resolve();
      else w.reject(new Error(`${this.args.join(" ")}: ${line.slice(8)}`));
    });
    let stopped = false;
    const stop = (why: string) => {
      if (stopped) return;
      stopped = true;
      if (this.child === child) this.child = null;
      for (const w of this.waiting.splice(0)) w.reject(new Error(`${this.args.join(" ")} が止まった（${why}）: ${this.stderr}`));
    };
    child.on("exit", (code, signal) => stop(String(code ?? signal)));
    child.on("error", (e) => stop(e.message));
    // 描画系が落ちた直後に頼みを書くと EPIPE になる。答えは exit・error の側で返す
    child.stdin.on("error", () => {});
    child.unref();
    process.once("exit", () => child.kill());
    return child;
  }
  request(file: string, outdir: string, dpi: number, password?: string, page?: number): Promise<void> {
    this.child ??= this.start();
    const child = this.child;
    // 描いているあいだ、プロセスのメモリ（VmRSS）が MEMORY_LIMIT を超えたら止める（答えは exit の側で、失敗として返る）
    // RENDER_TIMEOUT を過ぎても答えがなければ止める
    const since = Date.now();
    const watch = setInterval(() => {
      try {
        const kb = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${child.pid}/status`, "utf8"))?.[1] ?? 0);
        if (kb * 1024 > MEMORY_LIMIT || Date.now() - since > RENDER_TIMEOUT) child.kill("SIGKILL");
      } catch {
        // 止まったプロセスは見ない
      }
    }, 100);
    return new Promise<void>((resolve, reject) => {
      this.waiting.push({ resolve, reject });
      child.stdin.write(`${JSON.stringify({ file, outdir, dpi, password: password ?? null, page: page ?? null })}\n`);
    }).finally(() => clearInterval(watch));
  }
}

/** PPM（P6 か P5、最大値 255）を読む */
export function readPpm(data: Uint8Array): Raster {
  let at = 0;
  const token = (): string => {
    for (;;) {
      while (at < data.length && /\s/.test(String.fromCharCode(data[at]!))) at++;
      if (data[at] === 0x23) {
        while (at < data.length && data[at] !== 0x0a) at++;
        continue;
      }
      break;
    }
    let s = "";
    while (at < data.length && !/\s/.test(String.fromCharCode(data[at]!))) s += String.fromCharCode(data[at++]!);
    return s;
  };
  const magic = token();
  const width = Number(token());
  const height = Number(token());
  const max = Number(token());
  at++; // 最大値の後の空白1つ
  if ((magic !== "P6" && magic !== "P5") || max !== 255) throw new Error(`読めない PPM: ${magic} ${max}`);
  const n = magic === "P6" ? 3 : 1;
  const body = data.subarray(at, at + width * height * n);
  if (body.length !== width * height * n) throw new Error("PPM の画素が足りない");
  if (n === 3) return { width, height, data: new Uint8Array(body) };
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < body.length; i++) rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = body[i]!;
  return { width, height, data: rgb };
}

/** dir の中の page-<番号>.<拡張子> を番号順に読む */
function readPages(dir: string): Raster[] {
  const files = readdirSync(dir)
    .map((f) => ({ f, m: /-(\d+)\.(ppm|pnm|pgm)$/.exec(f) }))
    .filter((x) => x.m)
    .sort((a, b) => Number(a.m![1]) - Number(b.m![1]));
  return files.map(({ f }) => readPpm(new Uint8Array(readFileSync(join(dir, f)))));
}

/** dir に描いた1ページ（ちょうど1つでなければ失敗） */
function onePage(dir: string, what: string): Raster {
  const pages = readPages(dir);
  if (pages.length !== 1) throw new Error(`${what}：1ページを描いたはずが ${pages.length} ページ`);
  return pages[0]!;
}

async function withDir<T>(f: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "audit-render-"));
  try {
    return await f(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const poppler: Renderer = {
  name: "poppler（pdftoppm）",
  version: () => run("pdftoppm", ["-v"]).split("\n")[0] || run("pdftoppm", ["-v"]),
  render: (file, dpi, password) =>
    withDir(async (dir) => {
      await runAsync("pdftoppm", ["-cropbox", "-r", String(dpi), ...(password !== undefined ? ["-upw", password] : []), file, join(dir, "page")]);
      return readPages(dir);
    }),
  renderPage: (file, page, dpi, password) =>
    withDir(async (dir) => {
      await runAsync("pdftoppm", ["-cropbox", "-r", String(dpi), "-f", String(page), "-l", String(page), ...(password !== undefined ? ["-upw", password] : []), file, join(dir, "page")]);
      return onePage(dir, "poppler");
    }),
};

export const mupdf: Renderer = {
  name: "MuPDF（mutool）",
  version: () => run("mutool", ["-v"]).trim(),
  render: (file, dpi, password) =>
    withDir(async (dir) => {
      await runAsync("mutool", ["draw", "-q", "-r", String(dpi), "-c", "rgb", ...(password !== undefined ? ["-p", password] : []), "-o", join(dir, "page-%d.pnm"), file]);
      return readPages(dir);
    }),
  renderPage: (file, page, dpi, password) =>
    withDir(async (dir) => {
      await runAsync("mutool", ["draw", "-q", "-r", String(dpi), "-c", "rgb", ...(password !== undefined ? ["-p", password] : []), "-o", join(dir, "page-%d.pnm"), file, String(page)]);
      return onePage(dir, "MuPDF");
    }),
};

export const ghostscript: Renderer = {
  name: "Ghostscript",
  version: () => `Ghostscript ${run("gs", ["--version"]).trim()}`,
  render: (file, dpi, password) => withDir(async (dir) => (await runAsync("gs", gsArgs(file, dir, dpi, password)), readPages(dir))),
  renderPage: (file, page, dpi, password) =>
    withDir(async (dir) => (await runAsync("gs", [`-dFirstPage=${page}`, `-dLastPage=${page}`, ...gsArgs(file, dir, dpi, password)]), onePage(dir, "Ghostscript"))),
};

function gsArgs(file: string, dir: string, dpi: number, password?: string): string[] {
  return [
    "-q",
    "-dSAFER",
    "-dBATCH",
    "-dNOPAUSE",
    "-sDEVICE=ppmraw",
    `-r${dpi}`,
    "-dUseCropBox",
    "-dPrinted=false", // 画面に表示するときの注釈・画像の扱い（ビューアと同じ）
    "-dTextAlphaBits=4",
    "-dGraphicsAlphaBits=4",
    ...(password !== undefined ? [`-sPDFPassword=${password}`] : []),
    `-sOutputFile=${join(dir, "page-%d.ppm")}`,
    file,
  ];
}

export const pdfjs: Renderer = {
  name: "pdf.js（Firefox）",
  version: () => {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../../node_modules/pdfjs-dist/package.json", import.meta.url)), "utf8")) as { version: string };
    return `pdf.js ${pkg.version}`;
  },
  render: (file, dpi, password) =>
    withDir(async (dir) => {
      await pdfjsServer.request(file, dir, dpi, password);
      return readPages(dir);
    }),
  renderPage: (file, page, dpi, password) =>
    withDir(async (dir) => {
      await pdfjsServer.request(file, dir, dpi, password, page);
      return onePage(dir, "pdf.js");
    }),
};
const pdfjsServer = new RenderServer(() => process.execPath, [join(here, "pdfjs.mjs"), "--serve"]);

/** run.sh が用意した仮想環境の Python（pypdfium2 を固定の版で入れてある） */
function python(): string {
  const p = process.env.AUDIT_PYTHON;
  if (!p) throw new Error("AUDIT_PYTHON が未設定（run.sh から実行すること）");
  return p;
}

export const pdfium: Renderer = {
  name: "PDFium（Chrome）",
  version: () => run(python(), ["-c", "import pypdfium2.version as v; print('PDFium', v.PDFIUM_INFO, '/ pypdfium2', v.PYPDFIUM_INFO)"]).trim(),
  render: (file, dpi, password) =>
    withDir(async (dir) => {
      await pdfiumServer.request(file, dir, dpi, password);
      return readPages(dir);
    }),
  renderPage: (file, page, dpi, password) =>
    withDir(async (dir) => {
      await pdfiumServer.request(file, dir, dpi, password, page);
      return onePage(dir, "PDFium");
    }),
};
const pdfiumServer = new RenderServer(python, ["-I", join(here, "pdfium.py"), "--serve"]);

export const RENDERERS: readonly Renderer[] = [poppler, mupdf, ghostscript, pdfjs, pdfium];

/** バイト列をファイルにして描く */
export function renderBytes(r: Renderer, data: Uint8Array, dpi: number, password?: string): Promise<Raster[]> {
  return withDir(async (dir) => {
    const file = join(dir, "in.pdf");
    writeFileSync(file, data);
    return await r.render(file, dpi, password);
  });
}

/** 画素の矩形 [x0, y0, x1, y1)（左上が原点、x1・y1 は含まない） */
export type PixelBox = readonly [number, number, number, number];

export interface Difference {
  /** 違う画素の数 */
  readonly pixels: number;
  /** 違う画素を囲む矩形（なければ null） */
  readonly box: PixelBox | null;
}

/**
 * 2つの描画の違い。except の矩形の中の画素は比べない（直した部分）。大きさが違えば、全体が違うとみなす。
 * 許容差は置かない（条件1：1ピクセルも変わらない）。
 */
export function difference(a: Raster, b: Raster, except: readonly PixelBox[] = []): Difference {
  if (a.width !== b.width || a.height !== b.height) return { pixels: Math.max(a.width * a.height, b.width * b.height), box: [0, 0, Math.max(a.width, b.width), Math.max(a.height, b.height)] };
  let pixels = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const skip = (x: number, y: number) => except.some(([ex0, ey0, ex1, ey1]) => x >= ex0 && x < ex1 && y >= ey0 && y < ey1);
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 3;
      if (a.data[i] === b.data[i] && a.data[i + 1] === b.data[i + 1] && a.data[i + 2] === b.data[i + 2]) continue;
      if (except.length > 0 && skip(x, y)) continue;
      pixels++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  }
  return { pixels, box: pixels > 0 ? [x0, y0, x1, y1] : null };
}

/**
 * 後ろを送った描画の違い（requirements.md 1-3 の、行の数が変わるときの読み方：送られた行・図形・画像が、画素の形を保った
 * まま行送りの向きに同じ長さだけ動き、ほかは1画素も変わらない。2026-12-09 ユーザーの決定「形を保って動くならよい」）。
 * a は元、b は直したもの、aBand・bBand はそれぞれの段落の帯（比べない）、n は送る画素の数（下へ正）。
 *   物：a の、帯の外の、地（a でいちばん多い色）でない画素の、8方向につながったかたまり。
 *   動いた物：上の端が from（段落の下の端）より下にあり、その画素がどれも、b で n 画素下に同じ色である物（行き先は、
 *     ページの中で、bBand にかからない）のうち、元の所が b で a のままでないか、先に動いた物が重なるもの。ほかは動かない物。
 *   期待する描画：a から、aBand と動いた物を地にして、動いた物を n 画素下に描く。動いた物の行き先の矩形に、動かない物の
 *     画素があれば（重なる）、その画素は違うと数える。
 * b の、bBand の外が、期待する描画と1画素も違わないかを数える。skip は、元の文書にあった重なりの所（送る側の字が重なって
 * いた、動かない字。paragraph.ts の sentGlyphs が MuPDF の字で元のままを確かめたもの）：物に入れず、その所と、そこに
 * 隠れていた物の送られた先（n 画素下）は比べない（重なった物どうしの画素は分けられない）。
 */
export function sentDifference(a: Raster, b: Raster, aBand: PixelBox, bBand: PixelBox, from: number, n: number, skip: readonly PixelBox[] = [], cut = Infinity, goneBoxes?: PixelBox[]): Difference {
  if (a.width !== b.width || a.height !== b.height) return { pixels: Math.max(a.width * a.height, b.width * b.height), box: [0, 0, Math.max(a.width, b.width), Math.max(a.height, b.height)] };
  const { width: w, height: h } = a;
  const color = (r: Raster, i: number) => (r.data[i * 3]! << 16) | (r.data[i * 3 + 1]! << 8) | r.data[i * 3 + 2]!;
  const inside = ([x0, y0, x1, y1]: PixelBox, x: number, y: number) => x >= x0 && x < x1 && y >= y0 && y < y1;
  const skipped = (x: number, y: number) => skip.some((s) => inside(s, x, y));
  const counts = new Map<number, number>();
  for (let i = 0; i < w * h; i++) counts.set(color(a, i), (counts.get(color(a, i)) ?? 0) + 1);
  let ground = 0xffffff;
  let most = -1;
  for (const [c, k] of counts) if (k > most) (most = k, (ground = c));

  // 物を見つける（8方向につながった、地でない画素）
  const label = new Int32Array(w * h).fill(-1);
  const boxes: [number, number, number, number][] = [];
  const stack: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (label[i] !== -1 || color(a, i) === ground || inside(aBand, i % w, Math.floor(i / w)) || skipped(i % w, Math.floor(i / w))) continue;
    const id = boxes.length;
    const bb: [number, number, number, number] = [w, h, 0, 0];
    label[i] = id;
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
          if (label[k] !== -1 || color(a, k) === ground || inside(aBand, u, v) || skipped(u, v)) continue;
          label[k] = id;
          stack.push(k);
        }
      }
    }
    boxes.push(bb);
  }

  // 動いた物：動いた先が a の形と同じで、元の所が b で a のままでない（または、先に動くと決めた物が上に来た）もの。
  // 行送りが n 画素ちょうどの段では、同じ語が n 画素おきに並ぶ（両端揃えの行の終わり）ので、元の所が a のままの物は、
  // 動かない物とみなす。ただし、送る向きの手前から動いて来た物がその画素に重なるなら、それも動いた物（同じ形が続く段）
  const moved = boxes.map(() => false);
  // ページをまたぐ流れ（flow.ts）：動いた先の上の端が cut より下の物は、足したページへ行く。元の所が b で a のままでなければ、
  // このページからは消えた物（足したページに来たかは、flow.ts の sheetDifference で見る）
  const gone = boxes.map(() => false);
  const landed = new Uint8Array(w * h);
  const order = boxes.map((_, id) => id);
  if (n < 0) order.reverse();
  for (const id of order) {
    const [x0, y0, x1, y1] = boxes[id]!;
    if (n !== 0 && y0 >= from && y0 + n >= cut) {
      let cleared = false;
      for (let y = y0; y < y1 && !cleared; y++) for (let x = x0; x < x1; x++) if (label[y * w + x] === id && color(b, y * w + x) !== color(a, y * w + x)) (cleared = true);
      if (cleared) {
        gone[id] = true;
        goneBoxes?.push([x0, y0, x1, y1]);
        continue;
      }
    }
    if (n === 0 || y0 < from || y0 + n < 0 || y1 + n > h) continue;
    if (x0 < bBand[2] && x1 > bBand[0] && y0 + n < bBand[3] && y1 + n > bBand[1]) continue;
    let fits = true;
    let stays = !(x0 < bBand[2] && x1 > bBand[0] && y0 < bBand[3] && y1 > bBand[1]);
    let under = false;
    for (let y = y0; y < y1 && fits; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * w + x;
        if (label[i] !== id) continue;
        if (!skipped(x, y + n) && color(b, i + n * w) !== color(a, i)) (fits = false);
        if (color(b, i) !== color(a, i)) stays = false;
        if (landed[i]) under = true;
      }
    }
    if (!fits || (stays && !under)) continue;
    moved[id] = true;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (label[y * w + x] === id) landed[(y + n) * w + x] = 1;
  }

  // 期待する描画
  const want = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) want[i] = inside(aBand, i % w, Math.floor(i / w)) || (label[i] !== -1 && (moved[label[i]!] || gone[label[i]!])) ? ground : color(a, i);
  const overlap = new Uint8Array(w * h);
  boxes.forEach(([x0, y0, x1, y1], id) => {
    if (!moved[id]) return;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (want[(y + n) * w + x] !== ground && label[(y + n) * w + x] !== -1 && !moved[label[(y + n) * w + x]!]) overlap[(y + n) * w + x] = 1;
  });
  boxes.forEach(([x0, y0, x1, y1], id) => {
    if (!moved[id]) return;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (label[y * w + x] === id) want[(y + n) * w + x] = color(a, y * w + x);
  });

  let pixels = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (inside(bBand, x, y) || skipped(x, y) || skipped(x, y - n)) continue;
      if (color(b, i) === want[i] && !overlap[i]) continue;
      pixels++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  }
  return { pixels, box: pixels > 0 ? [x0, y0, x1, y1] : null };
}

/** from の行から下で、ページの地（描画でいちばん多い色）の画素の割合 */
export function groundShare(r: Raster, from: number): number {
  const counts = new Map<number, number>();
  for (let i = 0; i < r.width * r.height; i++) {
    const c = (r.data[i * 3]! << 16) | (r.data[i * 3 + 1]! << 8) | r.data[i * 3 + 2]!;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const ground = [...counts].reduce((m, e) => (e[1] > m[1] ? e : m), [0xffffff, -1])[0];
  let n = 0;
  let all = 0;
  for (let y = Math.max(0, from); y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      const i = y * r.width + x;
      all++;
      if (((r.data[i * 3]! << 16) | (r.data[i * 3 + 1]! << 8) | r.data[i * 3 + 2]!) === ground) n++;
    }
  }
  return all === 0 ? 1 : n / all;
}

/** 白でない画素の数（描画が空でないことを確かめる） */
export function inked(r: Raster, box?: PixelBox): number {
  const [x0, y0, x1, y1] = box ?? [0, 0, r.width, r.height];
  let n = 0;
  for (let y = Math.max(0, y0); y < Math.min(r.height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(r.width, x1); x++) {
      const i = (y * r.width + x) * 3;
      if (r.data[i] !== 255 || r.data[i + 1] !== 255 || r.data[i + 2] !== 255) n++;
    }
  }
  return n;
}

/**
 * ユーザー空間の矩形（回転のないページ。CropBox の左下が原点）を、dpi で描いた画素の矩形にする。margin は画素で外へ広げる幅。
 */
export function pixelBox(box: readonly [number, number, number, number], crop: readonly [number, number, number, number], dpi: number, margin: number): PixelBox {
  const s = dpi / 72;
  const [cx0, , , cy1] = crop;
  const x0 = Math.floor((Math.min(box[0], box[2]) - cx0) * s) - margin;
  const x1 = Math.ceil((Math.max(box[0], box[2]) - cx0) * s) + margin;
  const y0 = Math.floor((cy1 - Math.max(box[1], box[3])) * s) - margin;
  const y1 = Math.ceil((cy1 - Math.min(box[1], box[3])) * s) + margin;
  return [x0, y0, x1, y1];
}
