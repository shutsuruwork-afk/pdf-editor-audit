// 条件4（requirements.md 4-1〜4-4）：画面で直すときの、待つ時間と固まる時間を、利用者と同じく外から測る。
// 画面のコードは読まない。測るのはブラウザ（Chromium）の側の記録だけ：
//   見えた時刻：画面の1コマごとの画像と、そのコマが画面に出た時刻（DevTools プロトコルの Page.startScreencast。
//     コマは画面が変わったときだけ来る）。どこが変わったかは、監査役の文書のモデル（字の位置）から決める。
//   固まった時間：画面の主スレッドの1つ1つの仕事の長さ（Chromium のトレースの toplevel の仕事。描画の更新も1つの
//     仕事）。W3C の Long Tasks API と同じものを、50ms 未満も含めて見る。Web Worker の仕事は画面を止めないので数えない。
//   押した・打った時刻：入力の事件の timeStamp（ブラウザが入力を受け取った時刻）。
// 時刻はどれも、エポックからのミリ秒にそろえる（トレースの時計とは、ページで console.timeStamp を打ってそろえる）。
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { Browser, CDPSession, Locator, Page } from "playwright";
import { advanceOf, linePositions, type Doc, type FontKey, type LineSpec } from "./docs";
import { buildWeb } from "./webbuild";

// --- 画面を組み立てて配る ------------------------------------------------------
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

export interface App {
  readonly origin: string;
  close(): Promise<void>;
}

/** 実装者の手順（vite build）で、利用者に届く形の画面を組み立て（webbuild.ts）、手元（127.0.0.1）で配る。出力先は監査役の一時フォルダ */
export async function buildAndServe(target: string): Promise<App> {
  const work = mkdtempSync(join(tmpdir(), "audit-comfort-"));
  const dist = join(work, "dist");
  buildWeb(target, dist);
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    const file = resolve(dist, `.${path === "/" ? "/index.html" : path}`);
    if (!file.startsWith(dist + sep) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(work, { recursive: true, force: true });
    },
  };
}

// --- 場面と測ったもの ----------------------------------------------------------
export interface Scenario {
  readonly name: string;
  readonly doc: Doc;
  /** 直す行（1ページの LineSpec の key）と、字を入れる位置（行の何字目の前か） */
  readonly line: string;
  readonly at: number;
  /** 打つ字（幅のある字だけ：見えたかを字の場所で見るため） */
  readonly type: string;
  /** 打つ間隔（ms） */
  readonly gap: number;
  /**
   * 1字ずつ打たず、語をまとめて入れる（IME で変換して確定した語は、1つの文字列で届く：keydown のない insertText の入力。
   * Playwright の keyboard.insertText、CDP の Input.insertText）。見えるまでの時間は、確定した時刻から字ごとに測る
   */
  readonly commit?: boolean;
}

/** 固まった時間を見る区切り */
export const PHASES = ["画面を開く", "ファイルを開く", "マウスを行に動かす", "行を押す", "字を打つ", "打ち終えたあと", "直し終える", "元に戻す・やり直す", "保存する"] as const;
export type Phase = (typeof PHASES)[number];

export interface Measurement {
  /** 画面を開き始めてから、画面が描き終わるまで（ms） */
  readonly start: number | null;
  /** ファイルを選んでから、1ページの見えている部分が描き終わるまで（ms） */
  readonly open: number | null;
  /** 行を押してから、直せる様子（枠・キャレット）が見えるまで（ms） */
  readonly click: number | null;
  /** 字ごとに、打ってから、その字の場所が描き変わるまで（ms）。見えなければ null */
  readonly keys: readonly (number | null)[];
  /** 保存を押してから「保存しました」が出るまで（ms） */
  readonly save: number | null;
  /** 区切りごとの、主スレッドのいちばん長い仕事（ms）と、その時刻（ファイルを選んでからの ms）。その区切りを行わなかった回は null */
  readonly longest: Readonly<Record<Phase, { readonly ms: number; readonly at: number; readonly what: string } | null>>;
  /** 数えなかった、測る道具の命令だけの仕事のうち、いちばん長いもの（ms。報告用） */
  readonly toolLongest: number;
  /** 保存したバイト列 */
  readonly saved: Uint8Array | null;
  /** 1ページの見えている部分の矩形（ビューポートの画素） */
  readonly view: Rect;
  /** 落ち着いた画面（1ページの見えている部分を含むコマ）：開いたとき・直し終えたとき・元に戻したとき・やり直したとき */
  readonly opened: Pixels | null;
  readonly edited: Pixels | null;
  readonly undone: Pixels | null;
  readonly redone: Pixels | null;
  /** 元に戻す・やり直すを押した回数（押せなくなるまで） */
  readonly undoClicks: number;
  readonly redoClicks: number;
}

