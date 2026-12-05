// 利用者の権限（§7.6.4.2 表 22 の /P）。ビット4は「注釈・フォームの欄・ページの組み立て以外の、内容の変更」。
// 根拠1：§7.6.4.1（所有者パスワードで開いた文書は、すべての操作が許される）、§7.6.4.2 表 22。
// 根拠3：qpdf --show-encryption が読んだ権限（"modify other"）と、qpdf が判定したパスワードの種類
//        （"Supplied password is owner/user password"）に合わせる。
import { describe, expect, it } from "vitest";
import { PdfDocument } from "@pdf-editor/core";
import { qpdfShowEncryption } from "../lib/qpdf";
import { qpdfVariant, variants, type Variant } from "../lib/variants";

/** [名前, qpdf の引数, user, owner] */
const RESTRICTED: [string, string[], string, string][] = [
  ["RC4 40bit（R2）変更不可", ["--allow-weak-crypto", "--encrypt", "u", "o", "40", "--modify=n", "--"], "u", "o"],
  ["RC4 128bit（R3）注釈だけ可", ["--allow-weak-crypto", "--encrypt", "u", "o", "128", "--use-aes=n", "--modify=annotate", "--"], "u", "o"],
  ["AES-128（R4）フォームだけ可", ["--encrypt", "u", "o", "128", "--use-aes=y", "--modify=form", "--"], "u", "o"],
  ["AES-256（R6）組み立てだけ可", ["--encrypt", "u", "o", "256", "--modify=assembly", "--"], "u", "o"],
  ["AES-256（R6）変更不可", ["--encrypt", "u", "o", "256", "--modify=none", "--"], "u", "o"],
  ["AES-256（R6）すべて可", ["--encrypt", "u", "o", "256", "--modify=all", "--"], "u", "o"],
  ["AES-256（R6）空の user パスワードで変更不可", ["--encrypt", "", "o", "256", "--modify=none", "--"], "", "o"],
  ["AES-256（R5）変更不可", ["--allow-weak-crypto", "--encrypt", "u", "o", "256", "--force-R5", "--modify=none", "--"], "u", "o"],
];

function expected(v: Variant, password: string): boolean {
  const out = qpdfShowEncryption(v.file, password);
  if (/Supplied password is owner password/.test(out)) return true; // §7.6.4.1
  expect(out).toMatch(/Supplied password is user password/);
  const m = /modify other: (allowed|not allowed)/.exec(out);
  expect(m, out).not.toBeNull();
  return m![1] === "allowed";
}

describe("暗号化していない文書は変えてよい", () => {
  it("見本（暗号化なし）", () => {
    expect(PdfDocument.load(variants()[0]!.data).mayModify).toBe(true);
  });
});

describe.each(RESTRICTED.map(([name, args, user, owner]) => [name, args, user, owner] as const))("%s", (name, args, user, owner) => {
  const v = qpdfVariant(name, args, user, owner);

  it("user パスワードで開くと、/P のビット4のとおり", () => {
    const doc = PdfDocument.load(v.data, { password: user });
    expect(doc.needsPassword).toBe(false);
    expect(doc.mayModify).toBe(expected(v, user));
  });

  it("owner パスワードで開くと、変えてよい", () => {
    const doc = PdfDocument.load(v.data, { password: owner });
    expect(doc.needsPassword).toBe(false);
    expect(expected(v, owner)).toBe(true);
    expect(doc.mayModify).toBe(true);
  });

  it("あとから unlock しても同じ", () => {
    const doc = PdfDocument.load(v.data);
    if (user !== "") {
      expect(doc.unlock(user)).toBe(true);
      expect(doc.mayModify).toBe(expected(v, user));
    }
    const doc2 = PdfDocument.load(v.data);
    expect(doc2.unlock(owner)).toBe(true);
    expect(doc2.mayModify).toBe(true);
  });
});
