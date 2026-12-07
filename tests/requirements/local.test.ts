// 条件3（requirements.md 3-1）：ファイルは手元から外に出ない。
// 根拠2（要件）。画面（apps/web）を実装者の手順（vite build）で組み立て、利用者と同じく外から操作する
// （画面のコードは読まない。見えるボタン・入力欄の名前で操作する）。
//
// 通信は、ブラウザ（Chromium）のすべての通信を、監査役の記録用のプロキシに通して見る：Chromium の
// --proxy-server と --proxy-bypass-list=<-loopback> で、ページ・Worker・Service Worker・WebSocket の通信は、どれも
// このプロキシを通る（WebRTC の UDP は止める）。画面は、プロキシだけが知る名前の出所（http://pdf-editor.audit）から
// 配る。ほかの出所への要求は、記録して断る。
// 合格の条件：PDF を開き、字を打って直し、保存するまでの要求が、どれも画面の出所への GET（本文なし）で、組み立てた
// 画面にあるファイルを取りに行くものだけ。保存は、手元への書き込み（File System Access API。ここでは、ファイルの
// 保存の画面の代わりに監査役の受け皿を置く）と、それがないブラウザのためのダウンロードの、両方で確かめる。
import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { auditDocument } from "../lib/docs";
import { PENDING } from "./known";
import { streamObject, writePdf } from "../lib/pdfwrite";

const target = process.env.PDF_EDITOR!;
const ORIGIN = "http://pdf-editor.audit";
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

interface Seen {
  readonly method: string;
  readonly url: string;
  /** 本文の長さ（バイト） */
  readonly body: number;
  /** 画面の出所の、組み立てた画面にあるファイルへの要求か */
  readonly served: boolean;
}

let work: string;
let dist: string;
let files: Set<string>;
let proxy: Server;
let browser: Browser;
const seen: Seen[] = [];

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

beforeAll(async () => {
  if (PENDING) return;
  work = mkdtempSync(join(tmpdir(), "audit-web-"));
  dist = join(work, "dist");
  // 実装者の手順で画面を組み立てる（出力先だけ監査役の一時フォルダ）
  execFileSync("pnpm", ["--dir", join(target, "apps/web"), "exec", "vite", "build", "--outDir", dist, "--emptyOutDir", "--logLevel", "error"], { stdio: "pipe" });
  files = new Set(walk(dist).map((p) => `/${relative(dist, p).split("\\").join("/")}`));

  proxy = createServer((req: IncomingMessage, res) => {
    let body = 0;
    req.on("data", (c: Buffer) => (body += c.length));
    req.on("end", () => {
      const url = req.url ?? "";
      const u = url.startsWith("http") ? new URL(url) : null;
      const path = u ? decodeURIComponent(u.pathname) : "";
      const file = path === "/" ? "/index.html" : path;
      const served = !!u && u.origin === ORIGIN && files.has(file);
      seen.push({ method: req.method ?? "?", url, body, served });
      if (!served || (req.method !== "GET" && req.method !== "HEAD")) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : readFileSync(join(dist, file)));
    });
  });
  // https・WebSocket（wss）は CONNECT で来る：記録して断る
  proxy.on("connect", (req: IncomingMessage, socket: Socket) => {
    seen.push({ method: "CONNECT", url: req.url ?? "", body: 0, served: false });
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  proxy.on("upgrade", (req: IncomingMessage, socket: Socket) => {
    seen.push({ method: `UPGRADE ${req.headers.upgrade ?? ""}`, url: req.url ?? "", body: 0, served: false });
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  const port = (proxy.address() as { port: number }).port;
  browser = await chromium.launch({
    args: [
      `--proxy-server=http://127.0.0.1:${port}`,
      "--proxy-bypass-list=<-loopback>",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--dns-prefetch-disable",
    ],
  });
}, 300_000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((r) => (proxy ? proxy.close(() => r()) : r()));
  if (work) rmSync(work, { recursive: true, force: true });
});

interface Visit {
  /** 開く PDF */
  readonly data: Uint8Array;
  /** 1ページの、押す点（ユーザー空間）とページの幅・高さ */
  readonly click: readonly [number, number];
  readonly size: readonly [number, number];
  /** 打つ字 */
  readonly type: string;
}

/** 画面で PDF を開き、行を押して字を打ち、保存する。保存したバイト列を返す（保存できなければ null） */
async function openEditSave(v: Visit, picker: boolean): Promise<{ saved: Uint8Array | null; sockets: string[] }> {
  const pdf = join(work, `in-${seen.length}.pdf`);
  writeFileSync(pdf, v.data);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const sockets: string[] = [];
  try {
    if (picker) {
      // ファイルの保存の画面の代わり：書き込まれたバイト列を受け取る（手元のファイルへの書き込みにあたる）
      await context.addInitScript(() => {
        const w = window as unknown as { __audit: Uint8Array[][]; showSaveFilePicker: unknown };
        w.__audit = [];
        w.showSaveFilePicker = async (opts?: { suggestedName?: string }) => ({
          kind: "file",
          name: opts?.suggestedName ?? "out.pdf",
          getFile: async () => new File([], opts?.suggestedName ?? "out.pdf"),
          queryPermission: async () => "granted",
          requestPermission: async () => "granted",
          createWritable: async () => {
            const parts: Uint8Array[] = [];
            return {
              write: async (d: unknown) => {
                const data = d instanceof Blob ? new Uint8Array(await d.arrayBuffer()) : d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null;
                if (!data) throw new Error("監査役の受け皿が知らない書き方");
                parts.push(data.slice());
              },
              close: async () => {
                w.__audit.push(parts);
              },
              abort: async () => {},
            };
          },
        });
      });
    } else {
      await context.addInitScript(() => {
        delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker;
      });
    }
    const page = await context.newPage();
    page.on("websocket", (ws) => sockets.push(ws.url()));
    await page.goto(`${ORIGIN}/`);
    await page.locator("input[type=file]").setInputFiles(pdf);
    const img = page.getByRole("img", { name: "1 ページ" });
    await img.waitFor();
    await page.waitForLoadState("networkidle");
    const box = (await img.boundingBox())!;
    const scale = box.width / v.size[0];
    await page.mouse.click(box.x + v.click[0] * scale, box.y + (v.size[1] - v.click[1]) * scale);
    await page.getByRole("textbox").first().waitFor();
    await page.keyboard.type(v.type);
    await page.waitForLoadState("networkidle");
    // 書体にない字は、似た書体を読み込んで補う（画面の既定）。補えないときは保存しない
    const changed = await page.getByText("保存していない変更があります").waitFor({ timeout: 10_000 }).then(() => true, () => false);
    if (!changed) return { saved: null, sockets };
    let saved: Uint8Array;
    if (picker) {
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.getByRole("status").filter({ hasText: "保存しました" }).waitFor();
      const parts = await page.evaluate(() => (window as unknown as { __audit: Uint8Array[][] }).__audit.map((p) => p.map((x) => Array.from(x))));
      expect(parts.length, "保存で書き込まれたファイルの数").toBe(1);
      saved = Uint8Array.from(parts[0]!.flat());
    } else {
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: "保存", exact: true }).click();
      const d = await download;
      saved = new Uint8Array(readFileSync((await d.path())!));
    }
    await page.waitForLoadState("networkidle");
    return { saved, sockets };
  } finally {
    await context.close();
  }
}

