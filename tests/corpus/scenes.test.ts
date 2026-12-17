// 根拠4（実在のPDF）の、決まった場面の検査。tests/corpus の抽選では見ない、飾り（注釈）と字の関係を、決まった1つの
// 編集で見る。期待値は requirements.md と独立した実装（MuPDF の mutool show・trace、poppler の pdftotext）から作る。
// 場面は、監査役が見つけた要件の不一致（pdf-editor の audit の issue）から選んだもの。既知の不一致のあいだは
// tests/requirements/known.ts で gate から外し、AUDIT_PENDING=1 で回す。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

/** MuPDF（mutool run tests/lib/render/markup.js）で描く、文字に付ける注釈の外観（装置の座標、72dpi、左上が原点） */
interface Markup {
  readonly type: string;
  readonly quads: readonly (readonly [number, number, number, number])[];
  readonly ops: readonly { readonly op: "fill" | "stroke"; readonly color: readonly number[]; readonly alpha: number; readonly width: readonly [number, number] | null; readonly subpaths: readonly (readonly (string | number)[])[][] }[];
}
const MARKUP = fileURLToPath(new URL("../lib/render/markup.js", import.meta.url));
function markups(file: string, page: number): Markup[] {
  const out = execFileSync("mutool", ["run", MARKUP, file, String(page)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
  return out.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Markup);
}

/**
 * 注釈の四角ごとの描き方（requirements.md 2-8）。四角に入る道（縦に重なりのいちばん大きい四角の道）から：
 *   塗り：左・右・上・下へはみ出す長さ（制御点を含む）と、曲線の数。線：太さ（横・縦の倍率をかけたもの）、左右へはみ出す長さ、
 *   四角の下の辺から、いちばん低い点・いちばん高い点までの高さ、波の山の間（山が2つ以上あるとき。なければ 0）。色と不透明度。
 * 長さは pt。四角の幅が変わっても変わらない量だけを選んだ（作者がこの字に初めから付けていたら、同じアプリが同じ描き方で描く）。
 */
type Style = Readonly<Record<string, number | string>>;
function styles(m: Markup): Style[] {
  const near = (box: readonly number[], pts: readonly number[][]) => {
    const ys = pts.map((p) => p[1]!);
    const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
    return Math.min(box[3]!, y1) - Math.max(box[1]!, y0) - Math.abs((box[1]! + box[3]!) / 2 - (y0 + y1) / 2) / 1000;
  };
  const per = m.quads.map(() => [] as { op: Markup["ops"][number]; pts: number[][]; curves: number }[]);
  for (const op of m.ops) {
    for (const sp of op.subpaths) {
      const pts: number[][] = [];
      let curves = 0;
      for (const seg of sp) {
        const nums = seg.slice(1) as number[];
        for (let k = 0; k + 1 < nums.length; k += 2) pts.push([nums[k]!, nums[k + 1]!]);
        if (seg[0] === "c") curves++;
      }
      if (pts.length === 0) continue;
      let best = 0;
      m.quads.forEach((q, k) => {
        if (near(q, pts) > near(m.quads[best]!, pts)) best = k;
      });
      per[best]!.push({ op, pts, curves });
    }
  }
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return m.quads.map((q, k) => {
    const items = per[k]!;
    const style: Record<string, number | string> = { paths: items.length };
    if (items.length === 0) return style;
    const pts = items.flatMap((x) => x.pts);
    const xs = pts.map((p) => p[0]!);
    const ys = pts.map((p) => p[1]!);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const ops = [...new Set(items.map((x) => x.op))];
    style.paint = [...new Set(ops.map((o) => `${o.op} ${o.color.map(r3).join(" ")} ${r3(o.alpha)}`))].join(",");
    style.left = r3(q[0] - x0);
    style.right = r3(x1 - q[2]);
    if (ops.every((o) => o.op === "fill")) {
      style.top = r3(q[1] - y0);
      style.bottom = r3(y1 - q[3]);
      style.curves = items.reduce((n, x) => n + x.curves, 0) / items.length;
    } else {
      const w = ops.map((o) => o.width ?? [0, 0]);
      style.widthX = r3(Math.max(...w.map((x) => x[0])));
      style.widthY = r3(Math.max(...w.map((x) => x[1])));
      style.low = r3(q[3] - y1);
      style.high = r3(q[3] - y0);
      // 波の山（いちばん高い所の点）の間の中央値
      const peaks = [...new Set(pts.filter((p) => p[1]! - y0 < 0.01).map((p) => r3(p[0]!)))].sort((a, b) => a - b);
      const gaps = peaks.slice(1).map((x, i) => x - peaks[i]!).filter((g) => g > 0.01).sort((a, b) => a - b);
      style.wave = gaps.length >= 2 ? r3(gaps[Math.floor(gaps.length / 2)]!) : 0;
    }
    return style;
  });
}

/**
 * 直したあとの注釈の四角の描き方が、元の注釈の四角の描き方（元の四角どうしの違いの幅に、書き戻しの丸めの 0.02pt を足した
 * 範囲）に入らないもの（differs）。注釈は種類ごとの順で組にする。四角が元のままの注釈は、道が元のままかを見る。
 * checked は四角が変わって描き方を比べた注釈の数、unread は元の描き方を四角ごとに読めなかった注釈。
 */
function restyled(before: string, after: string, page: number): { readonly differs: string[]; readonly checked: number; readonly unread: string[] } {
  const [m0, m1] = [markups(before, page), markups(after, page)];
  const out: string[] = [];
  const unread: string[] = [];
  let checked = 0;
  for (const type of [...new Set(m0.map((m) => m.type))]) {
    const [a0, a1] = [m0.filter((m) => m.type === type), m1.filter((m) => m.type === type)];
    if (a0.length !== a1.length) {
      out.push(`${type} の数 ${a0.length} → ${a1.length}`);
      continue;
    }
    a0.forEach((m, k) => {
      const m1 = a1[k]!;
      // 四角が元のままの注釈は、描いた道も元のまま（丸めの 0.01pt まで）
      const same = (x: unknown, y: unknown): boolean =>
        typeof x === "number" && typeof y === "number" ? Math.abs(x - y) <= 0.01 : Array.isArray(x) && Array.isArray(y) ? x.length === y.length && x.every((v, i) => same(v, y[i])) : x === y;
      if (same(m.quads, m1.quads)) {
        if (!same(m.ops.map((o) => [o.op, o.color, o.alpha, o.width, o.subpaths]), m1.ops.map((o) => [o.op, o.color, o.alpha, o.width, o.subpaths]))) out.push(`${type} ${k + 1}：四角は元のままで、描いた道が変わった`);
        return;
      }
      const s0 = styles(m);
      // 元の外観が四角ごとに道を持たない（いくつかの四角を1つの道で描く）なら、四角ごとの描き方は読めない
      if (s0.some((x) => x.paths === 0)) {
        unread.push(`${type} ${k + 1}`);
        return;
      }
      checked++;
      const s1 = styles(m1);
      s1.forEach((s, j) => {
        // 道の数は、模様（波線）では四角の幅で変わるので比べない
        for (const key of new Set([...s0.flatMap((x) => Object.keys(x)), ...Object.keys(s)].filter((x) => x !== "paths"))) {
          const had = s0.map((x) => x[key]);
          const v = s[key];
          const ok = typeof v === "number" && had.every((h) => typeof h === "number")
            ? v >= Math.min(...(had as number[])) - 0.02 && v <= Math.max(...(had as number[])) + 0.02
            : had.every((h) => h === v);
          if (!ok) out.push(`${type} ${k + 1} の四角 ${j + 1}：${key} ${v}（元 ${[...new Set(had)].join("・")}）`);
        }
      });
    });
  }
  return { differs: out, checked, unread };
}

describe("実在のPDFの決まった場面（requirements.md 2-1・1-3・2-5・2-8）", () => {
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
  // pdf-editor#55：段落を組み直して作り直した注釈の外観が、元の外観と違う描き方になる（蛍光ペンの端の丸み・字からの余白、
  // 下線・取り消し線の太さと高さ、波線の波の大きさと間）。根拠：2-8（作者が初めからこう書いていたら、同じアプリが同じ描き方で
  // 描く）。描き方は MuPDF が描く外観の道から読む（tests/lib/render/markup.js）。断るのは要件どおり。
  const join34 = "場面:comments.pdf 段落をつないで動いた蛍光ペンは、元と同じ描き方（字からの余白）";
  it.runIf(runs(join34))(join34, async () => {
    await withTmp(async (dir) => {
      const before = join(dir, "before.pdf");
      const after = join(dir, "after.pdf");
      const data = load("comments.pdf");
      writeFileSync(before, data);
      const { doc, editor } = await openForEdit(data);
      const pe = editor.page(0);
      const i = pe.lines.findIndex((l) => lineText(l).startsWith("Compilers for statically typed languages"));
      expect(i, "行「Compilers for statically typed languages…」").toBeGreaterThan(0);
      try {
        const r = pe.erase({ line: i, index: 0 }, -1);
        if (!r.changed || r.refused) return;
      } catch (e) {
        if (!(e instanceof EditError)) throw e;
        return;
      }
      save(doc, after);
      const r = restyled(before, after, 1);
      expect(r.differs, "描き方が元と違う四角（MuPDF）").toEqual([]);
      // 蛍光ペンが動かない（#34）なら比べる物はない（覆う字は上の場面が見る）
      expect(r.unread, "元の描き方を四角ごとに読めない注釈").toEqual([]);
    });
  }, 600_000);

  const heads = "場面:quadpoints.pdf 段落の頭に語を入れて動いた4種類の注釈は、元と同じ描き方（端・太さ・高さ・波）";
  it.runIf(runs(heads))(heads, async () => {
    await withTmp(async (dir) => {
      const before = join(dir, "before.pdf");
      const after = join(dir, "after.pdf");
      const data = load("quadpoints.pdf");
      writeFileSync(before, data);
      const { doc, editor } = await openForEdit(data);
      // 注釈の付いた2行の段落（「Lorem ipsum …」で始まる）の頭に、同じ文書の語を入れる（後ろの段落から順に）
      const starts = editor.page(0).paragraphs.filter((ls) => ls.length >= 2).map((ls) => ls[0]!);
      expect(starts.length, "2行以上の段落").toBeGreaterThanOrEqual(4);
      let changed = 0;
      for (const li of [...starts].reverse()) {
        expect(lineText(editor.page(0).lines[li]!)).toMatch(/^Lorem ipsum/);
        try {
          const r = editor.page(0).edit({ line: li, index: 0 }, { line: li, index: 0 }, "amet dolor sit amet ");
          if (r.changed && !r.refused) changed++;
        } catch (e) {
          if (!(e instanceof EditError)) throw e;
        }
      }
      if (changed === 0) return;
      save(doc, after);
      expect(new Set(markups(before, 1).map((m) => m.type)), "元の注釈の種類").toEqual(new Set(["Highlight", "Underline", "StrikeOut", "Squiggly"]));
      const r = restyled(before, after, 1);
      expect(r.differs, "描き方が元と違う四角（MuPDF）").toEqual([]);
      expect(r.unread, "元の描き方を四角ごとに読めない注釈").toEqual([]);
    });
  }, 600_000);
});
