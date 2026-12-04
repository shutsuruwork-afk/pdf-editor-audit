// 見本のPDFを qpdf（独立した実装）で書き換え、いろいろな形のファイルを作る。
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSample } from "./pdfgen";
import { runQpdf } from "./qpdf";

export interface Variant {
  name: string;
  file: string;
  data: Uint8Array;
  /** 開くパスワード（user）。undefined なら暗号化なし */
  user?: string;
  owner?: string;
}

const FIXED = ["--static-id", "--static-aes-iv"];

/** [名前, qpdf の引数, user, owner] */
const RECIPES: [string, string[], string?, string?][] = [
  ["自作（xref 表）", []],
  ["qpdf で書き直し", ["--object-streams=disable"]],
  ["オブジェクトストリーム＋xref ストリーム（§7.5.7・§7.5.8）", ["--object-streams=generate"]],
  ["線形化（附属書F）", ["--linearize"]],
  ["線形化＋オブジェクトストリーム", ["--linearize", "--object-streams=generate"]],
  ["RC4 40bit（R2）", ["--allow-weak-crypto", "--encrypt", "u", "o", "40", "--"], "u", "o"],
  ["RC4 128bit（R3）", ["--allow-weak-crypto", "--encrypt", "u", "o", "128", "--use-aes=n", "--"], "u", "o"],
  ["AES-128（R4）", ["--encrypt", "u", "o", "128", "--use-aes=y", "--"], "u", "o"],
  ["AES-128（R4）メタデータ平文", ["--encrypt", "u", "o", "128", "--use-aes=y", "--cleartext-metadata", "--"], "u", "o"],
  ["AES-256（R5）", ["--allow-weak-crypto", "--encrypt", "u", "o", "256", "--force-R5", "--"], "u", "o"],
  ["AES-256（R6）", ["--encrypt", "u", "o", "256", "--"], "u", "o"],
  ["AES-256（R6）＋オブジェクトストリーム", ["--object-streams=generate", "--encrypt", "u", "o", "256", "--"], "u", "o"],
  ["AES-256（R6）空の user パスワード", ["--encrypt", "", "o", "256", "--"], "", "o"],
  ["AES-256（R6）非ASCIIのパスワード", ["--encrypt", "pässwörd", "所有者", "256", "--"], "pässwörd", "所有者"],
];

let cache: Variant[] | null = null;

export function variants(): Variant[] {
  if (cache) return cache;
  const dir = mkdtempSync(join(tmpdir(), "audit-variants-"));
  const seed = join(dir, "seed.pdf");
  writeFileSync(seed, buildSample());
  cache = RECIPES.map(([name, args, user, owner], i) => {
    const file = i === 0 ? seed : join(dir, `v${i}.pdf`);
    if (i > 0) runQpdf([...FIXED, ...args, seed, file]);
    return { name, file, data: new Uint8Array(readFileSync(file)), user, owner };
  });
  return cache;
}
