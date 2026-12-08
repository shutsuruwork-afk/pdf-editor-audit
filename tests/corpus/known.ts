// 実在のPDFのコーパスの監査（tests/corpus）で、要件を満たさないファイルの記録（ファイル → "断った:理由" か "不一致:理由"）。
// 独立した実装の版（toolVersions()：MuPDF・poppler・Ghostscript・qpdf）ごとに持つ（選ぶ語と読み方・描き方が版で変わる）。
// 監査役が、テストの出力の「記録」（または AUDIT_CORPUS_REPORT）から作る。満たすようになったものは、そのまま合格する
// （監査役が毎回ここから外す）。記録のない版では、テストは失敗し、その版の記録を出力に書く。

// ubuntu-24.04（gate の機械）。2026-12-08：pdf-editor 13f702a で作った（満たす 380・対象外 693・断った 37・不一致 5）。
const UBUNTU_2404: Readonly<Record<string, string>> = {
  // 不一致（pdf-editor に audit の issue で知らせたもの）
  // pdf-editor#12：2字を入れ替えるだけで、行が分かれ、ほかの行が送られる
  "issue12399_reduced.pdf": "不一致:1-3 字",
  "openoffice.pdf": "不一致:1-3 字",
  "tracemonkey_annotation_on_page_8.pdf": "不一致:1-3 字",
  // pdf-editor#13：読み手が直して読むPDFに追記で保存すると、MuPDF で直す前の字が見え、取り消しても元に戻らない
  "bug1795263.pdf": "不一致:1-2 poppler（pdftoppm）",
  "issue18823.pdf": "不一致:2-1 MuPDF",
  // 断った（実装者が直さなかったもの。直せるようになれば、そのまま合格する）
  // 例外 EditError：実装者が直さないと答えた行（書体のライセンス・暗号の権限・字の幅がない・見えない字）
  "PDFJS-9279-reduced.pdf": "断った:例外 EditError",
  "bug1157493.pdf": "断った:例外 EditError",
  "bug1815476.pdf": "断った:例外 EditError",
  "cidfont_cmap_overflow.pdf": "断った:例外 EditError",
  "issue11697_reduced.pdf": "断った:例外 EditError",
  "issue13147.pdf": "断った:例外 EditError",
  "issue14627.pdf": "断った:例外 EditError",
  "issue17215.pdf": "断った:例外 EditError",
  "issue18032.pdf": "断った:例外 EditError",
  "issue21579.pdf": "断った:例外 EditError",
  "issue4304.pdf": "断った:例外 EditError",
  "issue6410.pdf": "断った:例外 EditError",
  "issue7439.pdf": "断った:例外 EditError",
  "issue7598.pdf": "断った:例外 EditError",
  "issue7901.pdf": "断った:例外 EditError",
  "issue9972-1.pdf": "断った:例外 EditError",
  "nonembedded_type1_tounicode.pdf": "断った:例外 EditError",
  "prefilled_f1040.pdf": "断った:例外 EditError",
  "zero_descent.pdf": "断った:例外 EditError",
  // 字の境目でない：監査役が選んだ字の境目が、実装者の行の字の境目にない
  "issue11016_reduced.pdf": "断った:字の境目でない",
  // 直さない：直したと答えない（入れる字が元のフォントにない）
  "issue10519_reduced.pdf": "断った:直さない",
  "issue17671.pdf": "断った:直さない",
  "issue5701.pdf": "断った:直さない",
  "issue8570.pdf": "断った:直さない",
  // 行がない：監査役が選んだ語を含む行が、実装者の行の中にちょうど1つない
  "bug2013793.pdf": "断った:行がない",
  "issue18099_reduced.pdf": "断った:行がない",
  "issue2391-2.pdf": "断った:行がない",
  "issue2948.pdf": "断った:行がない",
  "issue5501.pdf": "断った:行がない",
  "issue5801.pdf": "断った:行がない",
  "issue6286.pdf": "断った:行がない",
  "issue918.pdf": "断った:行がない",
  "issue9949.pdf": "断った:行がない",
  "perf_text_labels.pdf": "断った:行がない",
  "perf_text_type3_bitmap.pdf": "断った:行がない",
  "perf_text_type3_vector.pdf": "断った:行がない",
  "rotated.pdf": "断った:行がない",
};