/** 非埋め込みの標準の書体（Helvetica）と、定義済みの CMap（UniJIS-UTF16-H）の文書：描画・編集のために、画面が後から読むもの（書体の
 * データ・CMap・似た書体）を呼び出させる */
function lazyDocument(): Uint8Array {
  const ja = "日本語の文書";
  const utf16 = Array.from(ja, (c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const content = `BT /F1 24 Tf 72 700 Td (Page one) Tj ET\nBT /F2 20 Tf 72 640 Td <${utf16}> Tj ET\n`;
  return writePdf([
    ["<< /Type /Catalog /Pages 2 0 R >>"],
    ["<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    ["<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>"],
    streamObject("", content),
    ["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"],
    ["<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UTF16-H /DescendantFonts [7 0 R] >>"],
    ["<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 8 0 R /DW 1000 >>"],
    ["<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 4 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>"],
  ]);
}

describe.skipIf(PENDING)("3-1 画面で開いて直して保存するまで、外への通信がない", () => {
  const visits: [string, Visit, string | null][] = [
    // 監査役の文書：題「Quarterly Statement」（docs.ts：中央寄せ、18pt、ベースライン 540）の終わりの少し手前に「s」
    ["埋め込みの書体の文書", { data: auditDocument().data, click: [309, 545], size: [420, 595], type: "s" }, "Quarterly Statements"],
    // 非埋め込みの Helvetica と定義済みの CMap：「Page one」の終わりに「s」、和文の行に「書」（書体のプログラムがない）
    ["非埋め込みの書体・定義済みの CMap の文書", { data: lazyDocument(), click: [160, 707], size: [612, 792], type: "s" }, null],
  ];
  it.each(
    visits.flatMap(([name, v, text]) => [
      [name, "ファイルの保存の画面（File System Access API）", v, text, true],
      [name, "ダウンロード（File System Access API のないブラウザ）", v, text, false],
    ] as const),
  )("%s・%s", async (_name, _how, v, text, picker) => {
    const before = seen.length;
    const { saved, sockets } = await openEditSave(v, picker);
    const mine = seen.slice(before);
    if (text !== null) {
      // 操作が本当に行われた：保存したものは PDF で、直した行が読める（pdftotext）
      expect(saved, "保存したもの").not.toBeNull();
      expect(new TextDecoder("latin1").decode(saved!.subarray(0, 5))).toBe("%PDF-");
      const dir = mkdtempSync(join(tmpdir(), "audit-saved-"));
      try {
        writeFileSync(join(dir, "s.pdf"), saved!);
        expect(execFileSync("pdftotext", ["-f", "1", "-l", "1", join(dir, "s.pdf"), "-"], { encoding: "utf8" })).toContain(text);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    expect(mine.length, "画面を読み込む要求がプロキシを通った（記録の仕組みが働いている）").toBeGreaterThan(0);
    const bad = mine.filter((s) => !s.served || (s.method !== "GET" && s.method !== "HEAD") || s.body > 0);
    expect(bad, `画面の静的なファイルを取りに行く GET でない要求:\n${bad.map((s) => `${s.method} ${s.url}（本文 ${s.body} バイト）`).join("\n")}`).toEqual([]);
    expect(sockets, "WebSocket").toEqual([]);
  }, 180_000);
});
