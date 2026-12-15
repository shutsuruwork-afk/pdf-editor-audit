// 条件4（requirements.md 4-1〜4-4）：直すことが快適（待たされず、画面が固まらず、迷わない）。
// 根拠2（要件：requirements.md）。測り方は tests/lib/comfort.ts（ブラウザの記録だけを使い、画面のコードは読まない）。
// 画面は実装者の手順（vite build）で組み立て、利用者と同じく外から操作する：画面を開き、ファイルを選び、マウスを行に
// 動かしてから押し、速めに3字打ち（150ms ごと）、行の外を押して直し終え、「元に戻す」「やり直す」を押せなくなるまで押し、
// 保存する。
// 画面の主スレッドの仕事のうち、測る道具（Playwright）の命令だけのものは数えない（tests/lib/comfort.ts の toolOnly）。
// 文書は重さの違う4つ（tests/lib/docs.ts の手紙、tests/lib/heavy.ts の細かい字・図形の多いページ・200 ページの本）。
//
// 結果が揺らがないように：
//   - このテストは、ほかのテストと同時には回さない（run.sh が最後に1つずつ回す。CPU の取り合いで遅く測らない）。
//   - 時間は、同じ場面を最多3回測ったうちの最小で判定する（ほかの仕事に割り込まれると遅くなる向きにしか揺れないので、
//     最小が、その画面の本来の速さにいちばん近い）。gate に入れる項目がどれも1回目で予算の内なら、それ以上は測らない。
//   - gate に入れるのは、GitHub の ubuntu の機械（2種類以上、各5回）で、どの機械でも最小が予算の6割以下の項目だけ
//     （機械により1.5倍ほど速さが違う。requirements.md の条件4）。ほかは known.ts に置く（予算は緩めない）。
//     間合いは audit.yml を samples=5 で回して調べる（記録に機械の CPU も出る）。手元の機械は測る所ではない。
//   - 4-4 は画素の一致で決まる（時間によらない）。
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { auditDocument, type Doc } from "../lib/docs";
import { bookDocument, chartDocument, finePrintDocument } from "../lib/heavy";
import { buildAndServe, differingPixels, measure, PHASES, shownAfterOpen, type App, type Measurement, type Phase, type Scenario } from "../lib/comfort";
import { PENDING, runs } from "../requirements/known";

/** 4-1：押した・打ったことが見えるまで（ms）。人が「すぐ反応した」と感じる限り（0.1 秒） */
const RESPOND = 100;
/** 4-2：主スレッドの1つの仕事の長さ（ms）。W3C の Long Tasks・Long Animation Frames が「長い」とする境（50ms） */
const TASK = 50;
/** 4-3：開く・保存するのにかかる時間（ms）。考えの流れが途切れない限り（1 秒） */
const FINISH = 1000;
/** 同じ場面を測る最多の回数 */
const MAX_RUNS = 3;
/** 監査役が予算との間合いを調べるとき（AUDIT_COMFORT_SAMPLES=n）：合否にかかわらず n 回測る。gate では使わない */
const SAMPLES = Number(process.env.AUDIT_COMFORT_SAMPLES ?? 0);

const target = process.env.PDF_EDITOR!;

/** 細かい字のページの、真ん中の段の、ページの高さの半ばに近い段落の始まりの行 */
function middleParagraph(doc: Doc): string {
  const firsts = doc.lines.filter((l) => l.paragraph?.startsWith("fine-") && l.key.endsWith("-0") && l.ax > 200 && l.ax < 400);
  return firsts.reduce((a, l) => (Math.abs(l.y - 421) < Math.abs(a.y - 421) ? l : a)).key;
}

function scenarios(): Scenario[] {
  const fine = finePrintDocument();
  // どれも段落（または題）の始まりに「mom」を打つ：段落なら、あとの行がすべて組み直される
  return [
    { name: "手紙（監査役の文書の1ページ）", doc: auditDocument(), line: "p1-0", at: 0, type: "mom", gap: 150 },
    { name: "細かい字のページ（3段組み・6pt・1万3千字）", doc: fine, line: middleParagraph(fine), at: 0, type: "mom", gap: 150 },
    { name: "図形の多いページ（升目8千・線分1万）", doc: chartDocument(), line: "title", at: 0, type: "mom", gap: 150 },
    { name: "200ページの本", doc: bookDocument(), line: "book-0-0-0", at: 0, type: "mom", gap: 150 },
    // IME で変換して確定した語は、1つの文字列でまとめて届く（2026-12-16 に足した。和文の入力は語を確定するのがふつう）
    { name: "手紙（確定した語）", doc: auditDocument(), line: "p1-0", at: 0, type: "mom", gap: 150, commit: true },
    { name: "200ページの本（確定した語）", doc: bookDocument(), line: "book-0-0-0", at: 0, type: "mom", gap: 150, commit: true },
  ];
}

