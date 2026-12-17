// 根拠4（実在のPDF）の、決まった場面の検査。tests/corpus の抽選では見ない、飾り（注釈）と字の関係を、決まった1つの
// 編集で見る。期待値は requirements.md と独立した実装（MuPDF の mutool show・trace、poppler の pdftotext）から作る。
// 場面は、監査役が見つけた要件の不一致（pdf-editor の audit の issue）から選んだもの。既知の不一致のあいだは
// tests/requirements/known.ts で gate から外し、AUDIT_PENDING=1 で回す。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EditError, lineText, type DocumentEditor, type PdfDocument, type Position } from "@pdf-editor/core";
import { runs } from "../requirements/known";
import { CORPUS, tracePage, withTmp, type DeviceGlyph } from "../lib/corpus";
import { openForEdit } from "../lib/editing";

const load = (f: string) => new Uint8Array(readFileSync(join(CORPUS, "test/pdfs", f)));

interface Annotation {
  readonly ref: string;
  readonly subtype: string;
  /** PDF の座標（左下が原点） */
  readonly rect: readonly number[];
  readonly quads: readonly (readonly number[])[];
}

/** MuPDF（mutool show）で読む、ページ（1 から）の注釈 */
function annotations(file: string, page: number): Annotation[] {
  const show = (what: string) => execFileSync("mutool", ["show", file, what], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const refs = [...show(`pages/${page}/Annots`).matchAll(/(\d+) (\d+) R/g)].map((m) => m[1]!);
  return refs.map((ref) => {
    const s = show(ref).replace(/\s+/g, " ");
    const nums = (key: string) => /\[([^\]]*)\]/.exec(s.slice(s.indexOf(`/${key}`)))?.[1]!.trim().split(" ").map(Number) ?? [];
    const quads = s.includes("/QuadPoints") ? nums("QuadPoints") : [];
    return {
      ref,
      subtype: /\/Subtype ?\/(\w+)/.exec(s)?.[1] ?? "",
      rect: s.includes("/Rect") ? nums("Rect") : [],
      quads: Array.from({ length: quads.length / 8 }, (_, i) => quads.slice(i * 8, i * 8 + 8)),
    };
  });
}