// --- 画像 ----------------------------------------------------------------------
export interface Pixels {
  readonly w: number;
  readonly h: number;
  readonly d: Uint8ClampedArray;
}
export interface Rect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
interface Frame {
  /** 画面に出た時刻（エポックからの ms） */
  readonly t: number;
  readonly png: Buffer;
  px?: Pixels;
}

async function decode(png: Buffer): Promise<Pixels> {
  const img = await loadImage(png);
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, d: ctx.getImageData(0, 0, img.width, img.height).data };
}
async function pixels(f: Frame): Promise<Pixels> {
  return (f.px ??= await decode(f.png));
}

/** 矩形の中で、画素が違う列（x）の並び。1画素は RGB の差の和が 48 を超えたら違うとする（PNG なので本来は 0 か大きい差） */
function changedColumns(a: Pixels, b: Pixels, r: Rect): boolean[] {
  const cols: boolean[] = [];
  for (let x = r.x0; x < r.x1; x++) {
    let hit = false;
    for (let y = r.y0; y < r.y1 && !hit; y++) {
      const o = (y * a.w + x) * 4;
      if (Math.abs(a.d[o]! - b.d[o]!) + Math.abs(a.d[o + 1]! - b.d[o + 1]!) + Math.abs(a.d[o + 2]! - b.d[o + 2]!) > 48) hit = true;
    }
    cols.push(hit);
  }
  return cols;
}
/**
 * 違う列が4つ以上続くところがあるか。キャレットは細い縦線（整数の位置で2列、半端な位置ではにじんで3列）なので、
 * 点滅しても数えない。字が描かれる・行が描き直されると、4列以上が続けて変わる
 */
function contentChanged(a: Pixels, b: Pixels, r: Rect): boolean {
  let run = 0;
  for (const c of changedColumns(a, b, r)) {
    run = c ? run + 1 : 0;
    if (run >= 4) return true;
  }
  return false;
}
/** 矩形の中の画素がすべて同じか */
export function sameRegion(a: Pixels, b: Pixels, r: Rect): boolean {
  return differingPixels(a, b, r) === 0;
}
/** 違う画素の数 */
export function differingPixels(a: Pixels, b: Pixels, r: Rect): number {
  let n = 0;
  for (let y = r.y0; y < r.y1; y++) {
    for (let x = r.x0; x < r.x1; x++) {
      const o = (y * a.w + x) * 4;
      if (a.d[o] !== b.d[o] || a.d[o + 1] !== b.d[o + 1] || a.d[o + 2] !== b.d[o + 2]) n++;
    }
  }
  return n;
}

// --- ページの中の記録 ------------------------------------------------------------
interface PageRecord {
  inputs: { k: string; t: number }[];
  saved: number | null;
  parts: number[][][];
  watch: () => void;
}

/**
 * 入力の時刻と「保存しました」の時刻の記録（ブラウザの API だけを使う）と、ファイルの保存の画面の代わりの受け皿。
 * 画面の仕事に混ざらないように、記録は軽くする：入力は時刻を足すだけ。「保存しました」を見張るのは、保存を押す直前に
 * watch() を呼んでから（DOM の変化の見張りは、画面の仕事のあとに走るので、保存のあいだだけにする）
 */
function recorder(): void {
  const w = window as unknown as { __comfort: PageRecord; showSaveFilePicker: unknown };
  const rec: PageRecord = { inputs: [], saved: null, parts: [], watch: () => {} };
  w.__comfort = rec;
  for (const k of ["change", "pointermove", "pointerdown", "keydown"]) addEventListener(k, (e) => rec.inputs.push({ k: k === "keydown" ? `key:${(e as KeyboardEvent).key}` : k, t: e.timeStamp }), true);
  // 確定した語（keydown のない insertText）。beforeinput の時刻を、語の字すべての「打った」時刻とする
  addEventListener("beforeinput", (e) => {
    const ie = e as InputEvent;
    if (ie.inputType === "insertText" && !ie.isComposing) rec.inputs.push({ k: `commit:${ie.data ?? ""}`, t: e.timeStamp });
  }, true);
  const seen = () => {
    if (rec.saved !== null) return;
    for (const el of document.querySelectorAll('[role="status"]')) if ((el.textContent ?? "").includes("保存しました")) rec.saved = performance.now();
  };
  rec.watch = () => new MutationObserver(seen).observe(document, { subtree: true, childList: true, characterData: true });
  w.showSaveFilePicker = async (opts?: { suggestedName?: string }) => ({
    kind: "file",
    name: opts?.suggestedName ?? "out.pdf",
    getFile: async () => new File([], opts?.suggestedName ?? "out.pdf"),
    queryPermission: async () => "granted",
    requestPermission: async () => "granted",
    createWritable: async () => {
      const parts: number[][] = [];
      return {
        write: async (d: unknown) => {
          const data = d instanceof Blob ? new Uint8Array(await d.arrayBuffer()) : d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null;
          if (!data) throw new Error("監査役の受け皿が知らない書き方");
          parts.push(Array.from(data));
        },
        close: async () => {
          rec.parts.push(parts);
        },
        abort: async () => {},
      };
    },
  });
}

