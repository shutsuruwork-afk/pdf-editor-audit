// 既知の不一致：監査で見つけ、pdf-editor に audit の issue で知らせたもの（場面の名前 → issue）。
// gate（run.sh）では回さない。AUDIT_PENDING=1 のときは、これだけを回す（監査役が毎日回し、直ったら、ここから外して
// gate に戻す）。期待値を緩めたのではなく、gate を止めないために分けている。
export const KNOWN: ReadonlyMap<string, string> = new Map([
  // 右寄せの行を長くすると、行が分かれる（寄せが左になり、次の行の字と混ざる）
  ["右寄せの日付の初めに1字", "pdf-editor#2"],
  ["右寄せの番号の終わりに1字", "pdf-editor#2"],
  ["和文の右寄せの日付の日に1字", "pdf-editor#2"],
  // 2段組みの左の段の終わりを直すと、右の段（別の書体の別の文章）の字が流れ込み、右の段が組み直される
  ["2段組みの左の段の終わりの語を消す（右の段は別の書体の別の文章）", "pdf-editor#3"],
  // 段落の行に字を打って消すと、行の命令が分かれて書き直され、pdf.js（Firefox）の描画で 9 画素変わる
  ["打って消す:which words were typed later. Spacing, weight and colour:pdf.js（Firefox）", "pdf-editor#4"],
]);

/** 既知の不一致だけを回す実行か（AUDIT_PENDING=1） */
export const PENDING = process.env.AUDIT_PENDING === "1";

/** この場面を、今回の実行で回すか：gate では既知の不一致を除き、AUDIT_PENDING=1 では既知の不一致だけ */
export const runs = (key: string): boolean => (KNOWN.has(key) ? PENDING : !PENDING);