interface Check {
  /** known.ts の名前に使う */
  readonly id: string;
  readonly title: string;
  readonly budget: number;
  /** 測った回ごとの値から、判定に使う値（null は見えなかった・終わらなかった＝無限大） */
  aggregate(ms: readonly Measurement[]): number;
  /** 報告用：回ごとの値 */
  describe(ms: readonly Measurement[]): string;
}

/** 報告用：区切りの、いちばん長い仕事が何だったか（判定に使った回＝最小の回の） */
function longestWhat(ms: readonly Measurement[], p: Phase): string {
  const done = ms.map((m) => m.longest[p]).filter((l) => l !== null);
  if (done.length === 0) return "";
  const min = done.reduce((a, l) => (l.ms < a.ms ? l : a));
  return min.ms >= TASK ? `［${min.what}］` : "";
}

const val = (v: number | null) => (v === null ? Infinity : v);
const fmt = (v: number) => (Number.isFinite(v) ? `${Math.round(v)}ms` : "見えない");
const minOf = (xs: number[]) => Math.min(...xs);

/** 1回に1つの値の項目。get が undefined を返す回は、その区切りを行わなかった回（判定に使わない） */
function scalar(id: string, title: string, budget: number, get: (m: Measurement) => number | null | undefined): Check {
  const done = (ms: readonly Measurement[]) => ms.map(get).filter((v): v is number | null => v !== undefined);
  return {
    id,
    title,
    budget,
    aggregate: (ms) => minOf(done(ms).map(val)),
    describe: (ms) => ms.map((m) => (get(m) === undefined ? "—" : fmt(val(get(m) as number | null)))).join(" / "),
  };
}

const CHECKS: readonly Check[] = [
  scalar("4-1 押す", "4-1 行を押すと、0.1 秒以内に直せる様子（枠・キャレット）が見える", RESPOND, (m) => m.click),
  {
    id: "4-1 打つ",
    title: "4-1 打った字は、どれも 0.1 秒以内に見える",
    budget: RESPOND,
    // 字ごとに回の最小をとり、その最大
    aggregate: (ms) => Math.max(...ms[0]!.keys.map((_, i) => minOf(ms.map((m) => val(m.keys[i] ?? null))))),
    describe: (ms) => ms.map((m) => m.keys.map((k) => fmt(val(k))).join(",")).join(" / "),
  },
  ...PHASES.map((p: Phase) => scalar(`4-2 ${p}`, `4-2 ${p}あいだ、画面が 0.05 秒を超えて固まらない（主スレッドのいちばん長い仕事）`, TASK, (m) => (m.longest[p] === null ? undefined : m.longest[p]!.ms))),
  scalar("4-3 画面を開く", "4-3 画面を開くと、1 秒以内に描き終わる", FINISH, (m) => m.start),
  scalar("4-3 ファイルを開く", "4-3 ファイルを選ぶと、1 秒以内に1ページの見えている部分を描き終わる", FINISH, (m) => m.open),
  scalar("4-3 保存する", "4-3 保存を押すと、1 秒以内に「保存しました」が出る", FINISH, (m) => m.save),
];

const keyOf = (s: Scenario, id: string) => `快適:${s.name}:${id}`;

let app: App;
let browser: Browser;
let work: string;
const summary: string[] = [];

beforeAll(async () => {
  app = await buildAndServe(target);
  browser = await chromium.launch();
  work = mkdtempSync(join(tmpdir(), "audit-comfort-files-"));
}, 300_000);

afterAll(async () => {
  await browser?.close();
  await app?.close();
  if (work) rmSync(work, { recursive: true, force: true });
  const cpu = cpus();
  if (summary.length > 0) console.log(`条件4の測定（${SAMPLES > 0 ? `${SAMPLES} 回` : `最多 ${MAX_RUNS} 回`}。判定は最小。機械：${cpu[0]?.model ?? "?"}・${cpu.length} コア）\n${summary.join("\n")}`);
});

