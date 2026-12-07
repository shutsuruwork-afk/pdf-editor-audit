// 監査テストの共通部品。実装者のコードは使わない（@pdf-editor/core の公開型の判定だけ）。
import { PdfDict, PdfName, PdfRef, PdfString, type PdfObject } from "@pdf-editor/core";

/** 文字列を1文字=1バイトでバイト列にする（0〜255 以外は使わない）。 */
export function b(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 0xff) throw new Error(`1バイトに収まらない文字: ${s[i]}`);
    out[i] = c;
  }
  return out;
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** 決まった種の乱数（mulberry32）。監査テストの乱数はすべてこれを使う。 */
export function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * オブジェクトを比較しやすい素の値にする。
 * 名前・文字列はバイト列（16進）で表し、表記の違い（#xx や \ddd）を消す。
 */
export type Plain =
  | null
  | boolean
  | number
  | { name: string }
  | { str: string }
  | { ref: [number, number] }
  | { dict: Record<string, Plain> }
  | Plain[];

export function plain(o: PdfObject): Plain {
  if (o === null || typeof o === "boolean" || typeof o === "number") return o;
  if (Array.isArray(o)) return o.map(plain);
  if (o instanceof PdfName) return { name: latin1Hex(o.name) };
  if (o instanceof PdfString) return { str: hex(o.bytes) };
  if (o instanceof PdfRef) return { ref: [o.num, o.gen] };
  if (o instanceof PdfDict) {
    const out: Record<string, Plain> = {};
    for (const k of [...o.map.keys()].sort()) out[latin1Hex(k)] = plain(o.map.get(k)!);
    return { dict: out };
  }
  throw new Error(`未知のオブジェクト: ${String(o)}`);
}

/** 名前は「1文字=1バイト」で保持されている前提で、そのバイト列を16進にする。 */
export function latin1Hex(s: string): string {
  return hex(b(s));
}

export const N = (s: string): Plain => ({ name: hex(b(s)) });
export const S = (s: string): Plain => ({ str: hex(b(s)) });
export const SH = (h: string): Plain => ({ str: h.toLowerCase() });
export const R = (n: number, g: number): Plain => ({ ref: [n, g] });
export const D = (entries: Record<string, Plain>): Plain => {
  const out: Record<string, Plain> = {};
  for (const k of Object.keys(entries).sort((a, b2) => (latin1Hex(a) < latin1Hex(b2) ? -1 : 1)))
    out[latin1Hex(k)] = entries[k]!;
  return { dict: out };
};

/** 決まった種の乱数のバイト列（save・rewrite の randomBytes に渡す。結果が揺らがないように） */
export function fixedRandom(seed: number): (n: number) => Uint8Array {
  const r = rng(seed);
  return (n: number) => Uint8Array.from({ length: n }, () => Math.floor(r() * 256));
}
