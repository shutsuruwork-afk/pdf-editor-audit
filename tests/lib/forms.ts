// 記入欄（AcroForm、§12.7）の監査に使う、監査役の文書と、独立した実装での欄の読み取り。
// 文書は監査役が §12.7 の文法どおりに書く（docs.ts の composeDocument・paragraphOps。字は監査役のフォント F1）。
// 欄の外観（§12.5.5・§12.7.4.3）は、地の色と枠を描き、可変の字の部分を /Tx BMC … EMC に置く（作者のアプリが書く形）。
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { composeDocument, num, paragraphOps, type Doc, type LineSpec } from "./docs";
import { streamObject } from "./pdfwrite";
import { b } from "./util";

export const FORM_W = 420;
export const FORM_H = 300;

export interface TextFieldSpec {
  readonly name: string;
  readonly label: string;
  /** ユーザー空間の [x0, y0, x1, y1] */
  readonly rect: readonly [number, number, number, number];
  /** 寄せ（§12.7.4.3 表 228 の Q：0 左・1 中央・2 右） */
  readonly q: 0 | 1 | 2;
  /** /Ff（§12.7.4.1 表 227・§12.7.5.3 表 232）。1 は ReadOnly */
  readonly ff?: number;
  readonly maxLen?: number;
  /** 初めの値（外観にも描く） */
  readonly value?: string;
}

export const TEXT_FIELDS: readonly TextFieldSpec[] = [
  { name: "name", label: "Name", rect: [110, 236, 330, 256], q: 0 },
  { name: "city", label: "City", rect: [110, 206, 330, 226], q: 1 },
  { name: "amount", label: "Amount", rect: [110, 176, 330, 196], q: 2 },
  { name: "locked", label: "Locked", rect: [110, 146, 330, 166], q: 0, ff: 1, value: "Fixed" },
  { name: "code", label: "Code", rect: [110, 116, 190, 136], q: 0, maxLen: 4 },
];
export const CHECK = { name: "agree", label: "I agree", rect: [110, 80, 124, 94] as const, on: "Yes" };
/** 欄の地の色と枠（外観の、可変の字の外の部分） */
const BG = "0.88 0.92 1";
export const DA = "/F1 10 Tf 0 g";

/** 字の欄の外観（§12.7.4.3）：地と枠、その内に /Tx BMC … EMC。初めの値は左寄せの Td で描く */
function textAppearance(f: TextFieldSpec): string {
  const w = f.rect[2] - f.rect[0];
  const h = f.rect[3] - f.rect[1];
  const text = f.value ? `BT ${DA} 2 ${num((h - 10) / 2 + 2.2)} Td (${f.value}) Tj ET ` : "";
  return `${BG} rg 0 0 ${num(w)} ${num(h)} re f 0 0 0 RG 1 w 0.5 0.5 ${num(w - 1)} ${num(h - 1)} re S /Tx BMC q 1 1 ${num(w - 2)} ${num(h - 2)} re W n ${text}Q EMC\n`;
}

