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
- `run.sh` — 入口。qpdf・poppler（pdftotext と poppler-data）・pnpm・このリポジトリの依存を自分で用意し、`PDF_EDITOR=<対象>` で vitest を回す。
- `tests/spec/` — 根拠1（ISO 32000-2）。節番号を describe に書く。
- `tests/crosscheck/` — 根拠3（qpdf など）。入力は仕様の文法どおりのものを固定の種で生成する。
- `tests/robustness/` — 壊れた・悪意ある入力で止まること（独立実装が止まることも同じテストで確かめる）。
- `tests/lib/` — 共通部品。`plain()` で名前・文字列をバイト列にして比べる。`pdfgen.ts` は見本のPDFとフィルタの符号化（§7.4 どおりに自作、Flate は Node の zlib）、`variants.ts` は見本を qpdf で書き換えた形（xref ストリーム・線形化・暗号 R2〜R6 など、`--static-id --static-aes-iv --preserve-unreferenced` で固定）。見本には、消えるべき値の目印（`MARKERS`：前の版の値・参照されないオブジェクト）を埋めてある。`values.ts` は値を乱数で作って仕様どおりに書く（期待値は作った値そのもの）。`pdfwrite.ts` は小さなPDFの書き出し。文字の取り出しの期待値は、監査役が §9.3・§9.4 どおりに書いたテキスト状態の計算（`tests/spec/text.test.ts` の Model）で求める。
- `reports/YYYY-MM-DD.md` — 毎回の結果。
- `.github/workflows/audit.yml` — pdf-editor の main に対し ubuntu-latest で run.sh を回す。

## 独立性（実装者・監査の担い手が替わっても守ること）
- 監査対象から使うのは公開された入口（`@pdf-editor/core` の export）だけ。実装者のテスト・設定・node_modules は読まない・使わない。
- 依存はこのリポジトリの lockfile で固定する。実装者の依存の更新で監査の結果が変わらないようにする。
- 期待値は根拠（仕様の節・独立実装の出力・要件）から作り、各テストのコメントに根拠を書く。
- 将来、監査を別の担い手（例：duet）が行うときも、この規則と根拠だけを引き継げば同じ判断ができるようにしておく。
