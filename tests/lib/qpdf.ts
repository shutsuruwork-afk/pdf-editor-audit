// 根拠3：独立した実装 qpdf との突き合わせ。
// オブジェクトを並べた最小のPDFを作り、qpdf の JSON（v2）出力を Plain に直す。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { b, hex, type Plain } from "./util";

/** qpdf が使えなければ失敗させる（黙って飛ばすと監査が弱まるため）。 */
export function qpdfVersion(): string {
  return execFileSync("qpdf", ["--version"], { encoding: "utf8" }).split("\n")[0]!;
}

/**
 * objects[i] を「[ objects[i] ]」として間接オブジェクト i+3 に持つ PDF（xref も正しく作る）。
 * 配列で包むのは、qpdf が間接オブジェクトの本体に参照（n g R）だけを置くことを受け付けないため。
 */
export function buildPdf(objects: string[]): Uint8Array {
  const parts: string[] = ["%PDF-2.0\n%\xe2\xe3\xcf\xd3\n"];
  const offsets: number[] = [];
  let len = parts[0]!.length;
  const add = (s: string) => {
    offsets.push(len);
    parts.push(s);
    len += s.length;
  };
  add("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  add("2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n");
  objects.forEach((o, i) => add(`${i + 3} 0 obj\n[\n${o}\n]\nendobj\n`));
  const size = offsets.length + 1;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const o of offsets) xref += `${String(o).padStart(10, "0")} 00000 n \n`;
  parts.push(`${xref}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`);
  return b(parts.join(""));
}

/** qpdf に読ませ、各オブジェクトの値を返す（番号 3 から順に）。 */
export function qpdfObjects(objects: string[]): Plain[] {
  const dir = mkdtempSync(join(tmpdir(), "audit-qpdf-"));
  try {
    const file = join(dir, "in.pdf");
    writeFileSync(file, buildPdf(objects));
    let out: string;
    try {
      out = execFileSync("qpdf", ["--json=2", "--json-key=qpdf", file], {
        encoding: "utf8",
        maxBuffer: 1 << 28,
      });
    } catch (e) {
      // 終了コード 3 は「警告あり」。出力は使える。
      const err = e as { status?: number; stdout?: string };
      if (err.status !== 3 || !err.stdout) throw e;
      out = err.stdout;
    }
    const json = JSON.parse(fixRealNumbers(out)) as { qpdf: [unknown, Record<string, { value: unknown }>] };
    const table = json.qpdf[1];
    return objects.map((_, i) => {
      const entry = table[`obj:${i + 3} 0 R`];
      if (!entry) throw new Error(`qpdf の出力にオブジェクト ${i + 3} がない`);
      const v = entry.value;
      if (!Array.isArray(v) || v.length !== 1) throw new Error(`qpdf がオブジェクト ${i + 3} を1要素の配列として読まなかった`);
      return fromQpdf(v[0]);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * qpdf は実数を元の表記のまま出す（"4." や "-.5" は JSON として不正）。
 * JSON 文字列の外にある数だけを、JSON の数の形に直す。
 */
function fixRealNumbers(text: string): string {
  return text.replace(/"(?:[^"\\]|\\.)*"|[+-]?(?:\d+\.?\d*|\.\d+)/g, (m) => {
    if (m.startsWith('"')) return m;
    let s = m.startsWith("+") ? m.slice(1) : m;
    s = s.replace(/^(-?)\./, "$10.");
    if (s.endsWith(".")) s += "0";
    return s;
  });
}

const utf8 = new TextEncoder();

/** qpdf JSON v2 の表現（"/Name", "n:/..", "u:..", "b:..", "n g R"）を Plain に直す。 */
function fromQpdf(v: unknown): Plain {
  if (v === null || typeof v === "boolean" || typeof v === "number") return v;
  if (Array.isArray(v)) return v.map(fromQpdf);
  if (typeof v === "string") {
    const ref = /^(\d+) (\d+) R$/.exec(v);
    if (ref) return { ref: [Number(ref[1]), Number(ref[2])] };
    if (v.startsWith("n:/")) return { name: nameHex(v.slice(3)) };
    if (v.startsWith("/")) return { name: hex(utf8.encode(v.slice(1))) };
    if (v.startsWith("b:")) return { str: v.slice(2).toLowerCase() };
    if (v.startsWith("u:")) return { text: v.slice(2) } as unknown as Plain; // 比べ方は compare 側で決める
    throw new Error(`qpdf の未知の表現: ${v}`);
  }
  const out: Record<string, Plain> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    const key = k.startsWith("n:/") ? nameHex(k.slice(3)) : hex(utf8.encode(k.slice(1)));
    out[key] = fromQpdf(val);
  }
  return { dict: out };
}

