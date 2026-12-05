// 書き直し保存（rewrite）：ファイル全体を1つの版として書き直す。
// 根拠1：§7.5（ファイル構造：本体・xref・trailer が1組のファイル。§7.5.6 の増分更新を含まない）、§7.3.10（存在しない参照は null）。
// 根拠3：独立した実装（qpdf）との突き合わせ。
//   - qpdf --check が誤りを見つけない。
//   - qpdf が読む値（暗号を解き、ストリームを展開したもの）とページの並びが、元のファイルと同じ。
//   - qpdf がファイル全体を書き直すときと同じく、trailer から辿れるオブジェクトだけが残る（前の版・参照されない
//     オブジェクト・線形化の情報は残らない）。残っていないことは、見本に埋めた目印の文字列を、qpdf で平文に
//     開いたもの（暗号を解き、展開し、参照されないオブジェクトも残したもの）と生のバイト列の両方から探して確かめる。
//   - 暗号化された文書は、同じ方式・権限・パスワードのまま（qpdf --show-encryption が同じ）。
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PdfDict, PdfDocument, PdfRef, PdfString } from "@pdf-editor/core";
import { MARKERS } from "../lib/pdfgen";
import {
  qpdfCheck,
  qpdfDocument,
  qpdfPlainDump,
  qpdfShowEncryption,
  reachable,
  refsIn,
  type QpdfEntry,
} from "../lib/qpdf";
import { b, hex, rng, type Plain } from "../lib/util";
import { variants, type Variant } from "../lib/variants";

function fixedRandom(seed: number) {
  const r = rng(seed);
  return (n: number) => Uint8Array.from({ length: n }, () => Math.floor(r() * 256));
}