describe.each(scenarios().map((s) => [s.name, s] as const))("%s", (_name, s) => {
  const timed = CHECKS.filter((c) => runs(keyOf(s, c.id)));
  const exact = ["4-4 元に戻す", "4-4 やり直す", "4-4 開き直す"].filter((id) => runs(keyOf(s, id)));
  const measured: Measurement[] = [];
  let reopened: Awaited<ReturnType<typeof shownAfterOpen>> | null = null;

  beforeAll(async () => {
    if (timed.length === 0 && exact.length === 0) return;
    // 1回目はすべての手順を行う。測り直しは、gate に入れる項目に予算を超えたものがあるときだけ、要る手順で
    for (let i = 0; i < Math.max(MAX_RUNS, SAMPLES); i++) {
      const failing = timed.filter((c) => measured.length > 0 && c.aggregate(measured) > c.budget);
      if (SAMPLES === 0 && (i >= MAX_RUNS || (i > 0 && failing.length === 0))) break;
      const undo = i === 0 || SAMPLES > 0 || failing.some((c) => c.id === "4-2 元に戻す・やり直す");
      measured.push(await measure(browser, app, s, join(work, "in.pdf"), { undo }));
    }
    const m = measured[0]!;
    if (m.saved && exact.includes("4-4 開き直す")) reopened = await shownAfterOpen(browser, app, m.saved, join(work, "saved.pdf"));
    const what = (c: Check) => (c.id.startsWith("4-2 ") ? longestWhat(measured, c.id.slice(4) as Phase) : "");
    summary.push(
      `- ${s.name}\n${CHECKS.map((c) => `    ${c.id}：${c.describe(measured)}（予算 ${c.budget}ms）${what(c)}`).join("\n")}\n` +
        `    数えなかった測る道具の仕事（最長）：${measured.map((m) => `${Math.round(m.toolLongest)}ms`).join(" / ")}`,
    );
  }, 600_000);

  it.each(timed.map((c) => [c.title, c] as const))("%s", (_t, c) => {
    const v = c.aggregate(measured);
    expect(v, `${c.title}：${measured.length} 回測って ${c.describe(measured)}（予算 ${c.budget}ms）`).toBeLessThanOrEqual(c.budget);
  });

  // 4-4：迷わない。画面に見えているものが、そのまま操作の結果になっている（画素の一致。時間によらない）
  it.runIf(exact.includes("4-4 元に戻す"))("4-4 「元に戻す」を押せなくなるまで押すと、1ページの見えている部分が、開いたときと同じ画素に戻る", () => {
    const m = measured[0]!;
    expect(m.undoClicks, "「元に戻す」を押せた回数").toBeGreaterThan(0);
    const n = differingPixels(m.opened!, m.undone!, m.view);
    expect(n, `開いたときと ${n} 画素違う`).toBe(0);
  });
  it.runIf(exact.includes("4-4 やり直す"))("4-4 「やり直す」を押せなくなるまで押すと、直し終えたときと同じ画素に戻る", () => {
    const m = measured[0]!;
    expect(m.redoClicks, "「やり直す」を押せた回数").toBe(m.undoClicks);
    const n = differingPixels(m.edited!, m.redone!, m.view);
    expect(n, `直し終えたときと ${n} 画素違う`).toBe(0);
  });
  it.runIf(exact.includes("4-4 開き直す"))("4-4 保存したものを開き直すと、直し終えたときに見えていたものと同じ画素", () => {
    const m = measured[0]!;
    expect(m.saved, "保存したもの").not.toBeNull();
    expect(reopened!.view, "1ページの見えている部分の位置").toEqual(m.view);
    const n = differingPixels(m.edited!, reopened!.shown, m.view);
    expect(n, `直し終えたときと ${n} 画素違う`).toBe(0);
  });
});

