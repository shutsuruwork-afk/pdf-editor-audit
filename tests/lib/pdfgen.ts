// 監査用のPDFを自分で作る（実装者のコードは使わない）。
// フィルタの符号化は ISO 32000-2 §7.4 の定義どおりに書く。Flate は Node の zlib（独立した実装）を使う。
import { deflateSync } from "node:zlib";
import { b } from "./util";

// --- §7.4.2 ASCIIHexDecode ----------------------------------------------------
export function asciiHexEncode(data: Uint8Array): Uint8Array {
  let s = "";
  data.forEach((x, i) => {
    s += x.toString(16).padStart(2, "0");
    if (i % 32 === 31) s += "\n";
  });
  return b(s + ">");
}

// --- §7.4.3 ASCII85Decode -----------------------------------------------------
export function ascii85Encode(data: Uint8Array): Uint8Array {
  let s = "";
  for (let i = 0; i < data.length; i += 4) {
    const chunk = data.subarray(i, i + 4);
    const n = chunk.length;
    let v = 0;
    for (let j = 0; j < 4; j++) v = v * 256 + (chunk[j] ?? 0);
    if (n === 4 && v === 0) {
      s += "z";
      continue;
    }
    const digits: string[] = [];
    for (let j = 0; j < 5; j++) {
      digits.unshift(String.fromCharCode(33 + (v % 85)));
      v = Math.floor(v / 85);
    }
    s += digits.slice(0, n + 1).join("");
    if (i % 64 === 60) s += "\n";
  }
  return b(s + "~>");
}

// --- §7.4.5 RunLengthDecode ---------------------------------------------------
export function runLengthEncode(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < data.length) {
    let run = 1;
    while (i + run < data.length && data[i + run] === data[i] && run < 128) run++;
    if (run >= 2) {
      out.push(257 - run, data[i]!);
      i += run;
      continue;
    }
    const start = i;
    while (i < data.length && i - start < 128 && !(i + 1 < data.length && data[i + 1] === data[i])) i++;
    if (i === start) i++;
    out.push(i - start - 1, ...data.subarray(start, i));
  }
  out.push(128);
  return Uint8Array.from(out);
}

// --- §7.4.4 LZWDecode（EarlyChange 1 が既定） ----------------------------------
export function lzwEncode(data: Uint8Array, earlyChange = 1): Uint8Array {
  const bits: number[] = [];
  let width = 9;
  const emit = (code: number) => {
    for (let k = width - 1; k >= 0; k--) bits.push((code >> k) & 1);
  };
  let dict = new Map<string, number>();
  let next = 258;
  const reset = () => {
    dict = new Map();
    for (let c = 0; c < 256; c++) dict.set(String.fromCharCode(c), c);
    next = 258;
    width = 9;
  };
  reset();
  emit(256);
  let w = "";
  for (const byte of data) {
    const c = String.fromCharCode(byte);
    if (dict.has(w + c)) {
      w += c;
      continue;
    }
    emit(dict.get(w)!);
    dict.set(w + c, next++);
    // 次の符号の幅：表の大きさが 2^width - earlyChange に達したら広げる
    if (next + earlyChange > 1 << width) {
      if (width < 12) width++;
      else {
        emit(256);
        reset();
      }
    }
    w = c;
  }
  if (w) emit(dict.get(w)!);
  // 最後の符号のあと、表が増えた扱いで幅が変わる場合も EOD は今の幅で書く
  if (next + earlyChange > 1 << width && width < 12) width++;
  emit(257);
  while (bits.length % 8) bits.push(0);
  const out = new Uint8Array(bits.length / 8);
  for (let i = 0; i < out.length; i++) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | bits[i * 8 + k]!;
    out[i] = v;
  }
  return out;
}

