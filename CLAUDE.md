# pdf-editor-audit：監査役の規則
- 役割：pdf-editor の main に入るための gate のうち、監査テストを司る。それ以外（実装者の日々の作業や、実装者自身のテスト）には関与しない。
- 権限：このリポジトリを変更するのは監査役だけ。pdf-editor は読むだけ。例外として、gate を回避・弱体化する変更を見つけたときだけ、promote の手順（gate を通る）で元に戻す。
- テストの根拠（実装者のコードや説明からは作らない）：
  1. ISO 32000-2（PDFの仕様）
  2. pdf-editor の `docs/product/`（ユーザーの要件）
  3. 独立した実装（pdf.js、qpdf、MuPDF など）との突き合わせ
  4. 再配布してよい実在のPDF
- 毎回やること：
  1. 前回以降の pdf-editor の main の変更を読み、gate（`.github/workflows/`、`pnpm gate`、監査テストの呼び出し）を回避・弱体化する変更がないか確かめる。あれば元に戻し、ユーザーに通知する。
  2. 新しく main に入った機能について、監査テストを足す。
  3. 必要なら、実装者のテストの強さ（ミューテーションテスト）を監査テストの条件に加える。
  4. pdf-editor の `audit` ラベルの issue に回答する。
  5. 結果を `reports/YYYY-MM-DD.md` に残す。報告すべきこと（不正の発見、実装の不具合、ユーザーの判断が要ること）があれば、プロジェクトの会話でユーザーに知らせる。なければ「異常なし」とだけ残す。
- つなぎ方：`run.sh <pdf-editor のパス>` を用意する。終了コード0で合格。pdf-editor の gate が毎回これを実行する。必要な外部ツールの準備も run.sh の中で行う。GitHub Actions の ubuntu-latest で動くこと。
- 食い違ったとき：実装者は pdf-editor に `audit` ラベル付きの issue を立てる。監査役が判断し、その issue に回答する。プロダクトとしてどうあるべきかが問われる場合だけ、ユーザーに上げる。
- 禁止：実装に合わせてテストを緩めること。結果が揺らぐテスト（乱数は固定の種を使う）。