/** 記入欄の文書：1ページに、字の欄5つ（左・中央・右寄せ、読み取り専用、字数の上限）とチェックの欄1つ、見出しと説明の字・線 */
export function formDocument(): Doc {
  const lines: LineSpec[] = [];
  const head: LineSpec = { key: "head", page: 0, runs: [{ font: "F2", text: "Application for a reading room card" }], size: 14, align: "left", ax: 36, y: 272, frame: [36, FORM_W - 36] };
  lines.push(head);
  const labels = [...TEXT_FIELDS.map((f) => [f.label, f.rect] as const), [CHECK.label, CHECK.rect] as const].map(
    ([t, r], i): LineSpec => ({ key: `label-${i}`, page: 0, runs: [{ font: "F1", text: t }], size: 10, align: "left", ax: 36, y: r[1] + 6, frame: [36, 104] }),
  );
  lines.push(...labels);
  const note: LineSpec = { key: "note", page: 0, runs: [{ font: "F1", text: "Return the form to the front desk. Cards are issued within two days." }], size: 9, align: "left", ax: 36, y: 40, frame: [36, FORM_W - 36] };
  lines.push(note);
  const ops = [paragraphOps([head], "Tm", 0), `0.5 w 0 0 0 RG 36 264 m ${FORM_W - 36} 264 l S`, ...labels.map((l) => paragraphOps([l], "Tm", 0)), paragraphOps([note], "Tm", 0)];
  return composeDocument([{ width: FORM_W, height: FORM_H, ops }], lines, ({ alloc, set, fonts, pages }) => {
    const dr = `/DR << /Font << /F1 ${fonts.F1} 0 R >> >>`;
    const res = `/Resources << /Font << /F1 ${fonts.F1} 0 R >> >>`;
    const widgets: number[] = [];
    for (const f of TEXT_FIELDS) {
      const n = alloc();
      const ap = alloc();
      const [x0, y0, x1, y1] = f.rect;
      set(ap, streamObject(`/Type /XObject /Subtype /Form /BBox [0 0 ${num(x1 - x0)} ${num(y1 - y0)}] ${res}`, b(textAppearance(f))));
      const extra = `${f.ff ? ` /Ff ${f.ff}` : ""}${f.maxLen ? ` /MaxLen ${f.maxLen}` : ""}`;
      set(n, [`<< /Type /Annot /Subtype /Widget /FT /Tx /T (${f.name}) /Rect [${f.rect.map(num).join(" ")}] /F 4 /P ${pages[0]} 0 R /DA (${DA}) /Q ${f.q} /V (${f.value ?? ""})${extra} /MK << /BC [0 0 0] /BG [${BG}] >> /AP << /N ${ap} 0 R >> >>`]);
      widgets.push(n);
    }
    // チェックの欄（§12.7.5.2.3）：外観は状態ごと（/Yes・/Off）。印は線で描く（字に頼らない）
    const n = alloc();
    const yes = alloc();
    const off = alloc();
    const [x0, y0, x1, y1] = CHECK.rect;
    const [w, h] = [x1 - x0, y1 - y0];
    const box = `1 1 1 rg 0 0 ${w} ${h} re f 0 0 0 RG 1 w 0.5 0.5 ${w - 1} ${h - 1} re S`;
    set(off, streamObject(`/Type /XObject /Subtype /Form /BBox [0 0 ${w} ${h}]`, b(`${box}\n`)));
    set(yes, streamObject(`/Type /XObject /Subtype /Form /BBox [0 0 ${w} ${h}]`, b(`${box} 1.5 w 3 7 m 6 3.5 l 11 11 l S\n`)));
    set(n, [`<< /Type /Annot /Subtype /Widget /FT /Btn /T (${CHECK.name}) /Rect [${CHECK.rect.join(" ")}] /F 4 /P ${pages[0]} 0 R /V /Off /AS /Off /MK << /BC [0 0 0] >> /AP << /N << /${CHECK.on} ${yes} 0 R /Off ${off} 0 R >> >> >>`]);
    widgets.push(n);
    const refs = widgets.map((r) => `${r} 0 R`).join(" ");
    return { catalog: `/AcroForm << /Fields [${refs}] ${dr} /DA (${DA}) >>`, page: [`/Annots [${refs}]`] };
  });
}

export interface FieldRead {
  readonly name: string;
  /** 値：字の欄は文字列、チェックは状態の名前（/ なし） */
  readonly value: string | null;
  /** 外観の状態（/AS、/ なし）。なければ null */
  readonly state: string | null;
}

/** qpdf の JSON（acroform）で読む欄の値と外観の状態 */
export function qpdfFields(file: string): FieldRead[] {
  const json = JSON.parse(execFileSync("qpdf", ["--json=2", "--json-key=acroform", file], { encoding: "utf8", maxBuffer: 64 << 20 })) as {
    acroform: { fields: { fullname: string; value: unknown; annotation?: { appearancestate?: unknown } }[] };
  };
  const str = (v: unknown): string | null => (typeof v !== "string" ? null : v.startsWith("u:") ? v.slice(2) : v.startsWith("/") ? v.slice(1) : v);
  return json.acroform.fields.map((f) => ({ name: f.fullname, value: str(f.value), state: str(f.annotation?.appearancestate) || null }));
}

/** pdf.js の注釈の読み取り（getAnnotations の fieldValue）で読む欄の値（チェックは状態の名前か Off） */
export function pdfjsFields(file: string): Record<string, string | null> {
  const script = fileURLToPath(new URL("./render/pdfjs-fields.mjs", import.meta.url));
  return JSON.parse(execFileSync(process.execPath, [script, file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) as Record<string, string | null>;
}

/** MuPDF（mutool run）で読む、1ページ目の欄の値 */
export function mupdfFields(file: string): Record<string, string | null> {
  const script = fileURLToPath(new URL("./render/fields.js", import.meta.url));
  return JSON.parse(execFileSync("mutool", ["run", script, file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) as Record<string, string | null>;
}
