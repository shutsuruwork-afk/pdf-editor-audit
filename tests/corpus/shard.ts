// 実在のPDFのコーパスで、行の中の編集を監査する（手順と根拠は tests/lib/corpus.ts）。4つに分けて並べて回す。
// 合格の条件（ファイルごと）：
//   満たす → 合格（既知の記録にあれば、記録を外せる：監査役が known.ts を直す）
//   対象外 → 合格（監査役が直す語を選べない。実装者の答えによらない）
//   断った → 既知の記録が「断った」なら合格（直せる所が減っていない）
//   不一致 → 既知の記録が同じ理由の「不一致」なら合格（pdf-editor の issue で知らせたもの）
// それ以外（前は満たしていたのに満たさない・新しい不一致）は不合格。
import { appendFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { auditFile, corpusFiles, toolVersions, type Outcome } from "../lib/corpus";
import { CORPUS_KNOWN, CORPUS_SKIP } from "./known";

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

export function editShard(shard: number, shards: number): void {
  describe(`実在のPDF（pdf.js のテスト用PDF）の行の中の編集 ${shard + 1}/${shards}（requirements.md 1-2・1-3・2-1・2-2）`, () => {
    it("どのファイルも、要件を満たすか、既知の記録どおり", async () => {
      const tools = toolVersions();
      const record = CORPUS_KNOWN[tools] ?? {};
      const files = corpusFiles(shard, shards);
      const lines: string[] = [];
      expect(files.length, "コーパスのファイルの数").toBeGreaterThan(250);
      const bad: string[] = [];
      const counts: Record<string, number> = {};
      for (const f of files) {
        const t0 = performance.now();
        const o: Outcome = f in CORPUS_SKIP ? { file: f, status: "対象外", reason: "見ない", detail: CORPUS_SKIP[f]! } : await auditFile(f, seedOf(f));
        counts[o.status] = (counts[o.status] ?? 0) + 1;
        if (process.env.AUDIT_CORPUS_REPORT) appendFileSync(process.env.AUDIT_CORPUS_REPORT, `${JSON.stringify({ ...o, ms: Math.round(performance.now() - t0) })}\n`);
        if (o.status === "断った" || o.status === "不一致") lines.push(`  ${JSON.stringify(f)}: ${JSON.stringify(`${o.status}:${o.reason}`)}, // ${o.detail.replace(/\s+/gu, " ").slice(0, 400)}`);
        const why = judge(o, record);
        if (why) bad.push(`${f}：${why} ${o.detail.slice(0, 300)}`);
      }
      // 監査役が記録を作る・直すための出力（この版で、満たさなかったファイル）
      console.log(`実在のPDFの記録（${shard + 1}/${shards}・${tools}）：${JSON.stringify(counts)}\n${lines.join("\n")}`);
      expect(CORPUS_KNOWN[tools], `この版の独立した実装の記録がない（${tools}）。出力の記録から known.ts に足す`).toBeDefined();
      // 検査が空回りしていないこと：満たすファイルが、少なくともこれだけある
      expect(counts["満たす"] ?? 0, JSON.stringify(counts)).toBeGreaterThan(MIN_SATISFIED);
      expect(bad.join("\n"), JSON.stringify(counts)).toBe("");
    }, 3_600_000);
  });
}

/** shard ごとの「満たす」の下限（2026-12-08 に known.ts を作ったとき、shard ごとに 83〜105。その最少のおよそ半分） */
const MIN_SATISFIED = 40;