/** "n:/" の後ろは #xx を使った名前の表記。 */
function nameHex(s: string): string {
  const bytes: number[] = [];
  const raw = utf8.encode(s);
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === 0x23 && i + 2 < raw.length) {
      bytes.push(Number.parseInt(String.fromCharCode(raw[i + 1]!, raw[i + 2]!), 16));
      i += 2;
    } else bytes.push(raw[i]!);
  }
  return hex(Uint8Array.from(bytes));
}

/** PDFDocEncoding（ISO 32000-2 附属書D 表D.2）で ISO-8859-1 と異なる符号位置。 */
const PDFDOC_DIFF: Record<number, number> = {
  0x18: 0x02d8, 0x19: 0x02c7, 0x1a: 0x02c6, 0x1b: 0x02d9, 0x1c: 0x02dd, 0x1d: 0x02db, 0x1e: 0x02da, 0x1f: 0x02dc,
  0x80: 0x2022, 0x81: 0x2020, 0x82: 0x2021, 0x83: 0x2026, 0x84: 0x2014, 0x85: 0x2013, 0x86: 0x0192, 0x87: 0x2044,
  0x88: 0x2039, 0x89: 0x203a, 0x8a: 0x2212, 0x8b: 0x2030, 0x8c: 0x201e, 0x8d: 0x201c, 0x8e: 0x201d, 0x8f: 0x2018,
  0x90: 0x2019, 0x91: 0x201a, 0x92: 0x2122, 0x93: 0xfb01, 0x94: 0xfb02, 0x95: 0x0141, 0x96: 0x0152, 0x97: 0x0160,
  0x98: 0x0178, 0x99: 0x017d, 0x9a: 0x0131, 0x9b: 0x0142, 0x9c: 0x0153, 0x9d: 0x0161, 0x9e: 0x017e, 0xa0: 0x20ac,
  // 0x9F は未定義。qpdf はテキストとして出すとき U+FFFD にする。
  0x9f: 0xfffd,
};

/**
 * qpdf が UTF-16 の文字列をテキストにする決まり（QUtil::utf16_to_utf8。qpdf 11.9.0・12.3.2 の
 * libqpdf/QUtil.cc で同じ。JSON の "u:" はこれで作る：QPDF_String::writeJSON）。
 * 正しい並びなら UTF-16 そのもの。壊れた並びは qpdf が書いているとおり、対にならない上位サロゲートを落とし、
 * 前に上位のない下位サロゲートは下位10ビットを符号位置にし、奇数の最後のバイトを無視する。
 * 2026-12-18：R5・R6 の /O・/U・/OE・/UE は qpdf がその場の乱数で作るので、FE FF・FF FE で始まる壊れた並びに
 * まれに当たる。TextDecoder（U+FFFD に置き換える）で比べていたため、実装が正しく読んでも落ちた（gate 50308211687）。
 * 壊れた並びで qpdf の "u:" が落とすのは上位サロゲートの2バイトだけで、ほかのバイトはこれで比べられる。
 */
function utf16AsQpdf(bytes: Uint8Array, littleEndian: boolean): string {
  let out = "";
  let codepoint = 0;
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const bits = littleEndian ? bytes[i]! | (bytes[i + 1]! << 8) : (bytes[i]! << 8) | bytes[i + 1]!;
    if ((bits & 0xfc00) === 0xd800) {
      codepoint = 0x10000 + ((bits & 0x3ff) << 10);
      continue;
    }
    if ((bits & 0xfc00) === 0xdc00) codepoint += bits & 0x3ff;
    else codepoint = bits;
    out += String.fromCodePoint(codepoint);
    codepoint = 0;
  }
  return out;
}

