// 既知の不一致：監査で見つけ、pdf-editor に audit の issue で知らせたもの（場面の名前 → issue）と、条件4の時間の
// 項目のうち、間合いが狭くて gate に入れると結果が揺らぐもの（→ "間合い"。gate の管理なので issue は立てない）。
// gate（run.sh）では回さない。AUDIT_PENDING=1 のときは、これだけを回す（監査役が毎日回し、直ったら、ここから外して
// gate に戻す）。期待値を緩めたのではなく、gate を止めないために分けている。
export const KNOWN: ReadonlyMap<string, string> = new Map([
  // pdf-editor#2（右寄せの行を長くすると行が分かれる）の3場面は、50f589d で直り、2026-12-09 に gate に戻した
  // pdf-editor#3（2段組みの左の段の終わりを直すと、右の段の字が流れ込む）は、29ff67f で直り、2026-12-09 に gate に戻した
  // pdf-editor#4（打って消すと pdf.js で 9 画素変わる）は、d0331c0（#18 の直し）で直り、2026-12-09 に gate に戻した
  // 条件4（tests/comfort）。GitHub の機械のどれかで予算を超えたもの（要件の不一致。issue で知らせる）。
  // 2026-12-08：pdf-editor#5 の3項目（4-1 打つ：手紙・細かい字・図形）は、13f702a で、GitHub の機械2種類（各5回）の
  // どれでも予算の6割以下（最大 50ms）になったので gate に戻した。
  // 条件4で、どの機械でも予算の内だが、予算の6割を超え、遅い機械では結果が揺らぐもの。要件の不一致ではなく、
  // gate の管理（監査役が決めること）なので issue は立てない。どの機械でも6割以下になったら gate に戻す：
  // 2026-12-10：手紙の 4-2 字を打つ・200ページの本の 4-1 打つは、d55e7be で、GitHub の機械4種類（EPYC 7763・9V74、
  // Xeon 6975P-C・Platinum 8370C。各5回）のどれでも、最小が予算の6割以下（いちばん狭いもので 4-2 は 26ms、4-1 は 45ms）
  // になったので gate に戻した
  // 2026-12-16：細かい字のページの 4-2 字を打つは、GitHub の機械4種類（EPYC 7763・9V74・9V45、Xeon Platinum 8573C。各5回）の
  // どれでも最小が予算の6割以下（いちばん狭いもので 23ms）になったので gate に戻した
  // 2026-12-16 に足した、IME で確定した語をまとめて入れる場面。GitHub の機械4種類（EPYC 7763・9V74・9V45、Xeon Platinum
  // 8573C。各5回）で、打つところの項目の最小はどれも予算の6割以下（4-1 打つ：手紙 40ms・本 51ms まで）だったが、手紙の
  // 4-2 字を打つだけは EPYC 7763 で 31ms（6割は 30ms）だったので、間合いとして外す
  ["快適:手紙（確定した語）:4-2 字を打つ", "間合い"],
  // 2026-12-17：main f3c4454 で、200ページの本の 4-2 行を押すが遅くなった（Xeon Platinum 8573C で 780101c の最小 26ms →
  // 40ms。いちばん長い仕事は requestIdleCallback の仕事）。確定した語の場面は EPYC 7763 で 51・54・66ms と予算を超えた
  // （promote/similar-fit-ahead の gate で落ちた。候補の変更のためではない）→ pdf-editor#53。確定した語のない場面は
  // 予算の内（最小 32ms・41ms）だが6割を超えたので、間合いとして外す
  ["快適:200ページの本（確定した語）:4-2 行を押す", "pdf-editor#53"],
  ["快適:200ページの本:4-2 行を押す", "間合い"],
  // 実在のPDFの決まった場面（tests/corpus/scenes.test.ts）。2026-12-13、#33 の基準の差を確かめて見つけた前からの不具合
  ["場面:comments.pdf 行頭の Backspace で段落をつなぐと、蛍光ペンが同じ字を覆う", "pdf-editor#34"],
  ["場面:issue15096.pdf 入力欄に重なる所までは打たず、打った字は消せる", "pdf-editor#35"],
  // 署名の判定（tests/crosscheck/signature.test.ts）。2026-12-16 に足した issue17069.pdf（pdf-editor#46）は、main f3c4454 で
  // 両方の機械で合うようになり、gate に戻した（同じ日）
]);

/** 既知の不一致だけを回す実行か（AUDIT_PENDING=1） */
export const PENDING = process.env.AUDIT_PENDING === "1";

/** この場面を、今回の実行で回すか：gate では既知の不一致を除き、AUDIT_PENDING=1 では既知の不一致だけ */
export const runs = (key: string): boolean => (KNOWN.has(key) ? PENDING : !PENDING);