function withTemp<T>(data: Uint8Array, f: (file: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "audit-rewrite-"));
  try {
    const file = join(dir, "out.pdf");
    writeFileSync(file, data);
    return f(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const latin = (u: Uint8Array) => Buffer.from(u).toString("latin1");
const count = (hay: string, needle: string) => hay.split(needle).length - 1;
const KEY = (k: string) => hex(b(k));

/** 比べるときに外す、ストリーム辞書の項目（長さと、qpdf が展開したときに外すフィルタの指定）。 */
function streamDictForCompare(e: Extract<QpdfEntry, { stream: unknown }>): Plain {
  const d = (e.stream.dict as { dict: Record<string, Plain> }).dict;
  const out: Record<string, Plain> = {};
  for (const [k, v] of Object.entries(d)) if (![KEY("Length"), KEY("Filter"), KEY("DecodeParms")].includes(k)) out[k] = v;
  return { dict: out };
}

function entryForCompare(e: QpdfEntry): string {
  if ("value" in e) return JSON.stringify(e.value);
  return JSON.stringify({ dict: streamDictForCompare(e), data: e.stream.decoded ? hex(e.stream.data ?? new Uint8Array(0)) : "（展開できない）" });
}

/** ストリームの辞書の /Type */
function typeOf(e: QpdfEntry): string | null {
  const d = "stream" in e ? e.stream.dict : e.value;
  if (!d || typeof d !== "object" || !("dict" in d)) return null;
  const t = d.dict[KEY("Type")];
  return t && typeof t === "object" && "name" in t ? Buffer.from(t.name, "hex").toString("latin1") : null;
}

interface Expectation {
  /** 書き直しの元（qpdf が読んだもの） */
  source: ReturnType<typeof qpdfDocument>;
  /** 平文の中にあってはならない文字列 */
  absent: string[];
}

/** 書き直したバイト列 out を、元の qpdf の読みと突き合わせる。 */
function checkRewritten(out: Uint8Array, v: Variant, password: string | undefined, exp: Expectation): void {
  withTemp(out, (file) => {
    // qpdf が誤りを見つけない
    const check = qpdfCheck(file, password);
    expect(check.ok, check.output).toBe(true);
    expect(check.output).not.toMatch(/WARNING/);
    expect(check.output).toMatch(/No syntax or stream encoding errors found/);

    const got = qpdfDocument(file, password);

    // 1つの版だけ（§7.5.6 の増分更新を含まない）
    const raw = latin(out);
    expect(count(raw, "startxref"), "startxref の数").toBe(1);
    expect(JSON.stringify(got.trailer)).not.toContain(KEY("Prev"));

    // trailer から辿れるものだけが残る（オブジェクトストリームと xref ストリームの容れ物は除く）
    const containers = [...got.objects].filter(([, e]) => ["ObjStm", "XRef"].includes(typeOf(e) ?? "")).map(([id]) => id);
    const live = reachable(got.objects, got.trailer);
    const extra = [...got.objects.keys()].filter((id) => !live.has(id) && !containers.includes(id));
    expect(extra, "どこからも辿れないオブジェクト").toEqual([]);
    // xref に載らないオブジェクトの本体がファイルに紛れていない
    const headers = [...raw.matchAll(/(?<![0-9])(\d+)[ \t\r\n\f\0]+(\d+)[ \t\r\n\f\0]+obj\b/g)].map((m) => `${Number(m[1])} ${Number(m[2])}`);
    expect(headers.filter((id) => !got.objects.has(id)), "xref に載らないオブジェクトの本体").toEqual([]);
    // 線形化の情報がない（附属書F）
    expect([...got.objects.values()].some((e) => JSON.stringify("stream" in e ? e.stream.dict : e.value).includes(KEY("Linearized")))).toBe(false);

    // 元で辿れたオブジェクトが、同じ番号・同じ値で残る
    const srcLive = reachable(exp.source.objects, exp.source.trailer);
    expect([...live].sort()).toEqual([...srcLive].sort());
    const diffs: string[] = [];
    for (const id of srcLive) {
      const a = exp.source.objects.get(id)!;
      const g = got.objects.get(id);
      if (!g) diffs.push(`${id}: ない`);
      else if (entryForCompare(a) !== entryForCompare(g)) diffs.push(`${id}:\n  元:   ${entryForCompare(a).slice(0, 300)}\n  後:   ${entryForCompare(g).slice(0, 300)}`);
    }
    expect(`${diffs.length} 件の食い違い\n${diffs.slice(0, 5).join("\n")}`).toBe("0 件の食い違い\n");
    // trailer の /Root・/Info は同じものを指す
    for (const k of ["Root", "Info"]) {
      const pick = (t: Plain) => JSON.stringify((t as { dict: Record<string, Plain> }).dict[KEY(k)] ?? null);
      expect(pick(got.trailer), `trailer の /${k}`).toBe(pick(exp.source.trailer));
    }
    // ページの並び
    expect(got.pages).toEqual(exp.source.pages);

    // 暗号化は同じ方式・権限・パスワードのまま
    if (v.user !== undefined) {
      expect(qpdfShowEncryption(file, v.user)).toBe(qpdfShowEncryption(v.file, v.user));
      expect(qpdfShowEncryption(file, v.owner)).toBe(qpdfShowEncryption(v.file, v.owner));
    } else {
      expect(qpdfShowEncryption(file)).toMatch(/File is not encrypted/);
    }

    // 消えるべき文字列が、平文のどこにもない（生のバイト列と、qpdf で平文に開いたもの）
    const dump = latin(qpdfPlainDump(file, password));
    for (const s of exp.absent) {
      expect(raw.includes(s), `生のバイト列に ${s}`).toBe(false);
      expect(dump.includes(s), `平文に開いたものに ${s}`).toBe(false);
    }
  });
}

describe.each(variants().map((v) => [v.name, v] as const))("%s", (_name, v) => {
  const pw = v.user;
  const opts = pw === undefined ? {} : { password: pw };

  it("見本に目印が入っている（突き合わせの前提）", () => {
    const dump = latin(qpdfPlainDump(v.file, pw));
    // qpdf は線形化するとき、--preserve-unreferenced を指定しても参照されないオブジェクトを捨てる
    if (!v.name.includes("線形化")) expect(dump).toContain(MARKERS.orphan);
    expect(dump).toContain(MARKERS.oldSecret);
  });

  it("編集せずに書き直すと、値とページは同じで、参照されないオブジェクトは残らない", () => {
    const source = qpdfDocument(v.file, pw);
    const doc = PdfDocument.load(v.data, opts);
    const out = doc.rewrite({ randomBytes: fixedRandom(11) });
    checkRewritten(out, v, pw, { source, absent: [MARKERS.orphan] });
  });

  it("増分保存で前の版を持つファイルを書き直すと、前の版の値は残らない", () => {
    // 前の版を作る：文書情報から /AuditSecret を除いた新しい版を、増分保存で後ろに足す
    const doc = PdfDocument.load(v.data, opts);
    const infoRef = doc.trailer.get("Info") as PdfRef;
    const info = doc.resolve(infoRef) as PdfDict;
    const next = new PdfDict(new Map([...info.map].filter(([k]) => k !== "AuditSecret")));
    next.map.set("Title", new PdfString(b("rewritten by audit"), false));
    doc.setObject(infoRef, next);
    const incremental = doc.save({ randomBytes: fixedRandom(12) });
    // 前提：増分保存したファイルには、元のバイト列（＝前の版の値）がそのまま残っている
    expect(hex(incremental.subarray(0, v.data.length))).toBe(hex(v.data));

    withTemp(incremental, (incFile) => {
      const source = qpdfDocument(incFile, pw);
      const infoNow = source.objects.get(`${infoRef.num} ${infoRef.gen}`);
      expect(infoNow && "value" in infoNow ? JSON.stringify(infoNow.value) : "").not.toContain(KEY("AuditSecret"));
      const reread = PdfDocument.load(incremental, opts);
      const out = reread.rewrite({ randomBytes: fixedRandom(13) });
      checkRewritten(out, v, pw, { source, absent: [MARKERS.oldSecret, MARKERS.orphan] });
    });
  });

  it("編集してすぐ書き直すと、編集した値で書かれ、編集前の値は残らない", () => {
    const doc = PdfDocument.load(v.data, opts);
    const infoRef = doc.trailer.get("Info") as PdfRef;
    const info = doc.resolve(infoRef) as PdfDict;
    const next = new PdfDict(new Map([...info.map].filter(([k]) => k !== "AuditSecret")));
    next.map.set("Title", new PdfString(b("edited then rewritten"), false));
    doc.setObject(infoRef, next);
    // 期待値：同じ編集を増分保存したものを qpdf が読んだ値（増分保存の正しさは save.test.ts で別に確かめている）
    const incremental = doc.save({ randomBytes: fixedRandom(14) });
    const out = doc.rewrite({ randomBytes: fixedRandom(15) });
    withTemp(incremental, (incFile) => {
      const source = qpdfDocument(incFile, pw);
      checkRewritten(out, v, pw, { source, absent: [MARKERS.oldSecret, MARKERS.orphan] });
      const title = source.objects.get(`${infoRef.num} ${infoRef.gen}`);
      expect(title && "value" in title ? JSON.stringify(title.value) : "").toContain("edited then rewritten");
    });
    // 参照の中身：/Info が指すものに編集後の題名がある
    expect(refsIn(qpdfDocument(v.file, pw).trailer)).toContain(`${infoRef.num} ${infoRef.gen}`);
  });
});
