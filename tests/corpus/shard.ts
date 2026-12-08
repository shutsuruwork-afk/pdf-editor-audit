// 実在のPDFのコーパスで、行の中の編集（手順と根拠は tests/lib/corpus.ts）と段落の組み直し（tests/lib/paragraph.ts）を
// 監査する。それぞれ4つに分けて並べて回す。
// 合格の条件（ファイルごと）：
//   満たす → 合格（既知の記録にあれば、記録を外せる：監査役が known.ts を直す）
//   対象外 → 合格（監査役が直す語を選べない。実装者の答えによらない）
//   断った → 既知の記録が「断った」なら合格（直せる所が減っていない）
//   不一致 → 既知の記録が同じ理由の「不一致」なら合格（pdf-editor の issue で知らせたもの）
// それ以外（前は満たしていたのに満たさない・新しい不一致）は不合格。
import { appendFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { auditFile, corpusFiles, toolVersions, type Outcome } from "../lib/corpus";
import { auditParagraph } from "../lib/paragraph";
import { CORPUS_KNOWN, CORPUS_SKIP, PARAGRAPH_KNOWN } from "./known";

/** ファイルの名前から決まる種（ファイルが足されても、ほかのファイルの選び方が変わらない） */
export function seedOf(file: string): number {
  let h = 2166136261;
  for (let i = 0; i < file.length; i++) h = Math.imul(h ^ file.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** 記録と比べた判定。null なら合格 */
export function judge(o: Outcome, record: Readonly<Record<string, string>>): string | null {
  const known = record[o.file];
  if (o.status === "満たす" || o.status === "対象外") return null;
  if (o.status === "断った") return known?.startsWith("断った") || known?.startsWith("不一致") ? null : `新しく断った（${o.reason}）`;
  return known === `不一致:${o.reason}` ? null : `要件を満たさない（${o.reason}${known ? `。記録は ${known}` : ""}）`;
}

/** 出力に載せる詳しさ：長ければ、初め（何が違うか）と終わり（［］の中の、どこをどう直したか）を残す */
const brief = (detail: string, n: number) => {
  const d = detail.replace(/\s+/gu, " ");
  return d.length <= n ? d : `${d.slice(0, n - 300)} … ${d.slice(-300)}`;
};

interface Kind {
  readonly title: string;
  readonly audit: (file: string, seed: number) => Promise<Outcome>;
  readonly known: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly minSatisfied: number;
  /** 判定の深さ：数えて下限を見るもの（検査が空回りしていないこと。満たす・満たさないによらない） */
  readonly counted?: { readonly label: string; readonly test: (o: Outcome) => boolean; readonly min: number };
}

function corpusShard(kind: Kind, shard: number, shards: number): void {
  describe(`${kind.title} ${shard + 1}/${shards}`, () => {
    it("どのファイルも、要件を満たすか、既知の記録どおり", async () => {
      const tools = toolVersions();
      const record = kind.known[tools] ?? {};
      const files = corpusFiles(shard, shards);
      const lines: string[] = [];
      expect(files.length, "コーパスのファイルの数").toBeGreaterThan(250);
      const bad: string[] = [];
      const counts: Record<string, number> = {};
      for (const f of files) {
        const t0 = performance.now();
        const o: Outcome = f in CORPUS_SKIP ? { file: f, status: "対象外", reason: "見ない", detail: CORPUS_SKIP[f]! } : await kind.audit(f, seedOf(f));
        counts[o.status] = (counts[o.status] ?? 0) + 1;
        if (kind.counted?.test(o)) counts[kind.counted.label] = (counts[kind.counted.label] ?? 0) + 1;
        if (process.env.AUDIT_CORPUS_REPORT) appendFileSync(process.env.AUDIT_CORPUS_REPORT, `${JSON.stringify({ ...o, ms: Math.round(performance.now() - t0) })}\n`);
        if (o.status === "断った" || o.status === "不一致") lines.push(`  ${JSON.stringify(f)}: ${JSON.stringify(`${o.status}:${o.reason}`)}, // ${brief(o.detail, 400)}`);
        const why = judge(o, record);
        if (why) bad.push(`${f}：${why} ${brief(o.detail, 600)}`);
      }
      // 監査役が記録を作る・直すための出力（この版で、満たさなかったファイル）
      console.log(`${kind.title}の記録（${shard + 1}/${shards}・${tools}）：${JSON.stringify(counts)}\n${lines.join("\n")}`);
      expect(kind.known[tools], `この版の独立した実装の記録がない（${tools}）。出力の記録から known.ts に足す`).toBeDefined();
      // 検査が空回りしていないこと：満たすファイルが、少なくともこれだけある
      expect(counts["満たす"] ?? 0, JSON.stringify(counts)).toBeGreaterThan(kind.minSatisfied);
      if (kind.counted) expect(counts[kind.counted.label] ?? 0, JSON.stringify(counts)).toBeGreaterThanOrEqual(kind.counted.min);
      expect(bad.join("\n"), JSON.stringify(counts)).toBe("");
    }, 3_600_000);
  });
}

export function editShard(shard: number, shards: number): void {
  corpusShard({ title: "実在のPDF（pdf.js のテスト用PDF）の行の中の編集（requirements.md 1-2・1-3・2-1・2-2）", audit: auditFile, known: CORPUS_KNOWN, minSatisfied: MIN_SATISFIED }, shard, shards);
}

/**
 * 段落の組み直し（tests/lib/paragraph.ts）。2026-12-09 に記録を作ったとき、shard ごとに、満たすものが 67〜93、監査役が
 * 段落を見つけて組みまで判定したもの（満たす・不一致・送り）が 9〜13。下限は、その最少のおよそ半分
 */
export function paragraphShard(shard: number, shards: number): void {
  corpusShard(
    {
      title: "実在のPDF（pdf.js のテスト用PDF）の段落の組み直し（requirements.md 1-2・1-3・2-1・2-2・2-5・2-6）",
      audit: auditParagraph,
      known: PARAGRAPH_KNOWN,
      minSatisfied: 35,
      counted: {
        label: "組みまで判定",
        test: (o) => (o.status === "満たす" && !o.detail.startsWith("（広く）")) || (o.status === "不一致" && !o.reason.startsWith("広く")) || o.reason === "送り",
        min: 4,
      },
    },
    shard,
    shards,
  );
}

/** shard ごとの「満たす」の下限（2026-12-08 に known.ts を作ったとき、shard ごとに 83〜105。その最少のおよそ半分） */
const MIN_SATISFIED = 40;
