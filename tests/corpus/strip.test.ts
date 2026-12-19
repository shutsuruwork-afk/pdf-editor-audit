// 測る道具の確かめ：段を縦の1本につなぐ判定（tests/lib/strip.ts と paragraph.ts の judgeEdited・judgeStrip）が、
// requirements.md 1-3 の読み方（2026-12-19 ユーザーの決定：段をまたいで続く段落が段からあふれたら、あふれた行を次の段の
// 頭へ流し、次の段の行は形を保って同じ長さだけ下がる。最後の段からあふれたら、1ページ足して、その最初の段へ流す）どおりに、
// 満たすものを通し、満たさないものを落とすか。監査役の段組みの文書（tests/lib/flowdoc.ts）で、監査役が選ぶ段落を、監査役が
// 書いた「作者が初めからこう書いていたら」の文書と、わざと崩した文書に直したものとして判定する（実装者のものは使わない）。
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LineSpec } from "../lib/docs";
import { buildFlow, edited, FLOW, flowText, lineAt, placeAll, slotOf, type Slots } from "../lib/flowdoc";
import { chooseParagraph, judgeEdited, wordsOf, type Chosen } from "../lib/paragraph";
import { columnStrip, type Row } from "../lib/strip";
import { tracedLines } from "../lib/corpus";
import { rng } from "../lib/util";

/** 本文の種と、監査役が段落を選ぶ種（下の「見本」の確かめで固める：選ぶ段落は1段目にあり、直すと1行増える） */
const TEXT = 22;
const SEED = 4;
const R = FLOW.rows;

describe("段を1本につなぐ判定（requirements.md 1-3、2026-12-19 の決定）", () => {
  let dir = "";
  let path = "";
  let data: Uint8Array;
  let slots: Slots;
  let chosen: Chosen;
  let at = 0;
  let after: Slots;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "audit-strip-"));
    slots = flowText(FLOW, TEXT);
    data = buildFlow(FLOW, placeAll(FLOW, slots));
    path = join(dir, "flow.pdf");
    writeFileSync(path, data);
    chosen = (await chooseParagraph("flow.pdf", path, undefined, rng(SEED)))!;
    const p = chosen.q.paragraph;
    at = slotOf(FLOW, p.lines[0]!.y, p.left);
    after = edited(FLOW, slots, at, p.lines.length, chosen.q.expected.map((t) => t.text).join(" "));
  }, 120_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const judge = (lines: readonly LineSpec[]) => judgeEdited({ file: "flow.pdf", path, password: undefined, data, chosen, what: "見本", retype: false }, buildFlow(FLOW, lines), data);

  it("見本：選ぶ段落は1段目にあり、直すと1行増える。2つの段はどこでも埋まっていて、1段目の終わりの行の段落は2段目へ続き、1本は2つの段と足したページ", () => {
    const p = chosen.q.paragraph;
    expect(p.left, "1段目").toBe(FLOW.cols[0]![0]);
    expect(after.length - slots.length, "1行増える").toBe(1);
    expect([slots[R - 1]?.[0], slots[R]?.[0]].every((x) => x !== undefined) && slots[R - 1]![0] === slots[R]![0], "段の境で段落が続く").toBe(true);
    expect([R, 2 * R].every((k) => after[k] !== null), "直したあとも段の頭は空かない").toBe(true);
    const rows: Row[] = tracedLines(chosen.traced).map((l) => ({ y: l.y, size: l.size, words: wordsOf(l) }));
    const gaps = p.words.flatMap((ws) => ws.slice(1).map((w, i) => w.x0 - ws[i]!.x1));
    const strip = columnStrip(rows, chosen.traced, { ...p, gmin: Math.min(...gaps), gmax: Math.max(...gaps) });
    expect(typeof strip === "string" ? strip : { regions: strip.regions.length, open: strip.open, sure: strip.sure }).toEqual({ regions: 2, open: true, sure: true });
  });

  it("作者の組み（1段目からあふれた行を2段目の頭へ流し、2段目は1行下がり、2段目からあふれた行は足したページの頭へ）は満たす", async () => {
    const o = await judge(placeAll(FLOW, after));
    expect([o.status, o.reason, o.detail]).toEqual(["満たす", "", expect.stringContaining("段へ流した")]);
  }, 600_000);

  it("2段目を下げずに、流した行を2段目の頭に重ねると満たさない", async () => {
    // 1段目までは作者の組み。1段目からあふれた1行を2段目の頭に置き、2段目の元の行は元の所のまま
    const lines = [...after.slice(0, R + 1).flatMap((s, k) => (s ? [lineAt(FLOW, k, s[0], s[1])] : [])), ...slots.slice(R).flatMap((s, i) => (s ? [lineAt(FLOW, R + i, s[0], s[1])] : []))];
    const o = await judge(lines);
    expect(o.status, `${o.reason} ${o.detail}`).toBe("不一致");
  }, 600_000);

  it("流さずに、1段目の下の端より下へ伸ばすと満たさない（1-3 段の下の端）", async () => {
    // 1段目の行を、2段目へ送らずに、1段目の下の端の1行下まで並べる。2段目は元のまま
    const col1 = after.slice(0, R + 1).flatMap((s, k) => (s ? [{ ...lineAt(FLOW, Math.min(k, R - 1), s[0], s[1]), y: FLOW.top - k * FLOW.lead }] : []));
    const lines = [...col1, ...slots.slice(R).flatMap((s, i) => (s ? [lineAt(FLOW, R + i, s[0], s[1])] : []))];
    const o = await judge(lines);
    expect([o.status, o.reason]).toEqual(["不一致", "1-3 段の下の端"]);
  }, 600_000);

  it("2段目の頭へ流した行が、段の左の端から 1pt 右にずれていると満たさない", async () => {
    const lines = placeAll(FLOW, after).map((l, i, all) => (l.page === 0 && l.ax === FLOW.cols[1]![0] && l.y === FLOW.top && all.indexOf(l) === i ? { ...l, ax: l.ax + 1 } : l));
    const o = await judge(lines);
    expect(o.status, `${o.reason} ${o.detail}`).toBe("不一致");
  }, 600_000);

  it("2段目からあふれた行を、足したページへ送らずに落とすと満たさない", async () => {
    const o = await judge(placeAll(FLOW, after.slice(0, 2 * R)));
    expect(o.status, `${o.reason} ${o.detail}`).toBe("不一致");
  }, 600_000);
});

