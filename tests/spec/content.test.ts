// 根拠1：コンテンツストリームの構文（§7.8.2：被演算子の列と演算子。被演算子は直接オブジェクト）、
// コメントと空白（§7.2.3・§7.2.4）、演算子の一覧（附属書A）、インライン画像（§8.9.7）。
// 期待値は、乱数で作った命令の列そのもの（表記は乱数で変える）。
import { describe, expect, it } from "vitest";
import { parseContent, PdfDict } from "@pdf-editor/core";
import { b, hex, plain, rng, type Plain } from "../lib/util";
import { randomValue, writeValue } from "../lib/values";

// 附属書A 表A.1 の演算子（BI・ID・EI はインライン画像として別に作る）
const OPERATORS = [
  "b", "B", "b*", "B*", "BDC", "BMC", "BT", "BX", "c", "cm", "CS", "cs", "d", "d0", "d1", "Do", "DP", "EMC", "ET", "EX",
  "f", "F", "f*", "G", "g", "gs", "h", "i", "j", "J", "K", "k", "l", "m", "M", "MP", "n", "q", "Q", "re", "RG", "rg",
  "ri", "s", "S", "SC", "sc", "SCN", "scn", "sh", "T*", "Tc", "Td", "TD", "Tf", "Tj", "TJ", "TL", "Tm", "Tr", "Ts", "Tw",
  "Tz", "v", "w", "W", "W*", "y", "'", '"',
];
// BX … EX の中では、知らない演算子も構文としては命令になる（§7.8.2）
const UNKNOWN = ["Xa", "q1", "ABC"];

interface Op {
  operator: string;
  operands: Plain[];
  data?: string;
}

const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

function gap(r: () => number): string {
  let s = pick(r, [" ", "\n", "\r\n", "\t", "\r", "  ", "\x0c", "\x00"]);
  if (r() < 0.1) s += `%${"c".repeat(Math.floor(r() * 4))} comment\n`;
  return s;
}

function program(seed: number, n: number): { text: string; ops: Op[] } {
  const r = rng(seed);
  const ops: Op[] = [];
  let text = r() < 0.3 ? gap(r) : "";
  for (let i = 0; i < n; i++) {
    if (r() < 0.05) {
      // インライン画像。データは ASCIIHex（16進の文字と > だけなので、EI と紛れない）
      const w = 1 + Math.floor(r() * 4);
      const bytes = Uint8Array.from({ length: w * 2 }, () => Math.floor(r() * 256));
      const data = `${hex(bytes)}>`;
      text += `BI /W ${w} /H 2 /BPC 8 /CS /G /F /AHx ID ${data}\nEI` + gap(r);
      const dict: Record<string, Plain> = {};
      for (const [k, v] of [["W", w], ["H", 2], ["BPC", 8], ["CS", { name: hex(b("G")) }], ["F", { name: hex(b("AHx")) }]] as const)
        dict[hex(b(k))] = v as Plain;
      ops.push({ operator: "BI", operands: [{ dict }], data });
      continue;
    }
    const operator = r() < 0.03 ? pick(r, UNKNOWN) : pick(r, OPERATORS);
    const operands = Array.from({ length: Math.floor(r() * 5) }, () => randomValue(r));
    for (const v of operands) text += writeValue(v, r) + gap(r);
    text += operator + gap(r);
    ops.push({ operator, operands });
  }
  return { text, ops };
}

describe("コンテンツストリームを命令の列に読む", () => {
  it("乱数で作った 200 本（各 60 命令）が、作ったとおりの演算子・被演算子・インライン画像になる（種 20261206）", () => {
    for (let k = 0; k < 200; k++) {
      const { text, ops } = program(20261206 + k, 60);
      const data = b(text);
      const got = parseContent(data);
      const ours = got.map((op) => ({
        operator: op.operator,
        operands: op.operands.map((o) => plain(o)),
        ...(op.operator === "BI" ? { data: Buffer.from(op.data ?? new Uint8Array(0)).toString("latin1").replace(/[\0\t\n\f\r ]+$/, "") } : {}),
      }));
      expect(ours, `本 ${k}:\n${JSON.stringify(text).slice(0, 400)}`).toEqual(ops);
      // 各命令のバイト範囲は重ならず、順に並ぶ。範囲だけを読み直すと同じ1命令になる
      let last = 0;
      got.forEach((op, i) => {
        expect(op.start, `本 ${k} 命令 ${i} の始まり`).toBeGreaterThanOrEqual(last);
        expect(op.end).toBeGreaterThan(op.start);
        last = op.end;
        const again = parseContent(data.subarray(op.start, op.end));
        expect(again.map((x) => [x.operator, x.operands.map((o) => plain(o))]), `本 ${k} 命令 ${i} の範囲`).toEqual([
          [op.operator, op.operands.map((o) => plain(o))],
        ]);
      });
    }
  });

  it("§8.9.7 の形のインライン画像（ASCII85 のデータに > / ] % を含む）", () => {
    const src = "q 17 0 0 17 298 388 cm\nBI /W 17 /H 17 /CS /RGB /BPC 8 /F [/A85 /LZW]\nID\nJ1/gKA>.]AN&J?]-<HW]aRVcg*bb.\\eKAdVV%/PcZ\n~>\nEI\nQ";
    const got = parseContent(b(src));
    expect(got.map((o) => o.operator)).toEqual(["q", "cm", "BI", "Q"]);
    expect(plain(got[1]!.operands as never)).toEqual([17, 0, 0, 17, 298, 388]);
    const dict = got[2]!.operands[0];
    expect(dict).toBeInstanceOf(PdfDict);
    expect(Buffer.from(got[2]!.data!).toString("latin1").trim()).toBe("J1/gKA>.]AN&J?]-<HW]aRVcg*bb.\\eKAdVV%/PcZ\n~>");
  });
});
