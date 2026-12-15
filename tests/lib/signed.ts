// 署名した PDF を自分で作る（§12.8）と、その署名を独立した実装（OpenSSL の CMS・poppler の pdfsig）で確かめる道具。
// 署名は OpenSSL で作る：その場で作った自己署名の鍵で、/ByteRange のバイト列に CMS の分離署名（adbe.pkcs7.detached、
// §12.8.3.3）をかける。鍵はテストのたびに作るのでバイト列は毎回違うが、確かめる結果（合う・合わない・追記）は同じ。
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writePdf, streamObject, type Part } from "./pdfwrite";
import { b } from "./util";

const latin1 = (u: Uint8Array) => Buffer.from(u).toString("latin1");

export interface Signer {
  dir: string;
  sign(content: Uint8Array): Uint8Array;
}

/** 自己署名の鍵と証明書を作る（RSA 2048、SHA-256） */
export function makeSigner(): Signer {
  const dir = mkdtempSync(join(tmpdir(), "audit-sign-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-subj", "/CN=pdf-editor-audit", "-days", "3650"], { stdio: "ignore" });
  let n = 0;
  return {
    dir,
    sign(content) {
      const i = n++;
      writeFileSync(join(dir, `c${i}.bin`), content);
      execFileSync("openssl", ["cms", "-sign", "-binary", "-md", "sha256", "-in", join(dir, `c${i}.bin`), "-signer", join(dir, "cert.pem"), "-inkey", join(dir, "key.pem"), "-outform", "DER", "-out", join(dir, `s${i}.der`)], { stdio: "ignore" });
      return new Uint8Array(readFileSync(join(dir, `s${i}.der`)));
    },
  };
}

export interface SignedOptions {
  /** 作成者の署名（§12.8.2.2 DocMDP）にする：/TransformParams の /P（"omit" は /P を書かない） */
  docMdp?: 1 | 2 | 3 | "omit";
  /** 署名欄に値（署名辞書）を入れない：署名する前の欄だけ（§12.7.5.5） */
  unsigned?: boolean;
}

const PLACEHOLDER = 8192; // /Contents の16進の桁の数（4096 バイト）