/** poppler（pdftotext）で読む、四角（PDF の座標）の中の字。比べるのは字だけ（空白と、行の終わりの「-」でつないだ所は除く） */
function textIn(file: string, page: number, height: number, q: readonly number[]): string {
  const xs = [q[0]!, q[2]!, q[4]!, q[6]!];
  const ys = [q[1]!, q[3]!, q[5]!, q[7]!];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const args = ["-f", String(page), "-l", String(page), "-r", "72", "-x", String(Math.floor(x0)), "-y", String(Math.floor(height - y1)), "-W", String(Math.ceil(x1 - x0)), "-H", String(Math.ceil(y1 - y0))];
  return execFileSync("pdftotext", [...args, file, "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}
const letters = (s: string) => s.replace(/-\s+/gu, "").replace(/\s+/gu, "");

const save = (doc: PdfDocument, path: string) => writeFileSync(path, doc.save());

describe("実在のPDFの決まった場面（requirements.md 2-1・1-3・2-5）", () => {
  // pdf-editor#34：段落を組み直して字が動くと、蛍光ペンが元の所に残り、覆う字が変わる。
  // 根拠：2-1（作者が初めからこう書いていたら、蛍光ペンは同じ字を覆う）。動かせないなら断って理由を出す（1-3 の読み方）。
  const hl = "場面:comments.pdf 行頭の Backspace で段落をつなぐと、蛍光ペンが同じ字を覆う";
  it.runIf(runs(hl))(hl, async () => {
    await withTmp(async (dir) => {
      const before = join(dir, "before.pdf");
      const after = join(dir, "after.pdf");
      const data = load("comments.pdf");
      writeFileSync(before, data);
      const { doc, editor } = await openForEdit(data);
      const pe = editor.page(0);
      const i = pe.lines.findIndex((l) => lineText(l).startsWith("Compilers for statically typed languages"));
      expect(i, "行「Compilers for statically typed languages…」").toBeGreaterThan(0);
      let refused = false;
      try {
        const r = pe.erase({ line: i, index: 0 }, -1);
        refused = !r.changed || !!r.refused;
      } catch (e) {
        if (!(e instanceof EditError)) throw e;
        refused = true;
      }
      if (refused) return; // 断るのは要件どおり（理由を出す）
      save(doc, after);
      // ページの高さ（MediaBox の上端 − 下端）。pdftotext の -y は上からの距離。2026-12-18 まで、"[ 0 0 612 792 ]" を角括弧を
      // 外す前に trim していたため、分けた先頭が空になって幅（612）を高さとして読み、180pt ずれた所の字を比べていた
      const box = execFileSync("mutool", ["show", before, "pages/1/MediaBox"], { encoding: "utf8" }).replace(/[[\]]/g, " ").trim().split(/\s+/).map(Number);
      expect(box.length, "MediaBox").toBe(4);
      const height = box[3]! - box[1]!;
      expect(height, "ページの高さ").toBe(792);
      const a0 = annotations(before, 1).filter((a) => a.subtype === "Highlight");
      const a1 = annotations(after, 1).filter((a) => a.subtype === "Highlight");
      expect(a1.length, "蛍光ペンの数").toBe(a0.length);
      expect(a0.length).toBeGreaterThan(0);
      const covered = (file: string, a: Annotation) => letters(a.quads.map((q) => textIn(file, 1, height, q)).join(" "));
      const diffs = a0.flatMap((a, k) => {
        const [t0, t1] = [covered(before, a), covered(after, a1[k]!)];
        return t0 === t1 ? [] : [`${a.ref}：「${t0}」→「${t1}」`];
      });
      expect(diffs, "蛍光ペンの覆う字（poppler）").toEqual([]);
    });
  }, 600_000);

  // pdf-editor#35：入力欄に重なる所まで字を打てて、打った字を消すと断られる。
  // 根拠：1-3 の読み方（足す字がほかの物に重なる編集は、文書を変えずに理由を出して断る）と 2-5（打った語を消すと元の組み）。
  const wg = "場面:issue15096.pdf 入力欄に重なる所までは打たず、打った字は消せる";
  it.runIf(runs(wg))(wg, async () => {
    await withTmp(async (dir) => {
      const before = join(dir, "before.pdf");
      const data = load("issue15096.pdf");
      writeFileSync(before, data);
      const { doc, editor } = await openForEdit(data);
      const i = editor.page(0).lines.findIndex((l) => lineText(l).trimEnd() === "value 1");
      expect(i, "行「value 1」").toBeGreaterThanOrEqual(0);
      const t0 = await tracePage(before, 1);
      const widgets = annotations(before, 1).filter((a) => a.subtype === "Widget" && a.rect.length === 4);
      expect(widgets.length).toBeGreaterThan(0);
      // 打った字（元のページにない字）が、入力欄の Rect（表示の座標へ直したもの）に入るか
      const key = (g: DeviceGlyph) => `${g.unicode}|${g.x.toFixed(1)}|${g.y.toFixed(1)}`;
      const old = new Set(t0.glyphs.map(key));
      const inside = (g: DeviceGlyph) =>
        widgets.some(({ rect: [x0, y0, x1, y1] }) => g.x + g.adv > x0! && g.x < x1! && g.y > t0.height - y1! && g.y - g.size * 0.7 < t0.height - y0!);
      let pos: Position = { line: i, index: editor.page(0).lines[i]!.elements.length };
      let typed = 0;
      const step = (f: (e: DocumentEditor) => { position?: Position | null; refused?: unknown; changed: boolean }): boolean => {
        try {
          const r = f(editor);
          if (!r.changed || r.refused || !r.position) return false;
          pos = r.position;
          return true;
        } catch (e) {
          if (!(e instanceof EditError)) throw e;
          return false;
        }
      };
      for (const ch of [..." value 1"]) {
        if (!step((e) => e.page(0).edit(pos, pos, ch))) break;
        typed++;
        const now = join(dir, `typed-${typed}.pdf`);
        save(doc, now);
        // 空白は描かれないので数えない
        const over = (await tracePage(now, 1)).glyphs.filter((g) => g.unicode.trim() !== "" && !old.has(key(g)) && inside(g));
        expect(over.map((g) => `${g.unicode}(${g.x.toFixed(1)},${g.y.toFixed(1)})`), `${typed} 字打ったあと、入力欄に入った字（MuPDF）`).toEqual([]);
      }
      // 打てた字は、1字ずつ消せて、元の行に戻る
      for (let k = 0; k < typed; k++) expect(step((e) => e.page(0).erase(pos, -1)), `打った ${typed} 字のうち ${k + 1} 字目を消す`).toBe(true);
      expect(lineText(editor.page(0).lines[i]!).trimEnd()).toBe("value 1");
    });
  }, 600_000);
});
