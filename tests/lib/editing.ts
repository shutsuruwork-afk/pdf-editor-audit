// 直す操作を、画面と同じ公開された入口で行う（@pdf-editor/core の DocumentEditor・PageEditor）。
// 画面は、字を打つ・選んで置き換えるときに PageEditor.edit（段落を組み直す）を呼ぶ。監査もそれを使う。
// ここで決めるのは「どの行の、どの字を、何に変えるか」だけで、期待値は作らない（期待値は docs.ts のモデルと根拠から）。
import {
  DocumentEditor,
  elementText,
  lineText,
  loadPredefined,
  PdfDocument,
  predefinedResources,
  type EditableLine,
  type EditResult,
  type PageEditor,
} from "@pdf-editor/core";

export async function openForEdit(data: Uint8Array, password?: string): Promise<{ doc: PdfDocument; editor: DocumentEditor }> {
  const doc = PdfDocument.load(data, password === undefined ? {} : { password });
  // 定義済みの CMap と文字集合の表は、使う前に読み込む（公開された入口の約束。画面も同じ手順）
  await loadPredefined(predefinedResources(doc));
  return { doc, editor: new DocumentEditor(doc) };
}

/** 行の文字列が text の行（ページにちょうど1つ）。行の終わりの空白は比べない */
export function findLine(page: PageEditor, text: string): number {
  const hits = page.lines.map((l, i) => [i, lineText(l).trimEnd()] as const).filter(([, t]) => t === text);
  if (hits.length !== 1) {
    const all = page.lines.map((l) => JSON.stringify(lineText(l))).join("\n  ");
    throw new Error(`行「${text}」が ${hits.length} 個ある（ページの行:\n  ${all}）`);
  }
  return hits[0]![0];
}

/** 行の文字列の位置 offset に当たる、要素の境目（キャレットの止まる所）の番号 */
export function stopAt(line: EditableLine, offset: number): number {
  let at = 0;
  for (let i = 0; i <= line.elements.length; i++) {
    if (at === offset) return i;
    if (i < line.elements.length) at += elementText(line.elements[i]!).length;
  }
  throw new Error(`行「${lineText(line)}」の ${offset} 文字目は、要素の境目でない`);
}

/**
 * ページ page の、文字列が lineText の行で、find（occurrence 番目）を replacement に変える。find が空なら、
 * at 文字目に replacement を入れる（字を打つのと同じ）。画面と同じく PageEditor.edit を使う。
 */
export function editLine(
  editor: DocumentEditor,
  page: number,
  text: string,
  change: { find: string; replacement: string; occurrence?: number } | { at: number; insert: string },
): EditResult {
  const pe = editor.page(page);
  const index = findLine(pe, text);
  const line = pe.lines[index]!;
  let start: number;
  let end: number;
  let replacement: string;
  if ("at" in change) {
    start = end = change.at;
    replacement = change.insert;
  } else {
    start = -1;
    for (let k = 0; k <= (change.occurrence ?? 0); k++) start = text.indexOf(change.find, start + 1);
    if (start < 0) throw new Error(`「${text}」に「${change.find}」がない`);
    end = start + change.find.length;
    replacement = change.replacement;
  }
  return pe.edit({ line: index, index: stopAt(line, start) }, { line: index, index: stopAt(line, end) }, replacement);
}

/** 編集後のページの行の文字列（読む順） */
export function pageLines(editor: DocumentEditor, page: number): string[] {
  return editor.page(page).lines.map((l) => lineText(l));
}