// ubuntu-latest（audit.yml で回す。gate の機械ではない）。2026-12-09：pdf-editor f3b3145 の GitHub の出力から作った。
const UBUNTU_LATEST: Readonly<Record<string, string>> = {
  // 不一致
  "bug1795263.pdf": "不一致:1-2 poppler（pdftoppm）", // pdf-editor#13
  "issue11740_reduced.pdf": "不一致:2-1 pdftotext", // poppler 26.01 でだけ起きる。監査役が調べている（2026-12-09）
  "issue12399_reduced.pdf": "不一致:1-3 字", // pdf-editor#12
  "issue18823.pdf": "不一致:2-1 MuPDF", // pdf-editor#13
  "openoffice.pdf": "不一致:1-3 字", // pdf-editor#12
  "perf_text_labels.pdf": "不一致:2-1 pdftotext", // poppler 26.01 でだけ起きる。監査役が調べている（2026-12-09）
  "tracemonkey_annotation_on_page_8.pdf": "不一致:1-3 字", // pdf-editor#12
  // 断った
  "PDFJS-9279-reduced.pdf": "断った:例外 EditError",
  "bug1815476.pdf": "断った:例外 EditError",
  "bug2013793.pdf": "断った:行がない",
  "bug864847.pdf": "断った:例外 EditError",
  "cidfont_cmap_overflow.pdf": "断った:例外 EditError",
  "issue10519_reduced.pdf": "断った:直さない",
  "issue11697_reduced.pdf": "断った:例外 EditError",
  "issue13147.pdf": "断った:例外 EditError",
  "issue14627.pdf": "断った:例外 EditError",
  "issue15893_reduced.pdf": "断った:例外 EditError",
  "issue17215.pdf": "断った:例外 EditError",
  "issue17671.pdf": "断った:直さない",
  "issue18032.pdf": "断った:例外 EditError",
  "issue18099_reduced.pdf": "断った:行がない",
  "issue21579.pdf": "断った:例外 EditError",
  "issue2391-2.pdf": "断った:行がない",
  "issue2948.pdf": "断った:行がない",
  "issue4304.pdf": "断った:例外 EditError",
  "issue5010.pdf": "断った:例外 EditError",
  "issue5501.pdf": "断った:行がない",
  "issue5701.pdf": "断った:直さない",
  "issue5801.pdf": "断った:行がない",
  "issue6410.pdf": "断った:例外 EditError",
  "issue7439.pdf": "断った:例外 EditError",
  "issue7598.pdf": "断った:例外 EditError",
  "issue7901.pdf": "断った:例外 EditError",
  "issue8570.pdf": "断った:直さない",
  "issue918.pdf": "断った:行がない",
  "issue9949.pdf": "断った:行がない",
  "issue9972-1.pdf": "断った:例外 EditError",
  "nonembedded_type1_tounicode.pdf": "断った:例外 EditError",
  "perf_text_type3_bitmap.pdf": "断った:行がない",
  "perf_text_type3_vector.pdf": "断った:行がない",
  "prefilled_f1040.pdf": "断った:例外 EditError",
  "rotated.pdf": "断った:行がない",
  "zero_descent.pdf": "断った:例外 EditError",
};

export const CORPUS_KNOWN: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "MuPDF 1.23.10・poppler 24.02.0・Ghostscript 10.02.1・qpdf 11.9.0": UBUNTU_2404,
  "MuPDF 1.27.0・poppler 26.01.0・Ghostscript 10.06.0・qpdf 12.3.2": UBUNTU_LATEST,
};

// 監査役が見ないファイル（ファイル → 理由）。独立した実装が、決まった時間の内に読めないもの。実装者の答えによらず、
// 監査役が独立した実装の様子だけで決める（壊れた・悪意ある入力で止まることは tests/robustness で見る）。
export const CORPUS_SKIP: Readonly<Record<string, string>> = {
  // 展開すると巨大になる（展開の爆弾）。mutool trace・pdftotext が 1 ページ目を2分で読み終えない（2026-12-08）
  "bomb_giant.pdf": "展開の爆弾：MuPDF・poppler が1ページ目を2分で読み終えない",
};