/** 1ページの PDF に署名欄を置き、署名する。/ByteRange は /Contents の値（< と > を含む）だけを除くファイル全体 */
export function signedPdf(signer: Signer, o: SignedOptions = {}): Uint8Array {
  const reference =
    o.docMdp === undefined
      ? ""
      : ` /Reference [<< /Type /SigRef /TransformMethod /DocMDP /TransformParams << /Type /TransformParams /V /1.2${o.docMdp === "omit" ? "" : ` /P ${o.docMdp}`} >> >>]`;
  const objects: Part[][] = [
    [`<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /SigFlags 3 >>${o.docMdp !== undefined ? " /Perms << /DocMDP 5 0 R >>" : ""} >>`],
    ["<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    ["<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> /Annots [4 0 R] >>"],
    [`<< /Type /Annot /Subtype /Widget /FT /Sig /T (Signature1)${o.unsigned ? "" : " /V 5 0 R"} /Rect [0 0 0 0] /F 132 /P 3 0 R >>`],
    [
      `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /M (D:20261216000000Z)${reference} /ByteRange [0 ########## ########## ##########] /Contents <${"0".repeat(PLACEHOLDER)}> >>`,
    ],
    streamObject("", "BT /F1 18 Tf 20 40 Td (Signed by the auditor) Tj ET"),
    ["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
  ];
  const pdf = writePdf(objects);
  if (o.unsigned) return pdf;
  const text = latin1(pdf);
  const lt = text.indexOf("/Contents <") + "/Contents ".length;
  const gt = text.indexOf(">", lt);
  const range = [0, lt, gt + 1, pdf.length - (gt + 1)];
  const at = text.indexOf("##########");
  const filled = range.slice(1).map((n) => String(n).padEnd(10, " ")).join(" ");
  pdf.set(b(filled), at);
  const content = signedBytes(pdf, range);
  const der = signer.sign(content);
  const hex = Buffer.from(der).toString("hex").toUpperCase();
  if (hex.length > PLACEHOLDER) throw Error("署名が /Contents の場所に入らない");
  pdf.set(b(hex), lt + 1);
  return pdf;
}

/** /ByteRange が指すバイト列 */
export function signedBytes(pdf: Uint8Array, range: number[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (let i = 0; i + 1 < range.length; i += 2) parts.push(pdf.subarray(range[i]!, range[i]! + range[i + 1]!));
  return Buffer.concat(parts);
}

/** 書き足し（§7.5.6）：情報辞書を1つ足した版を後ろに付ける。署名した版のバイト列はそのまま */
export function appendRevision(pdf: Uint8Array, size: number): Uint8Array {
  const text = latin1(pdf);
  const prev = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(text)![1]);
  const obj = `${size} 0 obj\n<< /Producer (pdf-editor-audit) >>\nendobj\n`;
  const at = pdf.length;
  const xref = at + obj.length;
  const tail = `${obj}xref\n0 1\n0000000000 65535 f \n${size} 1\n${String(at).padStart(10, "0")} 00000 n \ntrailer\n<< /Size ${size + 1} /Root 1 0 R /Info ${size} 0 R /Prev ${prev} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.concat([pdf, b(tail)]);
}

/** 署名した範囲の中の1バイトを替える（文字列の中の1字を大文字に。長さは変わらない） */
export function tamper(pdf: Uint8Array): Uint8Array {
  const out = new Uint8Array(pdf);
  const at = latin1(out).indexOf("(Signed by the auditor)") + "(Signed by the ".length;
  out[at] = "A".charCodeAt(0);
  return out;
}

export interface Found {
  range: number[];
  /** 除いた所がちょうど /Contents の値（< 16進 >）か */
  exact: boolean;
  /** /Contents の値（DER。後ろの 0 の詰め物を除く）。exact でなければ null */
  der: Uint8Array | null;
}

/** ファイルの中の /ByteRange（圧縮していない署名辞書のもの）を、書いてあるバイト列から読む */
export function findSignatures(pdf: Uint8Array): Found[] {
  const text = latin1(pdf);
  const out: Found[] = [];
  for (const m of text.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)) {
    const range = m.slice(1, 5).map(Number);
    const gap = text.slice(range[0]! + range[1]!, range[2]!);
    const exact = range[0] === 0 && /^<[0-9A-Fa-f\s]*>$/.test(gap);
    let der: Uint8Array | null = null;
    if (exact) {
      const hex = gap.slice(1, -1).replace(/\s/g, "");
      const all = Buffer.from(hex.length % 2 ? hex + "0" : hex, "hex");
      der = all[0] === 0x30 ? all.subarray(0, derLength(all)) : null;
    }
    out.push({ range, exact, der });
  }
  return out;
}

function derLength(u: Uint8Array): number {
  const first = u[1]!;
  if (first < 0x80) return 2 + first;
  const n = first & 0x7f;
  if (n === 0) return u.length; // 不定長（BER）：そのまま渡す
  let len = 0;
  for (let i = 0; i < n; i++) len = len * 256 + u[2 + i]!;
  return 2 + n + len;
}

/** OpenSSL の CMS で、分離署名が中身（signed）に合うか（中身の要約・署名の計算。証明書の信頼は見ない） */
export function opensslVerifies(der: Uint8Array, signed: Uint8Array): boolean {
  const dir = mkdtempSync(join(tmpdir(), "audit-verify-"));
  writeFileSync(join(dir, "s.der"), der);
  writeFileSync(join(dir, "c.bin"), signed);
  const r = spawnSync("openssl", ["cms", "-verify", "-binary", "-inform", "DER", "-in", join(dir, "s.der"), "-content", join(dir, "c.bin"), "-noverify", "-purpose", "any", "-out", "/dev/null"], { encoding: "utf8" });
  return r.status === 0;
}

/** poppler の pdfsig（証明書の信頼は見ない）の、署名ごとの「Signature Validation」と「Total document signed」 */
export function pdfsig(file: string): { valid: string; total: boolean | null }[] {
  const r = spawnSync("pdfsig", ["-nocert", file], { encoding: "utf8" });
  const out: { valid: string; total: boolean | null }[] = [];
  for (const block of r.stdout.split(/^Signature #\d+:/m).slice(1)) {
    const valid = /Signature Validation:\s*(.+)/.exec(block)?.[1]?.trim() ?? "";
    const total = /Total document signed/.test(block) ? true : /Not total document signed/.test(block) ? false : null;
    out.push({ valid, total });
  }
  return out;
}