// --- §7.4.4.4 PNG 予測子（行ごとに種類のバイトを先頭に付ける） ------------------
export function pngPredict(data: Uint8Array, columns: number, colors = 1, bpc = 8): Uint8Array {
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((columns * colors * bpc) / 8);
  const rows = Math.ceil(data.length / rowLen);
  const out: number[] = [];
  let prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const row = new Uint8Array(rowLen);
    row.set(data.subarray(r * rowLen, (r + 1) * rowLen));
    const type = r % 5; // None, Sub, Up, Average, Paeth を順に使う
    out.push(type);
    for (let i = 0; i < rowLen; i++) {
      const a = i >= bpp ? row[i - bpp]! : 0;
      const up = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      let pred = 0;
      if (type === 1) pred = a;
      else if (type === 2) pred = up;
      else if (type === 3) pred = (a + up) >> 1;
      else if (type === 4) {
        const p = a + up - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      }
      out.push((row[i]! - pred) & 0xff);
    }
    prev = row;
  }
  return Uint8Array.from(out);
}

export const flate = (data: Uint8Array): Uint8Array => new Uint8Array(deflateSync(data));

/** 監査用の見本のデータ（決まった種で作る） */
export function sampleBytes(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    // 繰り返しと乱れを混ぜる（RunLength・LZW・予測子が効く形）
    out[i] = i % 97 < 40 ? (i >> 3) & 0xff : (s >>> 16) & 0xff;
  }
  return out;
}

export interface StreamSpec {
  /** 展開後のデータ */
  data: Uint8Array;
  /** 辞書に足す項目（/Filter, /DecodeParms など。/Length は自動） */
  dict: string;
  /** ファイルに置くバイト列（符号化済み） */
  raw: Uint8Array;
}

/** フィルタを組み合わせたストリームの見本。期待値は data。 */
export function filterSamples(): StreamSpec[] {
  const d1 = sampleBytes(3000, 1);
  const d2 = sampleBytes(777, 2);
  const img = sampleBytes(24 * 3 * 20, 3); // 24x20 の RGB
  const s: StreamSpec[] = [];
  s.push({ data: d1, dict: "", raw: d1 });
  s.push({ data: d1, dict: "/Filter /FlateDecode", raw: flate(d1) });
  s.push({ data: d1, dict: "/Filter [/FlateDecode]", raw: flate(d1) });
  s.push({ data: d2, dict: "/Filter /ASCIIHexDecode", raw: asciiHexEncode(d2) });
  s.push({ data: d2, dict: "/Filter /AHx", raw: asciiHexEncode(d2) });
  s.push({ data: d2, dict: "/Filter /ASCII85Decode", raw: ascii85Encode(d2) });
  s.push({ data: d2, dict: "/Filter /RunLengthDecode", raw: runLengthEncode(d2) });
  s.push({ data: d1, dict: "/Filter /LZWDecode", raw: lzwEncode(d1) });
  s.push({ data: d1, dict: "/Filter /LZWDecode /DecodeParms << /EarlyChange 0 >>", raw: lzwEncode(d1, 0) });
  s.push({ data: d1, dict: "/Filter [/ASCII85Decode /FlateDecode]", raw: ascii85Encode(flate(d1)) });
  s.push({ data: d2, dict: "/Filter [/ASCIIHexDecode /LZWDecode]", raw: asciiHexEncode(lzwEncode(d2)) });
  s.push({
    data: img,
    dict: "/Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 3 /Columns 24 /BitsPerComponent 8 >>",
    raw: flate(pngPredict(img, 24, 3, 8)),
  });
  s.push({
    data: d1,
    dict: "/Filter /FlateDecode /DecodeParms << /Predictor 15 /Columns 50 >>",
    raw: flate(pngPredict(d1, 50)),
  });
  s.push({ data: new Uint8Array(0), dict: "/Filter /FlateDecode", raw: flate(new Uint8Array(0)) });
  return s;
}

/** 見本に埋めた目印。前の版・使われていないオブジェクトが残っていないかを、この文字列で探す。 */
export const MARKERS = {
  /** 文書情報の /AuditSecret（編集で消す値） */
  oldSecret: "AUDIT-OLD-SECRET-7f3a",
  /** どこからも参照されないオブジェクトの値 */
  orphan: "AUDIT-ORPHAN-SECRET-91c2",
} as const;