describe("段のつなぎ方（strip.ts の columnStrip）", () => {
  // 2つの段の行（字の大きさ 10、行送り 12）。語は1つの行に5つ、幅 40 で語の間 8：段の幅は 0〜232・300〜532
  const S = 10;
  const row = (y: number, x0: number, n = 5, width = 40): Row => ({ y, size: S, words: Array.from({ length: n }, (_, i) => ({ text: `w${i}`, x0: x0 + i * (width + 8), x1: x0 + i * (width + 8) + width })) });
  const column = (x0: number, last: Row) => [...Array.from({ length: 9 }, (_, i) => row(100 + i * 12, x0)), last];
  const para = { size: S, pitch: 12, left: 0, lines: [{ y: 100 }], gmin: 8, gmax: 8 };
  it("1段目の終わりの行が満ちていて、2段目が字下げせずに始まれば、2つの段をつなぐ", () => {
    const s = columnStrip([...column(0, row(208, 0)), ...column(300, row(208, 300))], [], para);
    expect(typeof s === "string" ? s : [s.regions.length, s.regions[1]!.dx, s.regions[1]!.dy, s.sure]).toEqual([2, -300, 208 + 12 - 100, true]);
  });
  it("1段目の終わりの行の後ろに2段目の初めの語が入るなら（作者の改行：別の文章かもしれない）、つながない", () => {
    expect(columnStrip([...column(0, row(208, 0, 2)), ...column(300, row(208, 300))], [], para)).toBe("次の段へ文章が続かない");
  });
  it("2段目の頭の行が字下げしていれば、つながない", () => {
    const col2 = column(300, row(208, 300)).map((r, i) => (i === 0 ? row(r.y, 320, 4) : r));
    expect(columnStrip([...column(0, row(208, 0)), ...col2], [], para)).toBe("次の段へ文章が続かない");
  });
  it("段の幅が違えば、つながない", () => {
    expect(columnStrip([...column(0, row(208, 0)), ...column(300, row(208, 300)).map((r) => row(r.y, 300, 7))], [], para)).toBe("2 番目の段の幅が違う");
  });
  it("段の行が行送りの格子になければ、つながない", () => {
    const col2 = column(300, row(208, 300)).map((r, i) => (i === 5 ? row(r.y + 4, 300) : r));
    expect(columnStrip([...column(0, row(208, 0)), ...col2], [], para)).toMatch(/格子にない/u);
  });
});
