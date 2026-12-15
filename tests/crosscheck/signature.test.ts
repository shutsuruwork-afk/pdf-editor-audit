// 署名・時刻印があるか（isSigned）、作成者の署名で認めた変更の段階（docMdpLevel）、署名が署名したときのままか
// （checkSignatures）を、§12.8 どおりに作った文書と、実在の PDF で確かめる。
// 根拠1：§12.7.5.5（署名欄の /V が署名辞書。値のない欄は、まだ署名されていない）、§12.8.1（/ByteRange は要約を計算する
//        範囲。署名の値（/Contents）だけを除く。署名のあとの変更は、書き足し（§7.5.6）で後ろに付く）、§12.8.2.2
//        （DocMDP の /P：1 変更不可・2 フォームの記入と署名・3 それに注釈。/P がなければ 2）、§12.8.3.3（CMS の分離署名）。
// 根拠3：OpenSSL の CMS（`openssl cms -verify`：署名した範囲のバイト列の要約と署名の計算が合うか。証明書の信頼は見ない）と、
//        poppler の pdfsig（「Signature Validation」と「Total document signed」）。
// 根拠4：pdf.js のテスト用 PDF のうち、署名辞書が圧縮されずに1つだけあるもの。
// 公開された入口の約束（SignatureState）：intact＝署名した範囲がファイルの終わりまでで中身も合う、added＝署名した版は合うが
// あとに書き足しがある、broken＝範囲か中身が合わない（署名のあとで書き換えられた）、unchecked＝確かめられない形式。
// 監査は、確かめられないこと（unchecked）を咎めない。咎めるのは、独立した実装が合うと言う署名を「書き換えられた」と言うことと、
// 合わないと言う署名を「署名したまま」と言うこと。
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { PdfDocument, checkSignatures, docMdpLevel, isSigned } from "@pdf-editor/core";
import { CORPUS, corpusFiles, passwordOf } from "../lib/corpus";
import { appendRevision, findSignatures, makeSigner, opensslVerifies, pdfsig, signedBytes, signedPdf, tamper, type Signer } from "../lib/signed";
import { PENDING, runs } from "../requirements/known";

const states = (u: Uint8Array) => checkSignatures(PdfDocument.load(u)).map((c) => `${c.state}${c.timestamp ? "（時刻印）" : ""}`);

// 既知の不一致だけを回す実行（AUDIT_PENDING=1）では、作った文書の検査は回さない
describe.skipIf(PENDING)("§12.8 署名：監査役が作った文書", () => {
  let signer: Signer;
  let dir: string;
  const file = (name: string, u: Uint8Array) => {
    const f = join(dir, `${name}.pdf`);
    writeFileSync(f, u);
    return f;
  };
  beforeAll(() => {
    signer = makeSigner();
    dir = mkdtempSync(join(tmpdir(), "audit-signed-"));
  });

  it("署名して何も足していない：署名したまま（intact）", () => {
    const u = signedPdf(signer);
    const [s] = findSignatures(u);
    expect(s!.exact).toBe(true);
    expect(opensslVerifies(s!.der!, signedBytes(u, s!.range)), "OpenSSL").toBe(true);
    expect(pdfsig(file("intact", u)), "pdfsig").toEqual([{ valid: "Signature is Valid.", total: true }]);
    const d = PdfDocument.load(u);
    expect(isSigned(d)).toBe(true);
    expect(docMdpLevel(d)).toBeNull();
    expect(states(u)).toEqual(["intact"]);
  });

  it("署名のあとに書き足した（§7.5.6）：署名した版は合い、あとに追記がある（added）", () => {
    const u = appendRevision(signedPdf(signer), 8);
    const [s] = findSignatures(u);
    expect(opensslVerifies(s!.der!, signedBytes(u, s!.range)), "OpenSSL").toBe(true);
    expect(pdfsig(file("added", u)), "pdfsig").toEqual([{ valid: "Signature is Valid.", total: false }]);
    expect(spawnSync("qpdf", ["--check", file("added-check", u)]).status, "qpdf --check").toBe(0);
    expect(states(u)).toEqual(["added"]);
  });

  it("署名した範囲の1バイトを書き換えた：合わない（broken）", () => {
    const u = tamper(signedPdf(signer));
    const [s] = findSignatures(u);
    expect(opensslVerifies(s!.der!, signedBytes(u, s!.range)), "OpenSSL").toBe(false);
    expect(pdfsig(file("broken", u))[0]!.valid, "pdfsig").toMatch(/Digest Mismatch/);
    expect(isSigned(PdfDocument.load(u))).toBe(true);
    expect(states(u)).toEqual(["broken"]);
  });

  it("書き換えたうえで書き足した：合わない（broken）", () => {
    const u = appendRevision(tamper(signedPdf(signer)), 8);
    const [s] = findSignatures(u);
    expect(opensslVerifies(s!.der!, signedBytes(u, s!.range)), "OpenSSL").toBe(false);
    expect(states(u)).toEqual(["broken"]);
  });

  for (const [p, level] of [[1, 1], [2, 2], [3, 3], ["omit", 2]] as const) {
    it(`作成者の署名（§12.8.2.2 DocMDP、/P ${p === "omit" ? "なし" : p}）：段階 ${level}`, () => {
      const u = signedPdf(signer, { docMdp: p });
      expect(pdfsig(file(`mdp-${p}`, u))[0], "pdfsig").toEqual({ valid: "Signature is Valid.", total: true });
      const d = PdfDocument.load(u);
      expect(isSigned(d)).toBe(true);
      expect(docMdpLevel(d)).toBe(level);
      expect(states(u)).toEqual(["intact"]);
    });
  }

  it("署名欄だけで値がない（§12.7.5.5）：署名ではない", () => {
    const u = signedPdf(signer, { unsigned: true });
    expect(pdfsig(file("unsigned", u)).every((s) => s.valid !== "Signature is Valid."), "pdfsig").toBe(true);
    const d = PdfDocument.load(u);
    expect(isSigned(d)).toBe(false);
    expect(checkSignatures(d)).toEqual([]);
  });
});