/**
 * 見本のPDF（PDF 1.7、xref 表）。
 * ページ木は中間の節を持ち、/MediaBox と /Rotate を継承させる（§7.7.3.4）。
 * 文書情報には UTF-16BE・エスケープ・16進の文字列を置く。/AuditStreams にフィルタの見本を並べる。
 * 最後に、どこからも参照されないオブジェクトを1つ置く（MARKERS.orphan）。
 */
export function buildSample(): Uint8Array {
  const objs: (string | Uint8Array)[][] = [];
  const add = (...parts: (string | Uint8Array)[]) => {
    objs.push(parts);
    return objs.length; // 番号
  };
  const stream = (dict: string, raw: Uint8Array) => [`<< ${dict} /Length ${raw.length} >>\nstream\n`, raw, "\nendstream"];

  const streams = filterSamples();
  // 番号を先に決める
  const CATALOG = 1, PAGES = 2, MID = 3, P1 = 4, P2 = 5, P3 = 6, FONT = 7, INFO = 8, C1 = 9, C2 = 10, C3 = 11;
  const FIRST_SAMPLE = 12;
  const sampleRefs = streams.map((_, i) => `${FIRST_SAMPLE + i} 0 R`).join(" ");

  add(`<< /Type /Catalog /Pages ${PAGES} 0 R /AuditStreams [${sampleRefs}] /Lang (ja-JP) >>`);
  add(`<< /Type /Pages /Kids [${MID} 0 R ${P3} 0 R] /Count 3 /MediaBox [0 0 612 792] >>`);
  add(`<< /Type /Pages /Parent ${PAGES} 0 R /Kids [${P1} 0 R ${P2} 0 R] /Count 2 /Rotate 90 >>`);
  const res = `/Resources << /Font << /F1 ${FONT} 0 R >> >>`;
  add(`<< /Type /Page /Parent ${MID} 0 R /Contents ${C1} 0 R ${res} >>`);
  add(`<< /Type /Page /Parent ${MID} 0 R /Contents ${C2} 0 R ${res} /MediaBox [0 0 595.276 841.89] >>`);
  add(`<< /Type /Page /Parent ${PAGES} 0 R /Contents [${C3} 0 R] ${res} /UserUnit 1.5 >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  add(
    "<< /Title <FEFF30DA30FC30B8306E898B672C> /Author (Audit \\(test\\) \\\\ \\101\\102) " +
      "/Subject (line1\\nline2) /Keywords <414243> /Producer (pdf-editor-audit) " +
      "/CreationDate (D:20261204000000Z) /Custom [1 -2.5 /N#20ame true null << /K (v) >>] " +
      `/AuditSecret (${MARKERS.oldSecret}) >>`,
  );
  const content = (t: string) => b(`BT /F1 24 Tf 72 700 Td (${t}) Tj ET\n0 0 1 rg 72 72 100 100 re f\n`);
  add(...stream("", content("Page one")));
  add(...stream("/Filter /FlateDecode", flate(content("Page two"))));
  add(...stream("/Filter [/ASCIIHexDecode /FlateDecode]", asciiHexEncode(flate(content("Page three")))));
  for (const s of streams) add(...stream(s.dict, s.raw));
  // どこからも参照されないオブジェクト（書き直しで消えるべきもの）
  add(`<< /AuditOrphan (${MARKERS.orphan}) >>`);

  // 書き出し
  const chunks: Uint8Array[] = [b("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")];
  let len = chunks[0]!.length;
  const push = (x: string | Uint8Array) => {
    const u = typeof x === "string" ? b(x) : x;
    chunks.push(u);
    len += u.length;
  };
  const offsets: number[] = [];
  objs.forEach((parts, i) => {
    offsets.push(len);
    push(`${i + 1} 0 obj\n`);
    parts.forEach(push);
    push("\nendobj\n");
  });
  const xref = len;
  const size = objs.length + 1;
  push(`xref\n0 ${size}\n0000000000 65535 f \n`);
  for (const o of offsets) push(`${String(o).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${size} /Root ${CATALOG} 0 R /Info ${INFO} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
