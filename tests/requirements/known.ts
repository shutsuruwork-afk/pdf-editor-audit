// 既知の不一致：監査で見つけ、pdf-editor に audit の issue で知らせたもの（場面の名前 → issue）と、条件4の時間の
// 項目のうち、間合いが狭くて gate に入れると結果が揺らぐもの（→ "間合い"。gate の管理なので issue は立てない）。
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
  // 条件4（tests/comfort）。GitHub の機械のどれかで予算を超えたもの（要件の不一致。pdf-editor#5 で知らせた）。
  // 2026-12-08：画面を利用者に届く形（本番の React）で組んで、6台（CPU 4種類）で測り直した（pdf-editor 73034c4）。
  // それまでの数字は開発用の形の画面のもので、ほかの18項目は、どの機械でも予算の6割以下だったので gate に戻した。
  ["快適:手紙（監査役の文書の1ページ）:4-1 打つ", "pdf-editor#5"],
  ["快適:細かい字のページ（3段組み・6pt・1万3千字）:4-1 打つ", "pdf-editor#5"],
  ["快適:図形の多いページ（升目8千・線分1万）:4-1 打つ", "pdf-editor#5"],
  // 条件4で、どの機械でも予算の内だが、予算の6割を超え、遅い機械では結果が揺らぐもの。要件の不一致ではなく、
  // gate の管理（監査役が決めること）なので issue は立てない。どの機械でも6割以下になったら gate に戻す：
  ["快適:手紙（監査役の文書の1ページ）:4-2 字を打つ", "間合い"],
  ["快適:細かい字のページ（3段組み・6pt・1万3千字）:4-2 字を打つ", "間合い"],
  ["快適:200ページの本:4-1 打つ", "間合い"],
]);

/** 既知の不一致だけを回す実行か（AUDIT_PENDING=1） */
export const PENDING = process.env.AUDIT_PENDING === "1";

/** この場面を、今回の実行で回すか：gate では既知の不一致を除き、AUDIT_PENDING=1 では既知の不一致だけ */
export const runs = (key: string): boolean => (KNOWN.has(key) ? PENDING : !PENDING);