/**
 * 実在の PDF の署名の判定。署名辞書が圧縮されずに1つだけあり、監査対象も署名を1つだけ数えるもので見る。
 * OpenSSL で確かめられないもの（対応しない形式・壊れた CMS）は見ない。
 */
function judge(file: string): { key: string; expected: string[]; got: string; why: string } | null {
  const u = new Uint8Array(readFileSync(join(CORPUS, "test", "pdfs", file)));
  const found = findSignatures(u);
  if (found.length !== 1) return null;
  const s = found[0]!;
  let got: string[];
  try {
    const password = passwordOf(file);
    got = checkSignatures(PdfDocument.load(u, password === undefined ? {} : { password })).filter((c) => !c.timestamp).map((c) => c.state);
  } catch {
    return null;
  }
  if (got.length !== 1) return null;
  const key = `署名:${file}`;
  const end = s.range[s.range.length - 2]! + s.range[s.range.length - 1]!;
  if (!s.exact) return { key, expected: ["broken", "unchecked"], got: got[0]!, why: "/ByteRange が除くのが /Contents の値（< と > を含む）ちょうどではない" };
  if (!s.der) return null;
  const v = verify(s.der, signedBytes(u, s.range));
  if (v === "valid") return end === u.length
    ? { key, expected: ["intact", "unchecked"], got: got[0]!, why: "OpenSSL で合い、範囲はファイルの終わりまで" }
    : { key, expected: ["added", "unchecked"], got: got[0]!, why: "OpenSSL で合い、範囲のあとに書き足しがある" };
  if (v === "content") return { key, expected: ["broken", "unchecked"], got: got[0]!, why: "OpenSSL で中身の要約が合わない" };
  return null;
}

/** OpenSSL の判定：合う・中身の要約が合わない（CMS_SignerInfo_verify_content）・それ以外（確かめられない） */
function verify(der: Uint8Array, signed: Uint8Array): "valid" | "content" | "other" {
  if (opensslVerifies(der, signed)) return "valid";
  const dir = mkdtempSync(join(tmpdir(), "audit-verify-"));
  writeFileSync(join(dir, "s.der"), der);
  writeFileSync(join(dir, "c.bin"), signed);
  const r = spawnSync("openssl", ["cms", "-verify", "-binary", "-inform", "DER", "-in", join(dir, "s.der"), "-content", join(dir, "c.bin"), "-noverify", "-purpose", "any", "-out", "/dev/null"], { encoding: "utf8" });
  return /CMS_SignerInfo_verify_content:verification failure/.test(r.stderr) ? "content" : "other";
}

describe("§12.8 署名：実在の PDF（pdf.js のテスト用）", () => {
  const judged = corpusFiles()
    .filter((f) => readFileSync(join(CORPUS, "test", "pdfs", f)).includes("/ByteRange"))
    .map((f) => judge(f))
    .filter((j): j is NonNullable<ReturnType<typeof judge>> => j !== null);

  it.skipIf(PENDING)("見る署名がある", () => {
    expect(judged.length).toBeGreaterThanOrEqual(3);
  });
  for (const j of judged) {
    it.runIf(runs(j.key))(`${j.key}（${j.why}）`, () => {
      expect(j.expected, `監査対象は ${j.got}`).toContain(j.got);
    });
  }
});
