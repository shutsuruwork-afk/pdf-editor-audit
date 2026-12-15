// gate を機械に分ける割り振り（tools/gate-shards.ts）が、どのファイルもちょうど1度ずつ回すこと。
// 根拠：2026-12-15 ユーザー「同じテストの内容、信頼性で、かかる時間を三分の一に」。分けても回す中身は同じでなければならない。
import { describe, expect, it } from "vitest";
import { balance, partitionError } from "../../tools/gate-shards";

describe("gate の割り振り", () => {
  const files = Array.from({ length: 57 }, (_, i) => `test/f${String(i).padStart(2, "0")}.test.ts`);
  const weights = Object.fromEntries(files.map((f, i) => [f, ((i * 7919) % 613) + 1]));

  it("どの台数でも、どのファイルもちょうど1つの機械に入る", () => {
    for (const n of [1, 2, 3, 6, 10, 57, 80]) {
      const parts = balance(files, weights, n);
      expect(partitionError(files, parts)).toBeNull();
      expect(parts.length).toBe(Math.min(n, files.length));
    }
  });

  it("重さのないファイルも入る・同じ入力なら同じ割り振り", () => {
    const more = [...files, "test/new.test.ts"];
    expect(partitionError(more, balance(more, weights, 6))).toBeNull();
    expect(balance(more, weights, 6)).toEqual(balance([...more].reverse(), weights, 6));
  });

  it("抜け・重複・余分を見つける", () => {
    expect(partitionError(["a", "b"], [["a"]])).toMatch(/抜け b/);
    expect(partitionError(["a", "b"], [["a", "b"], ["b"]])).toMatch(/重複 b/);
    expect(partitionError(["a"], [["a", "c"]])).toMatch(/余分 c/);
  });

  it("長いものから空いている機械へ：釣り合いが一番重いファイル1つ分より崩れない", () => {
    const parts = balance(files, weights, 6);
    const load = parts.map((p) => p.reduce((s, f) => s + weights[f], 0));
    expect(Math.max(...load) - Math.min(...load)).toBeLessThanOrEqual(Math.max(...Object.values(weights)));
  });
});
