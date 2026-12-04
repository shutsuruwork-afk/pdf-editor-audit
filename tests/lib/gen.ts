// 仕様（ISO 32000-2 §7.2・§7.3）の文法どおりの、正しいオブジェクトの表記を乱数で作る。
// 同じオブジェクトをいろいろな表記（空白・コメント・エスケープ・#xx・奇数桁の16進など）で書く。

type Rand = () => number;
const pick = <T>(r: Rand, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const int = (r: Rand, n: number) => Math.floor(r() * n);

const WS = [" ", "\n", "\r", "\r\n", "\t", "\x0c", "\x00", "  "];
const REGULAR = "ABCXYZabcxyz0123456789.-_;*?@$!&'\"+,:=^`|~";

function gap(r: Rand, required: boolean): string {
  let s = required ? pick(r, WS) : "";
  if (r() < 0.15) s += `%${"c".repeat(int(r, 5))}${pick(r, ["\n", "\r", "\r\n"])}`;
  if (r() < 0.3) s += pick(r, WS);
  return s;
}

function number(r: Rand): string {
  const k = r();
  if (k < 0.4) return String(int(r, 100000) * (r() < 0.3 ? -1 : 1));
  if (k < 0.5) return `+${int(r, 1000)}`;
  const whole = int(r, 1000);
  const frac = String(int(r, 100000)).padStart(int(r, 4) + 1, "0");
  const sign = pick(r, ["", "-", "+"]);
  if (k < 0.65) return `${sign}${whole}.${frac}`;
  if (k < 0.8) return `${sign}.${frac}`;
  return `${sign}${whole}.`;
}

function name(r: Rand): string {
  let s = "/";
  const n = int(r, 10);
  for (let i = 0; i < n; i++) {
    if (r() < 0.2) {
      // #xx：0x21〜0x7E の外や区切り文字・# も表せる
      const byte = pick(r, [int(r, 256) || 0x41, 0x23, 0x20, 0x28, 0x2f, 0xe3, 0x80]);
      const h = byte.toString(16).padStart(2, "0");
      s += `#${r() < 0.5 ? h : h.toUpperCase()}`;
    } else s += pick(r, [...REGULAR]);
  }
  return s;
}

function literal(r: Rand): string {
  let s = "(";
  let open = 0;
  const n = int(r, 16);
  for (let i = 0; i < n; i++) {
    const k = r();
    if (k < 0.08) { s += "("; open++; }
    else if (k < 0.14 && open > 0) { s += ")"; open--; }
    else if (k < 0.3) s += pick(r, ["\\n", "\\r", "\\t", "\\b", "\\f", "\\(", "\\)", "\\\\", "\\\n", "\\\r", "\\\r\n"]);
    else if (k < 0.4) s += `\\${int(r, 0o400).toString(8).padStart(3, "0")}`;
    else if (k < 0.45) s += pick(r, ["\n", "\r", "\r\n"]);
    else if (k < 0.55) {
      const c = int(r, 256);
      s += c === 0x28 || c === 0x29 || c === 0x5c || c === 0x0d ? "x" : String.fromCharCode(c);
    } else s += pick(r, [..."Hello world 0123 %/<>[]{}"]);
  }
  return s + ")".repeat(open) + ")";
}

function hexString(r: Rand): string {
  let s = "<";
  const n = int(r, 12);
  for (let i = 0; i < n; i++) {
    s += pick(r, [..."0123456789abcdefABCDEF"]);
    if (r() < 0.15) s += pick(r, [" ", "\n", "\r", "\t"]);
  }
  return s + ">";
}

export function object(r: Rand, depth = 0): string {
  const k = r();
  const leaf = depth >= 4 || k < 0.6;
  if (leaf) {
    const j = r();
    if (j < 0.25) return number(r);
    if (j < 0.45) return name(r);
    if (j < 0.6) return literal(r);
    if (j < 0.72) return hexString(r);
    if (j < 0.8) return `${1 + int(r, 999)}${gap(r, true)}${int(r, 3)}${gap(r, true)}R`;
    return pick(r, ["true", "false", "null"]);
  }
  if (k < 0.8) {
    const items = Array.from({ length: int(r, 6) }, () => object(r, depth + 1));
    return `[${gap(r, false)}${items.join(gap(r, true))}${gap(r, false)}]`;
  }
  // キーは重複させない（重複時の扱いは仕様が定めないため）
  const entries = Array.from({ length: int(r, 6) }, (_, i) => `${name(r)}K${i}${gap(r, true)}${object(r, depth + 1)}`);
  return `<<${gap(r, false)}${entries.join(gap(r, true))}${gap(r, false)}>>`;
}
