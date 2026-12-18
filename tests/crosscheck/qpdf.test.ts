// 根拠3：独立した実装（qpdf）との突き合わせ。根拠1（§7.2・§7.3）の文法どおりの入力だけを使う。
import { describe, expect, it } from "vitest";
import { parseObject } from "@pdf-editor/core";
import { object } from "../lib/gen";
import { alignToQpdf, qpdfObjects, qpdfVersion, resolveDangling, textOfBytes } from "../lib/qpdf";
import { b, plain, rng } from "../lib/util";

const SEED = 20261204;
const COUNT = 3000;

describe("qpdf との突き合わせ", () => {
  it("qpdf が使える", () => {
    expect(qpdfVersion()).toMatch(/^qpdf version \d+\./);
  });

  // 比べ方の確かめ：qpdf がテキスト（"u:"）で出す文字列を、textOfBytes が qpdf と同じ文字列にする。
  // 壊れた UTF-16（対にならないサロゲート・奇数のバイト）は、R5・R6 の暗号の辞書の乱数の値でまれに当たる（qpdf.ts の utf16AsQpdf）。
  it("壊れた UTF-16・UTF-8 の文字列も、qpdf のテキストと同じに読み替える（比べ方の確かめ）", () => {
    const strings = [
      "FEFF0041", "FEFFD83DDE00", "FEFFD8000041", "FEFFDC41", "FEFF0041D800", "FEFF004100", "FEFFD800D800DC00",
      "FEFFDBFFDFFF", "FEFFDC00D800", "FFFE4100", "FFFE00D84100", "FFFE3DD800DE", "FFFE41", "EFBBBF41FF42C3", "EFBBBFE3818B",
    ];
    const theirs = qpdfObjects(strings.map((h) => `<${h}>`));
    strings.forEach((h, i) => {
      expect({ text: textOfBytes(h.toLowerCase()) }, h).toEqual(theirs[i]);
    });
  });

  it(`文法どおりのオブジェクト ${COUNT} 個を、qpdf と同じ値に読む（種 ${SEED}）`, () => {
    const r = rng(SEED);
    const sources = Array.from({ length: COUNT }, () => object(r));
    const size = COUNT + 3;
    const theirs = qpdfObjects(sources).map((o) => resolveDangling(o, size));
    const mismatches: string[] = [];
    sources.forEach((src, i) => {
      const ours = resolveDangling(plain(parseObject(b(src))), size);
      const aligned = alignToQpdf(ours, theirs[i]!);
      if (JSON.stringify(aligned) !== JSON.stringify(theirs[i])) {
        mismatches.push(`#${i} ${JSON.stringify(src)}\n  ours:  ${JSON.stringify(aligned)}\n  qpdf:  ${JSON.stringify(theirs[i])}`);
      }
    });
    expect(mismatches.length + " 件の食い違い\n" + mismatches.slice(0, 8).join("\n")).toBe("0 件の食い違い\n");
  });
});