/**
 * qpdf が文字列を "u:"（テキスト）で出したときの比べ方。
 * BOM 付きの UTF-16BE・UTF-8（§7.9.2.2）と、qpdf が独自に受け付ける UTF-16LE は Unicode に、
 * それ以外は PDFDocEncoding（附属書D）で読んだ文字列として比べる。
 */
export function textOfBytes(hexBytes: string): string {
  const bytes = Uint8Array.from(hexBytes.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return utf16AsQpdf(bytes.subarray(2), false);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return utf16AsQpdf(bytes.subarray(2), true);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  return Array.from(bytes, (c) => String.fromCharCode(PDFDOC_DIFF[c] ?? c)).join("");
}

/**
 * 実在しない間接オブジェクトへの参照は null への参照として扱う（§7.3.10）。
 * 辞書の値が null なら項目はないのと同じ（§7.3.7）。
 * qpdf は版によってこの解決をしてから出力するもの（12.x）と、しないもの（11.x）があるので、
 * 両方の側をこの規則で揃えてから比べる。size は突き合わせに使ったPDFの /Size（世代0のみ実在）。
 */
export function resolveDangling(o: Plain, size: number): Plain {
  if (Array.isArray(o)) return o.map((x) => resolveDangling(x, size));
  if (o && typeof o === "object") {
    if ("ref" in o) {
      const [n, g] = o.ref;
      return g === 0 && n >= 1 && n < size ? o : null;
    }
    if ("dict" in o) {
      const out: Record<string, Plain> = {};
      for (const [k, v] of Object.entries(o.dict)) {
        const r = resolveDangling(v, size);
        if (r !== null) out[k] = r;
      }
      return { dict: out };
    }
  }
  return o;
}

/** 実装の結果（Plain）を、qpdf の表現の粒度（テキスト文字列）に揃える。 */
export function alignToQpdf(ours: Plain, theirs: Plain): Plain {
  if (theirs && typeof theirs === "object" && "text" in (theirs as object) && ours && typeof ours === "object" && "str" in ours) {
    return { text: textOfBytes((ours as { str: string }).str) } as unknown as Plain;
  }
  if (Array.isArray(ours) && Array.isArray(theirs)) return ours.map((o, i) => alignToQpdf(o, theirs[i] ?? null));
  if (ours && typeof ours === "object" && "dict" in ours && theirs && typeof theirs === "object" && "dict" in theirs) {
    const out: Record<string, Plain> = {};
    for (const [k, v] of Object.entries(ours.dict)) out[k] = alignToQpdf(v, theirs.dict[k] ?? null);
    return { dict: out };
  }
  return ours;
}

// --- 文書全体の突き合わせ ---------------------------------------------------------

export type QpdfEntry = { value: Plain } | { stream: { dict: Plain; data: Uint8Array | null; decoded: boolean } };

export function runQpdf(args: string[]): void {
  try {
    execFileSync("qpdf", args, { stdio: "pipe" });
  } catch (e) {
    const err = e as { status?: number; stderr?: Buffer };
    if (err.status !== 3) throw new Error(`qpdf ${args.join(" ")} が失敗: ${err.stderr?.toString()}`);
  }
}

/** qpdf --check の結果。errors が空なら qpdf は誤りを見つけていない。 */
export function qpdfCheck(file: string, password?: string): { ok: boolean; output: string } {
  const args = ["--check", ...(password !== undefined ? [`--password=${password}`] : []), file];
  try {
    return { ok: true, output: execFileSync("qpdf", args, { encoding: "utf8", stdio: "pipe" }) };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { ok: false, output: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

/** qpdf が読んだ全オブジェクト（暗号は解き、ストリームは展開できるものは展開した形）。 */
export function qpdfDocument(
  file: string,
  password?: string,
): { objects: Map<string, QpdfEntry>; pages: string[]; trailer: Plain } {
  const args = ["--json=2", "--json-key=qpdf", "--json-key=pages", "--json-stream-data=inline", "--decode-level=all"];
  if (password !== undefined) args.push(`--password=${password}`);
  args.push(file);
  let out: string;
  try {
    out = execFileSync("qpdf", args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: "pipe" });
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    if (err.status !== 3 || !err.stdout) throw new Error(`qpdf が読めない: ${err.stderr}`);
    out = err.stdout;
  }
  const json = JSON.parse(fixRealNumbers(out)) as {
    qpdf: [unknown, Record<string, { value?: unknown; stream?: { dict: unknown; data?: string } }>];
    pages: { object: string }[];
  };
  const objects = new Map<string, QpdfEntry>();
  let trailer: Plain = null;
  for (const [k, v] of Object.entries(json.qpdf[1])) {
    if (k === "trailer") {
      trailer = fromQpdf(v.value);
      continue;
    }
    const m = /^obj:(\d+ \d+) R$/.exec(k);
    if (!m) continue;
    if (v.stream) {
      const dict = fromQpdf(v.stream.dict) as { dict: Record<string, Plain> };
      // qpdf は展開できたストリームの辞書から /Filter と /DecodeParms を外す
      const decoded = !(hex(b("Filter")) in dict.dict);
      objects.set(m[1]!, {
        stream: { dict, data: v.stream.data !== undefined ? new Uint8Array(Buffer.from(v.stream.data, "base64")) : null, decoded },
      });
    } else objects.set(m[1]!, { value: fromQpdf(v.value) });
  }
  return { objects, pages: json.pages.map((p) => p.object), trailer };
}

/** 値の中の参照（"n g"）をすべて集める。ストリームは辞書を見る。 */
export function refsIn(p: Plain, out: string[] = []): string[] {
  if (Array.isArray(p)) p.forEach((x) => refsIn(x, out));
  else if (p && typeof p === "object") {
    if ("ref" in p) out.push(`${p.ref[0]} ${p.ref[1]}`);
    else if ("dict" in p) Object.values(p.dict).forEach((x) => refsIn(x, out));
  }
  return out;
}

/** trailer から辿れる間接オブジェクトの集合（qpdf が読んだ値で辿る）。 */
export function reachable(objects: Map<string, QpdfEntry>, trailer: Plain): Set<string> {
  const seen = new Set<string>();
  const todo = refsIn(trailer);
  while (todo.length) {
    const id = todo.pop()!;
    if (seen.has(id)) continue;
    const e = objects.get(id);
    if (!e) continue; // 存在しない参照は null（§7.3.10）
    seen.add(id);
    refsIn("stream" in e ? e.stream.dict : e.value, todo);
  }
  return seen;
}

/**
 * qpdf でファイルを平文に開いたもの：暗号を解き、オブジェクトストリームを使わず、ストリームを展開し、
 * 参照されないオブジェクトも残す（--preserve-unreferenced）。ファイルに何が入っているかを探すのに使う。
 */
export function qpdfPlainDump(file: string, password?: string): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "audit-dump-"));
  try {
    const out = join(dir, "dump.pdf");
    const args = ["--qdf", "--object-streams=disable", "--stream-data=uncompress", "--preserve-unreferenced", "--decode-level=all"];
    if (password !== undefined) args.push(`--password=${password}`, "--decrypt");
    runQpdf([...args, file, out]);
    return new Uint8Array(readFileSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** qpdf --show-encryption の出力（暗号化の方式と権限）。 */
export function qpdfShowEncryption(file: string, password?: string): string {
  const args = ["--show-encryption", ...(password !== undefined ? [`--password=${password}`] : []), file];
  try {
    return execFileSync("qpdf", args, { encoding: "utf8", stdio: "pipe" });
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    if (err.status === 3 && err.stdout) return err.stdout;
    throw new Error(`qpdf --show-encryption が失敗: ${err.stderr}`);
  }
}