// 4-4 を遅い機械でも：画面の CPU を SLOW 倍遅くして、同じ手順の結果が同じ画素か（requirements.md 4-4「迷わない」：
// 画面に見えているものが、そのまま操作の結果）。人の手の速さ（打つ間合い）は変えない。時間は判定しない（4-1〜4-3 は
// 上の測り方で）。重い2つ（図形の多いページ・200 ページの本）で、2通りの人の手で：
//   - 待つ人：一つ操作するたびに、画面が落ち着くのを見てから次へ（落ち着くのを待つ長さも SLOW 倍）
//   - 急ぐ人：画面が描き終えるのを待たずに、打つのと同じ間合いで次の操作へ（打ち終えたらすぐ行の外を押し、「元に戻す」
//     「やり直す」も間合いごとに押す）。押せなくなったら画面が落ち着くのを見て、押せればまた押す。遅い機械では、画面が
//     描き終える前に次の操作が来る。そこで画面に見えているものと操作の結果がずれるなら、迷う
const SLOW = 4;
const HANDS = [
  { id: "待つ人", hurry: false },
  { id: "急ぐ人", hurry: true },
] as const;
const slowKeyOf = (s: Scenario, hand: string, id: string) => `快適（CPU ${SLOW} 倍遅い・${hand}）:${s.name}:${id}`;
const slowCases = () =>
  scenarios()
    .filter((s) => s.line === "title" || s.line === "book-0-0-0")
    .flatMap((s) => HANDS.map((h) => [`${s.name}・${h.id}`, s, h] as const));

describe.each(slowCases())(`CPU ${SLOW} 倍遅い：%s`, (_name, s, hand) => {
  const exact = ["4-4 元に戻す", "4-4 やり直す", "4-4 開き直す"].filter((id) => runs(slowKeyOf(s, hand.id, id)));
  let m: Measurement | null = null;
  let reopened: Awaited<ReturnType<typeof shownAfterOpen>> | null = null;

  beforeAll(async () => {
    if (exact.length === 0) return;
    m = await measure(browser, app, s, join(work, "in.pdf"), { undo: true, throttle: SLOW, hurry: hand.hurry });
    summary.push(`- CPU ${SLOW} 倍遅い・${hand.id}：${s.name}：「元に戻す」${m.undoClicks} 回・「やり直す」${m.redoClicks} 回押した`);
    if (m.saved && exact.includes("4-4 開き直す")) reopened = await shownAfterOpen(browser, app, m.saved, join(work, "saved.pdf"));
  }, 600_000);

  it.runIf(exact.includes("4-4 元に戻す"))("4-4 「元に戻す」を押せなくなるまで押すと、開いたときと同じ画素に戻る", () => {
    expect(m!.undoClicks, "「元に戻す」を押せた回数").toBeGreaterThan(0);
    const n = differingPixels(m!.opened!, m!.undone!, m!.view);
    expect(n, `開いたときと ${n} 画素違う`).toBe(0);
  });
  it.runIf(exact.includes("4-4 やり直す"))("4-4 「やり直す」を押せなくなるまで押すと、直し終えたときと同じ画素に戻る", () => {
    // 急ぐ人は、画面が追いつく前に押すので、押した回数は「元に戻す」と同じとは限らない（結果の画素で見る）
    if (!hand.hurry) expect(m!.redoClicks, "「やり直す」を押せた回数").toBe(m!.undoClicks);
    expect(m!.redoClicks, "「やり直す」を押せた回数").toBeGreaterThan(0);
    const n = differingPixels(m!.edited!, m!.redone!, m!.view);
    expect(n, `直し終えたときと ${n} 画素違う`).toBe(0);
  });
  it.runIf(exact.includes("4-4 開き直す"))("4-4 保存したものを開き直すと、直し終えたときに見えていたものと同じ画素", () => {
    expect(m!.saved, "保存したもの").not.toBeNull();
    expect(reopened!.view, "1ページの見えている部分の位置").toEqual(m!.view);
    const n = differingPixels(m!.edited!, reopened!.shown, m!.view);
    expect(n, `直し終えたときと ${n} 画素違う`).toBe(0);
  });
});

it.skipIf(PENDING)("条件4の場面がある", () => {
  // 1字ずつ打つ4つ（手紙・細かい字・図形・本）と、確定した語をまとめて入れる2つ（手紙・本。2026-12-16）
  expect(scenarios().length).toBe(6);
  expect(scenarios().filter((s) => s.commit).map((s) => s.name)).toEqual(["手紙（確定した語）", "200ページの本（確定した語）"]);
});
