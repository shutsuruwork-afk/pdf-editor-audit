// 値（Plain）を乱数で作り、仕様（§7.3）どおりの表記に書く。期待値は作った値そのもの。
// コンテンツストリームの被演算子など、参照を含まない直接オブジェクトに使う。
import { hex, type Plain } from "./util";

type Rand = () => number;
const int = (r: Rand, n: number) => Math.floor(r() * n);
const pick = <T>(r: Rand, xs: readonly T[]): T => xs[int(r, xs.length)]!;

export function randomValue(r: Rand, depth = 0): Plain {
  const k = r();
  if (depth >= 3 || k < 0.75) {
    const j = r();
    if (j < 0.35) {
      // 整数か、小数4桁までの実数（指数表記にならない範囲）
      if (r() < 0.6) return int(r, 20000) - 10000;
      return (int(r, 2_000_000) - 1_000_000) / 10 ** (1 + int(r, 4));
    }
    if (j < 0.55) return { name: hex(Uint8Array.from({ length: int(r, 8) }, () => 1 + int(r, 255))) };
    if (j < 0.85) return { str: hex(Uint8Array.from({ length: int(r, 12) }, () => int(r, 256))) };
    return pick(r, [true, false, null]);
  }
  if (k < 0.9) return Array.from({ length: int(r, 5) }, () => randomValue(r, depth + 1));
  const out: Record<string, Plain> = {};
  const n = int(r, 4);
  for (let i = 0; i < n; i++) {
    // キーは重複させない
    const key = hex(Uint8Array.from([0x4b, 0x30 + i, ...Array.from({ length: int(r, 4) }, () => 1 + int(r, 255))]));
    const v = randomValue(r, depth + 1);
    if (v !== null) out[key] = v; // 値が null の項目は「ない」と同じ（§7.3.7）
  }
  return { dict: out };
}

const bytesOf = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => Number.parseInt(x, 16));
const REGULAR = (c: number) => c > 0x20 && c < 0x7f && !"()<>[]{}/%#".includes(String.fromCharCode(c));

/** 値を表記にする（同じ値でも、乱数で書き方を変える）。 */
export function writeValue(v: Plain, r: Rand): string {
  if (v === null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (Number.isInteger(v)) return r() < 0.2 && v >= 0 ? `+${v}` : String(v);
    const s = v.toFixed(4).replace(/0+$/, "");
    return s.replace(/^(-?)0\./, r() < 0.5 ? "$1." : "$10.");
  }
  if (Array.isArray(v)) return `[${v.map((x) => writeValue(x, r)).join(pick(r, [" ", "\n", "\t", "  "]))}]`;
  if ("name" in v) {
    let s = "/";
    for (const c of bytesOf(v.name)) s += REGULAR(c) && r() < 0.8 ? String.fromCharCode(c) : `#${c.toString(16).padStart(2, "0")}`;
    return s;
  }
  if ("str" in v) {
    const bytes = bytesOf(v.str);
    if (r() < 0.4) return `<${v.str}>`;
    let s = "(";
    for (const c of bytes) {
      if (c === 0x28 || c === 0x29 || c === 0x5c) s += `\\${String.fromCharCode(c)}`;
      else if (c < 0x20 || c > 0x7e) s += `\\${c.toString(8).padStart(3, "0")}`;
      else s += String.fromCharCode(c);
    }
    return `${s})`;
  }
  if ("dict" in v) {
    const parts = Object.entries(v.dict).map(([k, x]) => `${writeValue({ name: k }, r)} ${writeValue(x, r)}`);
    return `<<${parts.join(" ")}>>`;
  }
  throw new Error("参照は書かない");
}