interface ScreencastFrameEvent {
  data: string;
  sessionId: number;
  metadata: { timestamp?: number };
}

/** 画面のコマを受け取り続ける */
class Screen {
  readonly frames: Frame[] = [];
  /** 最後に中身が変わったのを見た時刻（エポックからの ms） */
  changedAt = 0;
  /**
   * 4-4 の比べに使うコマを待つときの、落ち着いたとみなす長さの下限（ms）。ファイルを開いて1ページを描き終えるまでに
   * かかった時間の2倍にする（measure）。忙しい機械では画面の応えが遅く、決まった長さの静けさでは、描き終える前の
   * コマを取ってしまう（画面の取り違えではなく、待ち方の不足）。その機械で1ページを描くのにかかる時間に合わせて待つ
   */
  steady = 0;
  /** CPU を遅くしたとき（MeasureOptions.throttle）の倍率：落ち着くのを待つ長さも、その倍にする */
  private constructor(private readonly cdp: CDPSession, private readonly slow: number) {}
  static async start(page: Page, slow = 1): Promise<Screen> {
    const cdp = await page.context().newCDPSession(page);
    const s = new Screen(cdp, slow);
    cdp.on("Page.screencastFrame", (f: ScreencastFrameEvent) => {
      s.frames.push({ t: (f.metadata.timestamp ?? NaN) * 1000, png: Buffer.from(f.data, "base64") });
      cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
    return s;
  }
  async stop(): Promise<void> {
    await this.cdp.send("Page.stopScreencast").catch(() => {});
  }
  /** 時刻 t より前の最後のコマ */
  before(t: number): Frame | undefined {
    for (let i = this.frames.length - 1; i >= 0; i--) if (this.frames[i]!.t <= t) return this.frames[i];
    return undefined;
  }
  /**
   * 矩形の中身が quiet ms のあいだ変わらなくなるまで待つ（最長 max ms）。キャレットの点滅（3列までの縦線）は変化に数えない。
   * 返すのは、待ち終えたときの最後のコマ
   */
  async settle(r: Rect, quietMs: number, maxMs: number): Promise<Frame | undefined> {
    const [quiet, max] = [quietMs * this.slow, maxMs * this.slow];
    const start = Date.now();
    let seen = this.frames.length;
    let last: Frame | undefined = this.frames[seen - 1];
    let lastChange = start;
    while (Date.now() - start < max) {
      await new Promise((res) => setTimeout(res, 50));
      for (; seen < this.frames.length; seen++) {
        const f = this.frames[seen]!;
        if (last && contentChanged(await pixels(last), await pixels(f), r)) this.changedAt = lastChange = Date.now();
        last = f;
      }
      if (Date.now() - lastChange >= quiet) return last;
    }
    throw new Error(`画面が ${max}ms たっても落ち着かない`);
  }
  /** 4-4 の比べに使うコマ：settle と同じだが、落ち着いたとみなす長さを steady より短くしない */
  async settleSteady(r: Rect, quietMs: number, maxMs: number): Promise<Frame | undefined> {
    const k = Math.max(1, this.steady / (quietMs * this.slow));
    return this.settle(r, quietMs * k, maxMs * k);
  }
}

// --- トレース --------------------------------------------------------------------
interface TraceEvent {
  name: string;
  cat: string;
  ph: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  args?: {
    data?: { message?: string; type?: string; url?: string; functionName?: string };
    src_func?: string;
    src_file?: string;
    chrome_mojo_event_info?: { mojo_interface_tag?: string; watcher_notify_interface_tag?: string };
  };
}

/** 主スレッドの1つの仕事：始まり（エポックからの ms）・長さ（ms）・何の仕事か（記録の名前。報告用） */
export interface Task {
  readonly s: number;
  readonly d: number;
  readonly what: string;
}

/** 仕事の中身の、いちばん長い入れ子の記録の名前（報告用：何に時間を使ったか） */
function describeTask(top: TraceEvent, inner: readonly TraceEvent[]): string {
  const where = top.args?.chrome_mojo_event_info?.mojo_interface_tag ?? top.args?.chrome_mojo_event_info?.watcher_notify_interface_tag ?? top.args?.src_func ?? top.name;
  const child = inner.filter((e) => e !== top && e.name !== "ThreadControllerImpl::RunTask").reduce<TraceEvent | null>((a, e) => (a === null || (e.dur ?? 0) > (a.dur ?? 0) ? e : a), null);
  if (!child) return where;
  const d = child.args?.data;
  const detail = d?.type ?? d?.functionName ?? (d?.url ? d.url.replace(/^.*\//, "") : undefined);
  return `${where} > ${child.name}${detail ? `(${detail})` : ""}`;
}

/**
 * 測る道具（Playwright）の命令だけの仕事か：DevTools プロトコルの命令を受けた仕事で、中で画面の事件（EventDispatch）が
 * 起きていないもの。要素を探す・位置を聞くなど、利用者が使うときにはない仕事なので数えない。命令が画面の事件を起こした
 * とき（ファイルを選ぶと change が起きる）は、画面の仕事を含むので、そのまま数える。
 * 要素を探す命令は、画面が落ち着いてからだけ出す（measure）。忙しいときに出すと、画面が次のコマで行う計算（スタイル・
 * 配置）を命令の中で先に行わせ、その分を数え落とすため。
 */
function toolOnly(inner: readonly TraceEvent[]): boolean {
  const devtools = inner.some((e) => e.name === "Receive mojo message" && /DevTools/.test(e.args?.chrome_mojo_event_info?.mojo_interface_tag ?? ""));
  return devtools && !inner.some((e) => e.name === "EventDispatch");
}

/**
 * 画面の主スレッドの、1つ1つの仕事（入れ子になった toplevel の記録は、外側の1つに数える）。時刻はエポックからの ms。
 * 測る道具の命令だけの仕事（toolOnly）は除く
 */
function mainThreadTasks(events: TraceEvent[], sync: number): { tasks: Task[]; tool: Task[] } {
  const mark = events.find((e) => e.name === "TimeStamp" && e.args?.data?.message === "audit:sync");
  if (!mark) throw new Error("トレースに時刻合わせの印がない");
  const offset = sync - mark.ts / 1000;
  // 同じ時刻に始まる記録は、長いもの（外側）を先に
  const mine = events.filter((e) => e.pid === mark.pid && e.tid === mark.tid && e.ph === "X" && e.dur !== undefined).sort((a, b) => a.ts - b.ts || b.dur! - a.dur!);
  const out: Task[] = [];
  const tool: Task[] = [];
  let end = -Infinity;
  for (let i = 0; i < mine.length; i++) {
    const e = mine[i]!;
    if (e.ts < end || !e.cat.split(",").includes("toplevel")) continue; // 外側の仕事の中、または仕事の外の記録
    end = e.ts + e.dur!;
    let j = i + 1;
    while (j < mine.length && mine[j]!.ts < end) j++;
    const inner = mine.slice(i, j);
    (toolOnly(inner) ? tool : out).push({ s: e.ts / 1000 + offset, d: e.dur! / 1000, what: e.dur! >= 20_000 ? describeTask(e, inner) : e.name });
  }
  return { tasks: out, tool };
}

// --- 測る ----------------------------------------------------------------------
function fontAt(line: LineSpec, at: number): FontKey {
  let n = 0;
  for (const r of line.runs) {
    n += [...r.text].length;
    if (at < n) return r.font;
  }
  return line.runs[line.runs.length - 1]!.font;
}

function viewOf(box: { x: number; y: number; width: number; height: number }): Rect {
  return { x0: Math.max(0, Math.ceil(box.x)), y0: Math.max(0, Math.ceil(box.y)), x1: Math.min(1280, Math.floor(box.x + box.width)), y1: Math.min(900, Math.floor(box.y + box.height)) };
}
/**
 * 1ページの見えている部分：ページの画の矩形を、画面の窓と、ページを切り取って見せる枠（はみ出しを隠す箱）で切り、
 * ページの上に重なる画面の枠（上の帯・下の状態の行など。押すのはページへ通すものも）を除いたもの。枠に隠れた所は
 * ページの画素ではないので比べない（状態の行の字は、直したかどうかで変わる）。ページの画と同じ箱の中のもの（直す枠・
 * キャレット・字の層）はページに見えているものとして比べる。見えている所を確かめるだけで、画面のコードは読まない
 * （ブラウザの組んだ箱の位置を外から聞く）
 */
async function visibleView(img: Locator): Promise<{ view: Rect; area: Rect }> {
  const { page, area } = await img.evaluate((el) => {
    const b = el.getBoundingClientRect();
    // area：ページを見せる所（はみ出しを隠す箱をすべて重ねた内側。なければ窓）
    let [x0, y0, x1, y1] = [0, 0, window.innerWidth, window.innerHeight];
    for (let a = el.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      const q = a.getBoundingClientRect();
      x0 = Math.max(x0, q.left + a.clientLeft);
      y0 = Math.max(y0, q.top + a.clientTop);
      x1 = Math.min(x1, q.left + a.clientLeft + a.clientWidth);
      y1 = Math.min(y1, q.top + a.clientTop + a.clientHeight);
    }
    let [px0, py0, px1, py1] = [Math.max(b.left, x0), Math.max(b.top, y0), Math.min(b.right, x1), Math.min(b.bottom, y1)];
    // ページの上に重なるもの：ページの画の箱（親）の外にあり、その祖先でもない、見えている要素。普通の流れでは重ならない
    // ので、重なるのは上に置かれた枠。重なる側（上下左右の近い方）から、ページの見えている部分を削る
    const holder = el.parentElement ?? el;
    for (const o of Array.from(document.body.querySelectorAll("*"))) {
      if (holder.contains(o) || o.contains(holder)) continue;
      const cs = getComputedStyle(o);
      if (cs.visibility !== "visible" || Number(cs.opacity) === 0) continue;
      const q = o.getBoundingClientRect();
      if (q.width <= 0 || q.height <= 0 || q.right <= px0 || q.left >= px1 || q.bottom <= py0 || q.top >= py1) continue;
      const cut = [
        [q.bottom - py0, () => (py0 = q.bottom)],
        [py1 - q.top, () => (py1 = q.top)],
        [q.right - px0, () => (px0 = q.right)],
        [px1 - q.left, () => (px1 = q.left)],
      ] as const;
      cut.reduce((a, c) => (c[0] < a[0] ? c : a))[1]();
    }
    return {
      page: { x: px0, y: py0, width: px1 - px0, height: py1 - py0 },
      area: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
    };
  });
  return { view: viewOf(page), area: viewOf(area) };
}

/** 名前のボタンを、押せなくなるまで押す（最多 20 回。押すたびに画面が落ち着くのを待つ）。押した回数を返す */
async function pressUntilDisabled(page: Page, screen: Screen, view: Rect, name: string, hurry?: number): Promise<number> {
  const button = page.getByRole("button", { name, exact: true });
  for (let n = 0; n < 20; n++) {
    if (await button.isDisabled()) {
      if (hurry === undefined) return n;
      // 急ぐ人：押せなくなったら画面が落ち着くのを見て、まだ押せなければ終える（落ち着いたら押せるなら、また押す）
      await screen.settleSteady(view, 500, 20_000);
      if (await button.isDisabled()) return n;
    }
    await button.click({ force: true });
    if (hurry === undefined) await screen.settleSteady(view, 200, 10_000);
    else await page.waitForTimeout(hurry);
  }
  throw new Error(`「${name}」を 20 回押しても押せなくならない`);
}

/**
 * 直し終える：ページの外の、何もない所（away）を押し、直す入力欄が消えて画面が落ち着くまで待つ。返すのは落ち着いたコマ。
 * 入力欄が消えなければ、直し終わっていない（比べるコマが「直し終えたとき」にならない）ので、検査を止める
 */
async function finishEditing(page: Page, screen: Screen, view: Rect, away: { x: number; y: number }): Promise<Frame | undefined> {
  await page.mouse.click(away.x, away.y);
  const textbox = page.getByRole("textbox");
  for (let n = 0; n < 20; n++) {
    const f = await screen.settleSteady(view, 500, 10_000);
    if ((await textbox.count()) === 0) return f;
  }
  throw new Error(`ページの外（${away.x}, ${away.y}）を押しても、直す入力欄が消えない`);
}

/** 画面が落ち着くのを待ち、ready（要素を探す命令）が真になるまで繰り返す（最多 20 回）。返すのは最後に落ち着いたコマ */
async function settleUntil(screen: Screen, r: Rect, quiet: number, ready: () => Promise<boolean>): Promise<Frame | undefined> {
  for (let n = 0; n < 20; n++) {
    const f = await screen.settle(r, quiet, 20_000);
    if (await ready()) return f;
  }
  throw new Error("画面が落ち着いても、待っている要素が出ない");
}

/** 場面を1回、画面で行い、待つ時間と固まった時間を測る。file は開く PDF を書く一時ファイル */
export interface MeasureOptions {
  /** 「元に戻す」「やり直す」も行う（4-4 の画素の比べと、その区切りの時間のため。測り直しでは要るときだけ） */
  readonly undo: boolean;
  /**
   * 画面の CPU をこの倍だけ遅くする（DevTools プロトコルの Emulation.setCPUThrottlingRate）。遅い機械でも 4-4（画面に
   * 見えているものが操作の結果どおり）が成り立つかを見るため。人の手の速さ（打つ間合い）は変えず、画面が落ち着くのを
   * 待つ長さだけ、同じ倍にする。時間（4-1〜4-3）はこの測り方では判定しない
   */
  readonly throttle?: number;
  /** 画面が落ち着くのを待つ長さの倍率（既定は throttle と同じ） */
  readonly patience?: number;
  /**
   * 急ぐ人：画面が描き終えるのを待たずに、人の手の間合い（場面の gap）で次の操作をする（打ち終えたらすぐ行の外を押し、
   * 「元に戻す」「やり直す」も gap ごとに押す）。押せなくなったら画面が落ち着くのを見て、押せればまた押す。4-4 のため
   */
  readonly hurry?: boolean;
}

export async function measure(browser: Browser, app: App, s: Scenario, file: string, opts: MeasureOptions = { undo: true }): Promise<Measurement> {
  writeFileSync(file, s.doc.data);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  let tracing = false;
  try {
    await context.addInitScript(recorder);
    const page = await context.newPage();
    await page.goto("about:blank");
    const slow = opts.throttle ?? 1;
    if (slow > 1) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: slow });
    const screen = await Screen.start(page, opts.patience ?? slow);
    await browser.startTracing(page, { categories: ["toplevel", "devtools.timeline"] });
    tracing = true;
    const whole: Rect = { x0: 0, y0: 0, x1: 1280, y1: 900 };

    // 画面を開く：開き始めてから、画面が落ち着くまで。要素を探すのは、画面が落ち着いてから（toolOnly の説明）
    await page.goto(`${app.origin}/`);
    const { sync, origin } = await page.evaluate(() => {
      console.timeStamp("audit:sync");
      return { sync: performance.timeOrigin + performance.now(), origin: performance.timeOrigin };
    });
    const input = page.locator("input[type=file]");
    const startFrame = await settleUntil(screen, whole, 500, async () => (await input.count()) > 0);
    // 画面に初めて中身が出た時刻（W3C Paint Timing の first-contentful-paint）。出る前は、待つ時間（4-3）に入る
    const fcp = await page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null);

    // ファイルを開く：選んでから、1ページが出て落ち着くまで
    const chosenAt = Date.now();
    await input.setInputFiles(file);
    const img = page.getByRole("img", { name: "1 ページ", exact: true });
    await settleUntil(screen, whole, 500, async () => (await img.count()) > 0);
    const box = (await img.boundingBox())!;
    const { view, area } = await visibleView(img);
    const openFrame = await screen.settle(view, 500, 20_000);
    screen.steady = 2 * Math.max(0, screen.changedAt - chosenAt);
    const crop = s.doc.crop[0]!;
    const scale = box.width / (crop[2] - crop[0]);
    const vx = (x: number) => box.x + (x - crop[0]) * scale;
    const vy = (y: number) => box.y + (crop[3] - y) * scale;
    // ページの外の、何もない所：ページを見せる所（area）のうち、ページの右の余白（狭ければ左の余白のページ寄り）の、
    // ページの見えている高さの半ば。画面の枠（上の帯・下の状態の行・ページの一覧）は「何もない所」ではないので、
    // 決まった座標では押さない
    const right = box.x + box.width;
    const away = {
      x: Math.round(right + 48 <= area.x1 ? (right + area.x1) / 2 : Math.max(area.x0 + 2, box.x - 16)),
      y: Math.round((view.y0 + view.y1) / 2),
    };

    // マウスを行に動かす・行を押す：字を入れる位置（字の境目）の、行の中ほど。人の手と同じく、動かしてから押す
    // （動かしたときの画面の仕事と、押したときの画面の仕事を、別の区切りに分ける）
    const line = s.doc.lines.find((l) => l.key === s.line && l.page === 0);
    if (!line) throw new Error(`1ページに行 ${s.line} がない`);
    const pos = linePositions(line);
    const x0 = s.at < pos.length ? pos[s.at]!.x : pos[pos.length - 1]!.x + pos[pos.length - 1]!.tx;
    const moveAt = Date.now();
    await page.mouse.move(vx(x0), vy(line.y + line.size * 0.3));
    await screen.settle(view, 300, 10_000);
    await page.mouse.down();
    await page.mouse.up();
    const textbox = page.getByRole("textbox");
    await settleUntil(screen, view, 300, async () => (await textbox.count()) > 0);

    // 字を打つ（確定した語なら、まとめて入れる）
    if (s.commit) {
      await page.keyboard.insertText(s.type);
      await page.waitForTimeout(s.gap);
    } else {
      for (const ch of s.type) {
        await page.keyboard.press(ch);
        await page.waitForTimeout(s.gap);
      }
    }
    // 打ち終えたあと：画面の中身が 0.7 秒変わらなくなるまで（打つ手が止まってからの描き直しも、この区切りに入る）
    if (!opts.hurry) await screen.settle(view, 700, 20_000);
    // 直し終える（ページの外の、何もない所を押す）
    const endEditAt = Date.now();
    const editedFrame = await finishEditing(page, screen, view, away);

    // 元に戻す：押せなくなるまで押す。やり直す：押せなくなるまで押す（どちらも最多 20 回）
    const undoAt = Date.now();
    // 元に戻した・やり直した所に直す枠が出ることがある（画面の示し方）：比べる前に、行の外を押して直し終える
    let undoClicks = 0;
    let redoClicks = 0;
    let undoneFrame: Frame | undefined;
    let redoneFrame: Frame | undefined;
    if (opts.undo) {
      const hurry = opts.hurry ? s.gap : undefined;
      undoClicks = await pressUntilDisabled(page, screen, view, "元に戻す", hurry);
      undoneFrame = await finishEditing(page, screen, view, away);
      redoClicks = await pressUntilDisabled(page, screen, view, "やり直す", hurry);
      redoneFrame = await finishEditing(page, screen, view, away);
    }

    // 保存する（ファイルの保存の画面の代わりの受け皿に書かせる）。「保存しました」は、ページの中の記録で待つ
    // （保存のあいだに要素を探す命令を出さない）
    const save = page.getByRole("button", { name: "保存", exact: true });
    await save.waitFor();
    await page.evaluate(() => (window as unknown as { __comfort: PageRecord }).__comfort.watch());
    const saveAt = Date.now();
    await save.click();
    for (let waited = 0; (await page.evaluate(() => (window as unknown as { __comfort: PageRecord }).__comfort.saved)) === null; waited += 50) {
      if (waited > 20_000) throw new Error("保存を押して 20 秒たっても「保存しました」が出ない");
      await page.waitForTimeout(50);
    }
    await screen.settle(view, 300, 10_000);
    const endAt = Date.now();
    await screen.stop();
    const trace = JSON.parse((await browser.stopTracing()).toString("utf8")) as { traceEvents: TraceEvent[] } | TraceEvent[];
    tracing = false;
    const rec = (await page.evaluate(() => (window as unknown as { __comfort: PageRecord }).__comfort)) as PageRecord;
    const at = (t: number) => origin + t;

    const change = rec.inputs.find((e) => e.k === "change");
    const moves = rec.inputs.filter((e) => e.k === "pointermove").map((e) => at(e.t));
    const downs = rec.inputs.filter((e) => e.k === "pointerdown").map((e) => at(e.t));
    const commits = rec.inputs.filter((e) => e.k.startsWith("commit:"));
    if (s.commit && (commits.length !== 1 || commits[0]!.k !== `commit:${s.type}`)) throw new Error(`確定した語の記録が1つでない: ${JSON.stringify(rec.inputs)}`);
    const keys = s.commit ? [...s.type].map(() => at(commits[0]!.t)) : rec.inputs.filter((e) => e.k.startsWith("key:")).map((e) => at(e.t));
    if (!change || downs.length < 3 || keys.length !== [...s.type].length) throw new Error(`入力の記録が足りない: ${JSON.stringify(rec.inputs)}`);
    const tChange = at(change.t);
    const tDown = downs[0]!;
    // 行に動かした時刻：動かし始めたあとの最初の pointermove（Date.now() の揺れは押す時刻と同じく 20ms まで見る）
    const tMove = moves.find((t) => t >= moveAt - 20 && t <= tDown) ?? tDown;
    // 押した時刻（ページの記録）。Date.now() でとった区切りの前後 20ms の揺れは、押した事件の時刻で正す
    const pressAfter = (t: number) => downs.find((d) => d >= t - 20) ?? t;
    const tEndEdit = pressAfter(endEditAt);
    const tUndo = pressAfter(undoAt);
    const tSaveClick = pressAfter(saveAt);
    const tSaved = rec.saved === null ? null : at(rec.saved);

    // 描き終わった時刻：落ち着いたコマと同じ中身になった最初のコマ
    const firstSame = async (from: number, until: number, target: Frame | undefined, r: Rect): Promise<number | null> => {
      if (!target) return null;
      const want = await pixels(target);
      for (const f of screen.frames) {
        if (f.t < from || f.t > until) continue;
        if (sameRegion(await pixels(f), want, r)) return f.t - from;
      }
      return null;
    };
    const start = await firstSame(origin, tChange, startFrame, whole);
    const open = await firstSame(tChange, tDown, openFrame, view);

    // 見えた時刻：t の直前のコマから、矩形の中身が変わった最初のコマ
    const firstChange = async (t: number, r: Rect, strict: boolean): Promise<number | null> => {
      const before = screen.before(t);
      if (!before) return null;
      const base = await pixels(before);
      for (const f of screen.frames) {
        if (f.t <= t) continue;
        const p = await pixels(f);
        if (strict ? contentChanged(base, p, r) : changedColumns(base, p, r).some(Boolean)) return f.t - t;
      }
      return null;
    };
    // 行を押す：行のまわり（行の上下に字の大きさの半分）が変わった最初のコマ
    const band: Rect = {
      x0: Math.max(0, Math.floor(vx(line.frame[0])) - 4),
      x1: Math.min(1280, Math.ceil(vx(line.frame[1])) + 4),
      y0: Math.max(0, Math.floor(vy(line.y + line.size * 1.5))),
      y1: Math.min(900, Math.ceil(vy(line.y - line.size * 0.5))),
    };
    const click = await firstChange(tDown, band, false);
    // 字を打つ：字ごとに、その字の場所（送りの幅 × 字の高さ）が描き変わった最初のコマ
    const keyMs: (number | null)[] = [];
    let x = x0;
    for (const [i, ch] of [...s.type].entries()) {
      const adv = advanceOf(line, fontAt(line, s.at), ch);
      const r: Rect = { x0: Math.floor(vx(x)), x1: Math.ceil(vx(x + adv)), y0: Math.floor(vy(line.y + line.size * 0.72)), y1: Math.ceil(vy(line.y - line.size * 0.12)) };
      keyMs.push(await firstChange(keys[i]!, r, true));
      x += adv;
    }

    // 固まった時間：区切りごとの、主スレッドのいちばん長い仕事
    const { tasks, tool } = mainThreadTasks(Array.isArray(trace) ? trace : trace.traceEvents, sync);
    // 画面を開く区切りは、画面に初めて中身が出てから（出る前は、固まって見える画面がまだない）。記録がなければ開き始めから
    const bounds: [Phase, number, number][] = [
      ["画面を開く", fcp === null ? origin : at(fcp), tChange],
      ["ファイルを開く", tChange, tMove],
      ["マウスを行に動かす", tMove, tDown],
      ["行を押す", tDown, keys[0]!],
      ["字を打つ", keys[0]!, keys[keys.length - 1]! + s.gap],
      ["打ち終えたあと", keys[keys.length - 1]! + s.gap, tEndEdit],
      ["直し終える", tEndEdit, opts.undo ? tUndo : tSaveClick],
      ["元に戻す・やり直す", opts.undo ? tUndo : tSaveClick, tSaveClick],
      ["保存する", tSaveClick, endAt],
    ];
    const longest = Object.fromEntries(
      bounds.map(([phase, from, to]) => {
        if (phase === "元に戻す・やり直す" && !opts.undo) return [phase, null];
        const top = tasks.filter((k) => k.s >= from && k.s < to).reduce((a, k) => (k.d > a.d ? k : a), { s: from, d: 0, what: "" });
        return [phase, { ms: top.d, at: top.s - tChange, what: top.what }];
      }),
    ) as Record<Phase, { ms: number; at: number; what: string } | null>;

    const saved = rec.parts.length === 1 ? Uint8Array.from(rec.parts[0]!.flat()) : null;
    const px = async (f: Frame | undefined) => (f ? await pixels(f) : null);
    return {
      start,
      open,
      click,
      keys: keyMs,
      save: tSaved === null ? null : tSaved - tSaveClick,
      longest,
      toolLongest: tool.filter((k) => k.s >= origin && k.s < endAt).reduce((a, k) => Math.max(a, k.d), 0),
      saved,
      view,
      opened: await px(openFrame),
      edited: await px(editedFrame),
      undone: await px(undoneFrame),
      redone: await px(redoneFrame),
      undoClicks,
      redoClicks,
    };
  } finally {
    if (tracing) await browser.stopTracing().catch(() => {});
    await context.close();
  }
}

/** 画面で PDF を開き、落ち着いた1ページの見えている部分を返す（保存したものを開き直して比べる） */
export async function shownAfterOpen(browser: Browser, app: App, data: Uint8Array, file: string): Promise<{ shown: Pixels; view: Rect }> {
  writeFileSync(file, data);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const screen = await Screen.start(page);
    await page.goto(`${app.origin}/`);
    const chosenAt = Date.now();
    await page.locator("input[type=file]").setInputFiles(file);
    const img = page.getByRole("img", { name: "1 ページ", exact: true });
    await img.waitFor({ timeout: 20_000 });
    const { view } = await visibleView(img);
    await screen.settle(view, 500, 20_000);
    // 忙しい機械でも描き終えたコマを取る（Screen.steady）
    screen.steady = 2 * Math.max(0, screen.changedAt - chosenAt);
    const f = await screen.settleSteady(view, 500, 20_000);
    await screen.stop();
    if (!f) throw new Error("開き直した画面のコマがない");
    return { shown: await pixels(f), view };
  } finally {
    await context.close();
  }
}
