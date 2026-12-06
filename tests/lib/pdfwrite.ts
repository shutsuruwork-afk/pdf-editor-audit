// 監査用の小さなPDFの書き出し（オブジェクトの本体を並べると、xref 表と trailer を付けて1つのファイルにする）。
import { b } from "./util";

export type Part = string | Uint8Array;

/** objects[i] がオブジェクト i+1 の本体（"1 0 obj" と "endobj" の間）。/Root は 1 0 R。 */
export function writePdf(objects: Part[][], version = "1.7", trailerExtra = ""): Uint8Array {
  const chunks: Uint8Array[] = [];
  let len = 0;
  const push = (x: Part) => {
    const u = typeof x === "string" ? b(x) : x;
    chunks.push(u);
    len += u.length;
  };
  push(`%PDF-${version}\n%\xe2\xe3\xcf\xd3\n`);
  const offsets: number[] = [];
  objects.forEach((parts, i) => {
    offsets.push(len);
    push(`${i + 1} 0 obj\n`);
    parts.forEach(push);
    push("\nendobj\n");
  });
  const xref = len;
  const size = objects.length + 1;
  push(`xref\n0 ${size}\n0000000000 65535 f \n`);
  for (const o of offsets) push(`${String(o).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${size} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** ストリームのオブジェクトの本体 */
export function streamObject(dict: string, data: Part): Part[] {
  const raw = typeof data === "string" ? b(data) : data;
  return [`<< ${dict} /Length ${raw.length} >>\nstream\n`, raw, "\nendstream"];
}