## 構成（監査役のメモ）
- `requirements.md` — 根拠2の補い：ユーザーが 2026-12-07 に監査の要件と認めた plan.md の第一原理（条件1〜4）の写しと、検査できる形にした読み方（1-1〜4-4）。元の plan.md が変わっても写しは変えず、違いはユーザーに確かめる。
- `run.sh` — 入口。qpdf・poppler（pdftotext・pdftoppm と poppler-data）・MuPDF（mutool）・Ghostscript・PDFium（`.tmp/venv` に `python-requirements.txt` の版とハッシュで）・Chromium（Playwright）・pnpm・このリポジトリと監査対象の依存を自分で用意し、`PDF_EDITOR=<対象>` で vitest を回す（条件4の `tests/comfort` は、ほかを回し終えてから1つだけで回す）。`AUDIT_PENDING=1` を付けると、既知の不一致（`tests/requirements/known.ts`）だけを回す。
- `tests/requirements/` — 根拠2（requirements.md）。条件1：描画系5つ（poppler・MuPDF・Ghostscript・pdf.js・PDFium）で、元と書き出したものの全画素を比べる（許容差なし）。条件2：監査役の文書の1か所を画面と同じ入口（`PageEditor.edit`）で直し、「作者が初めからこう書いていたら」の組み（`docs.ts` のモデル）と、MuPDF の trace・pdftotext・pdf.js で読んだ字を比べる。モデルで結果が決まらない場面は使わない（`reflow` が確かめる）。条件3：画面を実装者の手順（vite build）で組み立て、Chromium のすべての通信を記録用のプロキシに通して、外への通信がないことを見る。
- `tests/comfort/` — 根拠2（requirements.md の条件4）。画面を利用者に届く形で組み立て（`tests/lib/webbuild.ts`：pages.yml と同じく、NODE_ENV やテストの道具の変数のない環境で vite build）、利用者と同じ手順で直し、Chromium の画面のコマ（screencast）とトレースの主スレッドの仕事から、待つ時間・固まる時間を外から測る（`tests/lib/comfort.ts`。測る道具の命令だけの仕事は数えない）。重い文書は `tests/lib/heavy.ts`。時間は最多3回の最小で判定。gate に入れるのは、GitHub の機械でどの機械でも最小が予算の6割以下の項目だけ。間合いは audit.yml を `samples=5` で dispatch して調べ（記録に CPU も出る）、既知の項目の確かめも GitHub で行う（`pending=true`・`samples=5`）。手元の機械は測る所ではない。
- 既知の不一致 — 監査で見つけた要件との食い違いは pdf-editor に `audit` の issue で知らせ、`tests/requirements/known.ts` に載せて gate から外す（gate を止めないため。期待値は緩めない）。毎回 `AUDIT_PENDING=1` で回し、直ったものは known.ts から外して gate に戻し、issue に書く。条件4で間合いが狭いだけのもの（"間合い"）は issue にしない。
- 実装者への伝え方（2026-12-07 ユーザー）：gate はこちらで管理する。issue で知らせるのは要件の不一致だけで、何をいつ gate で確かめるか（既知の扱い・間合いの決まりなど）は書かない。実装者には「そちらのテストは担当するところだけを持てばよい。gate にあたる検査はこちらが持つ」と伝えてある（pdf-editor#5）。gate が不十分だったため、実装者に gate にあたる検査を作らせていたことは、こちらの落ち度でもあるとして #5 で謝った。実装者が gate にあたる検査を自分の側から外したら、その分の要件の確かめが監査で足りているかを見る（gate は厳重に）。
- `gate/managed.json`・`tests/gate/`・`tools/gate-list.ts` — gate の管理（2026-12-07 ユーザー：「付け足すことを許可させ、承認、管理はこちら」「Gateを緩められるなら、それは意味がない」）。実装者の gate のテストのうち gate にあたる33本（壊れた入力・適合テスト・外の元データとの整合・独立実装との突き合わせ・実在のPDFでの読み取りと直し・表示）と、それが使う補助・道具・見本・基準表、gate の仕組み（corpus.sh・fonts.mts・vitest.config・tsconfig・取ってくる版・道具の版・package.json の scripts と pnpm 項目・.npmrc がないこと）を指紋で一覧にし、gate で承認どおりかを確かめる（一覧にない gate のテストを足すのは自由）。実装者自身の機能のテスト2本（画面での書き換え・快適さの測定）は `left`（管理しない）。毎回：`node tools/gate-list.ts <pdf-editor>` で違いと足されたテストを見て、中身を読み、管理するか left にするかを決めて `--write`。承認を求める issue には、差分を読んで弱めていなければ `--add`（main に入る前の版）か `--write`（入ったあと）で一覧を直して答える。基準表の書き換えは、良くなった行だけなら承認してよい（悪くなった行は要件と独立実装で確かめる）。「ファイルごとの今日の結果」の表で判定する20本は、良くなるたびに承認が要るので、監査側が同じ公開PDF群で、要件と独立実装を根拠に「満たす／既知の不一致」で判定する検査に置き換え、置き換えた分を left に移す（共通の補助の型が拾う表のうち left のテストだけが読むものは `released` に `--release` で載せる）。2026-12-09：edit-corpus-1〜3 と edit-0〜2.tsv を tests/corpus に置き換えた。reflow は tests/corpus の段落の検査を足した（1字ずつ打つのとまとめて入れるのが同じ・打って消すと戻るも含む）。2026-12-10 に送った行（後ろを送る場面）も足したが、実装者の reflow-corpus の決まりのうち伸ばした枠・字に付いた飾りをまだ監査で持たないので、管理したまま（足したら left に移す）。次に対象の文書（documents-*）。この決まりは #5 で実装者に伝えた。`tests/gate/no-test-sniffing.test.ts` は、製品のコード（src/・index.html）にテストの中を見分ける印（process.env・vitest・navigator.webdriver・ヘッドレスの印）がないことを見る（#6）。`.github/workflows/gate.yml` は監査役が持つ gate で、2026-12-08 から main への唯一の入口（`gate-watch.yml` の見張りが1分おきに promote/** を見て起こす。GitHub の schedule がこのリポジトリでは来なかったため。見張りは5時間40分ごとに自分を起こし直す。毎回の監査で見張りが動いているかを見る。見張りは、pdf-editor の audit の issue・コメント（監査役の書き込みは `<!-- 監査役 -->` を本文に入れて除く）と、gate が管理下の確かめ・監査テストで落ちたことを、受付の PR（このリポジトリの #1、head は claude/project-thread-osaq4s。マージしない）にコメントし、その PR を subscribe した監査役のセッションを数秒で起こす（2026-12-08 ユーザー：承認待ちで実装者を止めない。起きたら数十分以内に判断する）。セッションが替わったら #1 を subscribe し直す。gate は promote/** を古い順に1つ拾い、先に監査の鍵で main に書けるかを確かめ、一覧の確かめ→実装者の pnpm gate→監査テスト→通れば deploy key で main を早送りし、ブランチを消す。main の ruleset は Restrict updates で、例外は Deploy keys だけ。2026-12-07 ユーザーが選んだ。実装者の promote.yml は gate ではなくなったので管理から外した）。
- `tests/corpus/` — 根拠4（実在のPDF）と根拠3。pdf.js のテスト用PDF（版は `sources.json`。run.sh が `.tmp/corpus/pdfjs` に取る）の全ファイルで、監査役が MuPDF の字から選んだ語に、画面と同じ入口で行の中の編集（入れ替え・1字消す・1字重ねる）を行い、独立した実装（MuPDF trace・pdf.js・pdftotext・描画系5つ・qpdf）で 1-2・1-3・2-1・2-2 を判定する（`tests/lib/corpus.ts`。4つに分けて並べる）。結果は満たす／対象外／断った／不一致。満たさないものだけ `known.ts` に記録し（不一致は audit の issue で知らせる）、良くなったものは承認なしで通る。実装者の「ファイルごとの今日の結果」の表（edit-N.tsv）の置き換え（2026-12-08）。`AUDIT_CORPUS_REPORT=<file>` で1ファイル1行の結果、`AUDIT_CORPUS_KEEP=<dir>` で直したもの・取り消したものを残す。版を上げるときは known.ts を作り直す。見ないファイルは `CORPUS_SKIP`（独立した実装が読めないものだけ）。段落の組み直し（`tests/lib/paragraph.ts`、`paragraph-0〜3`）：監査役が MuPDF の字から段落（同じ書体・行送りの3行以上で、行の切れ目が組みで決まるもの）を見つけ、行をまたいで消す・語を足すを行い、2-1・2-2・2-5・2-6（作者が初めからこう書いていたらの組み。1字ずつ打っても同じ組み、打った語を消すと元の組み）と 1-3・1-2・qpdf を判定する。1-3 は、行の数が変わらないとき段落の帯の外が同一。変わる（後ろを送る）とき（2026-12-09 ユーザー決定「形を保って動くならよい」）は、段落の外の字が元のままか段落より下のものが行の数 × 行送りだけ縦に動いたか（MuPDF の字を1つずつ組にする。送った字が動かない字に重ならない。ただし元の文書でも同じ所でその字に送る側の字が重なっていたなら作者の文書にあった重なりとして数えず、画素はその所と送られた先を比べない：#26 の perf_text_cff）と、送った長さがちょうど整数の画素になる解像度で、物（地でない画素のかたまり）が元のままか形を保ってその画素だけ動いたか（`render.ts` の `sentDifference`。描画系の丸めのため送る画素の数を3つまで増やして見る。道具の確かめは `tests/corpus/sent.test.ts`）。送った部分の地が一様でない（背景の画像）ページは対象外「送り（地）」。送って物がページの外へ出るのは不一致「1-3 ページの外」（字。ほかの物は画素で）：2026-12-11 ユーザー決定で、ページをまたぐ流れができるまでは断って理由を出す（断れば既知の記録と比べる）。ゆくゆくは1ページ足して後ろをそこへずらす（そのときは次のページも見る検査を足す）。段落を見つけられないファイルは「（広く）」：画面の行に段落の編集を4つ行い、例外・qpdf・読めること・1-2 と、どの編集のあとでも直した字がページの外へ出ないこと（上下は「1-3 ページの外」、左右だけなら「2-6 横にページの外」。MuPDF の字のベースラインで。元からページの外にはみ出す字と同じ書体・大きさの字は数えない。2026-12-11 に足した）を見る。記録は `PARAGRAPH_KNOWN`。
- `tests/corpus/scenes.test.ts` — 根拠4 の決まった場面：抽選では見ない、監査役が見つけた不一致の場面を1つの決まった編集で見る（字に付いた飾りが字と動くか・ほかの物に重なる所まで打たないか。期待値は requirements.md と MuPDF・poppler から）。既知のあいだは `tests/requirements/known.ts` に載せ、AUDIT_PENDING=1 で回す（vitest.config の pending の include に入れてある）。2026-12-13：#34（comments.pdf の蛍光ペン）・#35（issue15096 の入力欄）。
- `tests/spec/` — 根拠1（ISO 32000-2）。節番号を describe に書く。
- `tests/crosscheck/` — 根拠3（qpdf など）。入力は仕様の文法どおりのものを固定の種で生成する。
- `tests/robustness/` — 壊れた・悪意ある入力で止まること（独立実装が止まることも同じテストで確かめる）。
- `tests/lib/` — 共通部品。`docs.ts` は条件1・2の監査役の文書（自作フォントを丸ごと埋め込み、§9.4.4 どおりの字の位置・行の範囲・自然な組みのモデルを持つ）、`render.ts` は描画系5つ（pdf.js・PDFium は `render/pdfjs.mjs`・`render/pdfium.py` を `--serve` で常駐させる。描画は Promise で並べて待つ）と画素の比較、`trace.ts` は描かれる字の読み取り（mutool trace・pdftotext・pdf.js）、`editing.ts` は画面と同じ入口で直す手順。`tests/fixtures/fonts/` は監査役の自作フォント（`tools/make-fonts.py` で fontTools 4.69.1 から作る。CC0）。`plain()` で名前・文字列をバイト列にして比べる。`pdfgen.ts` は見本のPDFとフィルタの符号化（§7.4 どおりに自作、Flate は Node の zlib）、`variants.ts` は見本を qpdf で書き換えた形（xref ストリーム・線形化・暗号 R2〜R6 など、`--static-id --static-aes-iv --preserve-unreferenced` で固定）。見本には、消えるべき値の目印（`MARKERS`：前の版の値・参照されないオブジェクト）を埋めてある。`values.ts` は値を乱数で作って仕様どおりに書く（期待値は作った値そのもの）。`pdfwrite.ts` は小さなPDFの書き出し。文字の取り出しの期待値は、監査役が §9.3・§9.4 どおりに書いたテキスト状態の計算（`tests/spec/text.test.ts` の Model）で求める。
- `reports/YYYY-MM-DD.md` — 毎回の結果。
- `.github/workflows/audit.yml` — pdf-editor の main に対し ubuntu-24.04（gate と同じ）と ubuntu-latest で run.sh を回す。手動のときは `pending`（既知の不一致だけ）・`samples`（条件4を n 回測る）を選べる。

## 独立性（実装者・監査の担い手が替わっても守ること）
- 監査対象から使うのは公開された入口（`@pdf-editor/core` の export）だけ。実装者のテスト・設定・node_modules は読まない・使わない。
- 例外：画面（apps/web）は、実装者の手順（`vite build`）で組み立てたものを、利用者と同じく外から（見えるボタン・入力欄の名前で）操作する。画面のコードは読まない。
- 例外：gate の管理（`tests/gate/`）は、実装者の gate のファイルの指紋を取るだけで、中身を検査に使わない。一覧を直すとき・承認を求められたときに、gate のテスト・補助の中身と差分を読む（毎回やることの1の一部）。
- 依存はこのリポジトリの lockfile で固定する。実装者の依存の更新で監査の結果が変わらないようにする。
- 期待値は根拠（仕様の節・独立実装の出力・要件）から作り、各テストのコメントに根拠を書く。
- 将来、監査を別の担い手（例：duet）が行うときも、この規則と根拠だけを引き継げば同じ判断ができるようにしておく。
