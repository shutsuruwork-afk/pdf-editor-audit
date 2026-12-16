// 実在のPDFのコーパスの監査（tests/corpus）で、要件を満たさないファイルの記録（ファイル → "断った:理由" か "不一致:理由"）。
// 独立した実装の版（toolVersions()：MuPDF・poppler・Ghostscript・qpdf）ごとに持つ（選ぶ語と読み方・描き方が版で変わる）。
// 監査役が、テストの出力の「記録」（または AUDIT_CORPUS_REPORT）から作る。満たすようになったものは、そのまま合格する
// （監査役が毎回ここから外す）。記録のない版では、テストは失敗し、その版の記録を出力に書く。

// ubuntu-24.04（gate の機械）。2026-12-08：pdf-editor 13f702a で作った（満たす 380・対象外 693・断った 37・不一致 5）。
const UBUNTU_2404: Readonly<Record<string, string>> = {
  // 不一致：なし（#12・#13 の分は 50f589d で、#20 の分は 29ff67f で直り、2026-12-09 に外した）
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
  // 不一致（pdf-editor#13 の分は 50f589d で、#20 の分は 29ff67f で直り、2026-12-09 に外した）
  // 次は、監査の読み方の誤り（実装の不具合ではない）。2026-12-09 に手元で poppler 26.01・MuPDF 1.27 に替えて再現して調べた。
  // 監査の検査を直すまで記録に置く（直したら外す）。
  // （issue11740_reduced の「2-1 pdftotext」も読み方の誤りだった：poppler が書体の幅を読めず字をみな幅0で同じ所に置き、
  //  入れ替えで同じ所に来た2つの「ë」の1つを捨てた。字の幅を測れない行は pdftotext で判定しないようにして外した）
  // 直した語「meneviit」の後ろに 1.3pt 空けて続く、ベースラインが 2pt 下の別の大きさの語「alalsinsin」は、1-3 の読み方
  // （ベースラインの差が字の大きさの 0.6 倍までは同じ行）で同じ行。1字消すと実装者はそれも 3.85pt 左へ送る（同じ行の
  // 後ろの字として正しい）。pdftotext の読む範囲が元の行の右の端で決まっているので、送られた語が範囲に入って
  // 「meeviitalalsinsin」と読まれた。読む範囲を右の端の動きに合わせるだけでは、動かない別の語（「kada」）が範囲から
  // 外れて読み違える。読む範囲の決め方を見直す（次回以降）
  "perf_text_labels.pdf": "不一致:2-1 pdftotext",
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

// 段落の組み直し（tests/lib/paragraph.ts）の記録。行の中の編集と同じく、道具の版ごと。
// ubuntu-24.04（gate の機械）。2026-12-09：pdf-editor f3b3145 で作った（満たす 328・対象外 689・断った 69・不一致 28）。
const PARAGRAPH_UBUNTU_2404: Readonly<Record<string, string>> = {
  // 不一致（#17・#18 は d0331c0 で直り、2026-12-09 に外した）
  // pdf-editor#26：段落が伸びて後ろの行を送ると、送った行が下の行に重なる・送った行の語の位置が変わる・段の終わりの
  // 行が隣の段の頭へ移る（1-3。行の数が変わる場面は 2026-12-09 から判定する）。perf_text_type1 は #27（367de14）で直り、
  // perf_structure_annotations・perf_text_cff は #28（c3ff1d9）から断る（2026-12-12、main a1a7d5b で）。残りは段をまたぐ流れ
  "perf_text_cid_truetype.pdf": "不一致:1-3 字",
  // pdf-editor#28・#30（2026-12-11 に監査の「広く」を強めて見つけた。どの編集のあとでも、直した字がページの外へ出ない）：
  // 1-3 ページの外：小さなページの1行に改行・語を足すと、足した行がページの外へ出る（d55e7be）。#28（c3ff1d9）で多くは
  // 断るようになった（2026-12-11 ユーザーの決定どおり。main a1a7d5b で 39 が断り 12 が満たす）。残っていた issue15910 は
  // 線のない欄の推定（#33、main 7a01089）で、足した行がページの外へ出なくなった（2026-12-14、両方の版で）
  // 2-6 横にページの外：直した行が横に伸びて、ページの端を越える（#30。折り返すか断る）
  "ShowText-ShadingPattern.pdf": "不一致:広く：2-6 横にページの外",
  "bug1552113.pdf": "不一致:広く：2-6 横にページの外",
  "extgstate.pdf": "不一致:広く：2-6 横にページの外",
  "highlight_popup.pdf": "不一致:広く：2-6 横にページの外",
  "issue1453.pdf": "不一致:広く：2-6 横にページの外",
  "issue14881.pdf": "不一致:広く：2-6 横にページの外",
  "issue17904.pdf": "不一致:広く：2-6 横にページの外",
  "issue3694_reduced.pdf": "不一致:広く：2-6 横にページの外",
  "issue5470.pdf": "不一致:広く：2-6 横にページの外",
  "issue6108.pdf": "不一致:広く：2-6 横にページの外",
  "issue7074_reduced.pdf": "不一致:広く：2-6 横にページの外",
  "issue7446.pdf": "不一致:広く：2-6 横にページの外",
  "issue7580.pdf": "不一致:広く：2-6 横にページの外",
  "non-embedded-NuptialScript.pdf": "不一致:広く：2-6 横にページの外",
  "nonisolated_blend_smask.pdf": "不一致:広く：2-6 横にページの外",
  "opt_demo.pdf": "不一致:広く：2-6 横にページの外",
  "perf_text_render_modes.pdf": "不一致:広く：2-6 横にページの外",
  // #28（c3ff1d9）から断る：足した行がページの外へ出る・下の行や囲みに重なる編集（2026-12-12、main a1a7d5b で記録を
  // 締めた。元の「1-3 ページの外」の 39 と、元は満たすと出ていた6つ：監査の「広く」は字のベースラインで見るため）
  "bug1046314.pdf": "断った:広く：直さない",
  "bug1108301.pdf": "断った:広く：直さない",
  "bug1252420.pdf": "断った:広く：直さない",
  "bug1308536.pdf": "断った:広く：直さない",
  "bug1671312_ArialNarrow.pdf": "断った:広く：直さない",
  "bug1755507.pdf": "断った:広く：直さない",
  "bug1872721.pdf": "断った:広く：直さない",
  "bug766086.pdf": "断った:広く：直さない",
  "bug920426.pdf": "断った:広く：直さない",
  "franz.pdf": "断った:広く：直さない",
  "glyph_accent.pdf": "断った:広く：直さない",
  "issue11403_reduced.pdf": "断った:広く：直さない",
  "issue11549_reduced.pdf": "断った:広く：直さない",
  "issue11718_reduced.pdf": "断った:広く：直さない",
  "issue12418_reduced.pdf": "断った:広く：直さない",
  "issue13316_reduced.pdf": "断った:広く：直さない",
  "issue13343.pdf": "断った:広く：直さない",
  "issue15516_reduced.pdf": "断った:広く：直さない",
  "issue2840.pdf": "断った:広く：直さない",
  "issue2931.pdf": "断った:広く：直さない",
  "issue3205r.pdf": "断った:広く：直さない",
  "issue3207r.pdf": "断った:広く：直さない",
  "issue3928.pdf": "断った:広く：直さない",
  "issue4436r.pdf": "断った:広く：直さない",
  "issue5734.pdf": "断った:広く：直さない",
  "issue6019.pdf": "断った:広く：直さない",
  "issue6336.pdf": "断った:広く：直さない",
  "issue6342.pdf": "断った:広く：直さない",
  "issue6889.pdf": "断った:広く：直さない",
  "issue7101.pdf": "断った:広く：直さない",
  "issue7855.pdf": "断った:広く：直さない",
  "issue8088.pdf": "断った:広く：直さない",
  "issue8097_reduced.pdf": "断った:広く：直さない",
  "issue8229.pdf": "断った:広く：直さない",
  "issue845r.pdf": "断った:広く：直さない",
  "issue8480.pdf": "断った:広く：直さない",
  "issue8697.pdf": "断った:広く：直さない",
  "issue8960_reduced.pdf": "断った:広く：直さない",
  "issue9291.pdf": "断った:広く：直さない",
  "issue9534_reduced.pdf": "断った:広く：直さない",
  "mmtype1.pdf": "断った:広く：直さない",
  "openoffice.pdf": "断った:広く：直さない",
  "perf_text_transformed.pdf": "断った:広く：直さない",
  "pr4922.pdf": "断った:広く：直さない",
  "xref_command_missing.pdf": "断った:広く：直さない",
  // 断った（実装者が直さなかったもの。直せるようになれば、そのまま合格する）
  // 直さない：監査役が見つけた段落で、直したと答えない（#26 の2つは、送るとページの外へ出る・重なる編集を断る）
  "issue13447.pdf": "断った:直さない",
  "perf_structure_annotations.pdf": "断った:直さない",
  "perf_text_cff.pdf": "断った:直さない",
  // 行がない：監査役が見つけた段落の行が、実装者の行の中にちょうど1つずつない
  "bug1669099.pdf": "断った:行がない",
  "issue918.pdf": "断った:行がない",
  "perf_text_type3_bitmap.pdf": "断った:行がない",
  "perf_text_type3_vector.pdf": "断った:行がない",
  // 広く：直さない：監査役が段落を見つけられないファイルで、画面の行への段落の編集を、どれも直さない（行の中の編集の
  // 断ったもの・書体のライセンス・字形のない字など）
  "ArabicCIDTrueType.pdf": "断った:広く：直さない",
  "annotation-freetext.pdf": "断った:広く：直さない",
  "annotation-tx2.pdf": "断った:広く：直さない",
  "annotation-tx3.pdf": "断った:広く：直さない",
  "bug1157493.pdf": "断った:広く：直さない",
  "bug1473809.pdf": "断った:広く：直さない",
  "bug1782564.pdf": "断った:広く：直さない",
  "bug1796741.pdf": "断った:広く：直さない",
  "bug1811510.pdf": "断った:広く：直さない",
  "bug1815476.pdf": "断った:広く：直さない",
  "bug1844576.pdf": "断った:広く：直さない",
  "bug1844583.pdf": "断った:広く：直さない",
  "bug1851498.pdf": "断った:広く：直さない",
  "bug1871353.1.pdf": "断った:広く：直さない",
  "bug1922766.pdf": "断った:広く：直さない",
  "bug1934157.pdf": "断った:広く：直さない",
  "bug2026037.pdf": "断った:広く：直さない",
  "bug894572.pdf": "断った:広く：直さない",
  "bug900822.pdf": "断った:広く：直さない",
  "file_pdfjs_form.pdf": "断った:広く：直さない",
  "freetexts.pdf": "断った:広く：直さない",
  "issue11144_reduced.pdf": "断った:広く：直さない",
  "issue11656.pdf": "断った:広く：直さない",
  "issue12705.pdf": "断った:広く：直さない",
  "issue14046.pdf": "断った:広く：直さない",
  "issue14415.pdf": "断った:広く：直さない",
  "issue14627.pdf": "断った:広く：直さない",
  "issue15818.pdf": "断った:広く：直さない",
  "issue15893_reduced.pdf": "断った:広く：直さない",
  "issue16473.pdf": "断った:広く：直さない",
  "issue16880.pdf": "断った:広く：直さない",
  "issue17069.pdf": "断った:広く：直さない",
  "issue17215.pdf": "断った:広く：直さない",
  "issue18032.pdf": "断った:広く：直さない",
  "issue18036.pdf": "断った:広く：直さない",
  "issue18099_reduced.pdf": "断った:広く：直さない",
  "issue19083.pdf": "断った:広く：直さない",
  "issue19800.pdf": "断った:広く：直さない",
  "issue20504.pdf": "断った:広く：直さない",
  "issue20504_skia.pdf": "断った:広く：直さない",
  "issue21579.pdf": "断った:広く：直さない",
  "issue2391-2.pdf": "断った:広く：直さない",
  "issue269_2.pdf": "断った:広く：直さない",
  "issue4402_reduced.pdf": "断った:広く：直さない",
  "issue4684.pdf": "断った:広く：直さない",
  "issue5747.pdf": "断った:広く：直さない",
  "issue5804.pdf": "断った:広く：直さない",
  "issue5874.pdf": "断った:広く：直さない",
  "issue5946.pdf": "断った:広く：直さない",
  "issue6410.pdf": "断った:広く：直さない",
  "issue7598.pdf": "断った:広く：直さない",
  "issue7901.pdf": "断った:広く：直さない",
  "issue9972-1.pdf": "断った:広く：直さない",
  "perf_images_scan_bilevel.pdf": "断った:広く：直さない",
  "perf_images_scan_gray.pdf": "断った:広く：直さない",
  "perf_structure_forms.pdf": "断った:広く：直さない",
  "perf_transparency_group_stacks.pdf": "断った:広く：直さない",
  "poppler-90-0-fuzzed.pdf": "断った:広く：直さない",
  "pr6531_2.pdf": "断った:広く：直さない",
  "prefilled_f1040.pdf": "断った:広く：直さない",
  "recursiveCompositGlyf.pdf": "断った:広く：直さない",
  "resetform.pdf": "断った:広く：直さない",
  "secHandler.pdf": "断った:広く：直さない",
  "zero_descent.pdf": "断った:広く：直さない",
  // pdf-editor#47（0c5b06f「見えなくなる字は入れない」）から断る（2026-12-16 に承認）。main 780101c では「満たす」と出ていたが、
  // 足した語か、押し出された後ろの字が、切り抜きの縁で欠けるか消えていた（MuPDF で描いて確かめた：bug1771477・issue4398・
  // issue12810 は字が縁で切れ、issue840 は 2 画素しか変わらず、issue12007_reduced・endchar は 1 画素も変わらない）。
  // 監査の 2-1 は字を読み手で読むので、描かれない字を見落としていた（見えることの確かめは監査に足す）。
  // issue1453 は「2-6 横にページの外」から断るに変わる（main に入ったら記録を締める）
  "bug1771477.pdf": "断った:広く：直さない",
  "issue12007_reduced.pdf": "断った:広く：直さない",
  "issue12810.pdf": "断った:広く：直さない",
  // 2026-12-17 に「広く」の打ち方（まとめて入れるのと1字ずつ打つのが同じ判定・同じ組み）を足すと、main f3c4454 では
  // endchar は1字ずつ打つと room で途中で断り、issue4398・issue840 は1字ずつ打つと組みが違う（issue840 は足した字が
  // 詰まって重なる。どちらも切り抜きの中で見えない所）→ pdf-editor#51。#47・#50 の候補では断る（そのときは通る）
  "endchar.pdf": "不一致:広く：2-6 打ち方",
  "issue4398.pdf": "不一致:広く：2-6 打ち方",
  "issue840.pdf": "不一致:広く：2-6 打ち方",
  // pdf-editor#50（95e20a7「伸びた行も、ほかの字・罫線・図形・ページの端にかかるなら断る」）から断る（2026-12-16 に承認）。
  // main 5e9f0e7 で同じ編集をして MuPDF で描くと、足した語で伸びた行が、隣の欄の枠（knockout_groups_test）・行の外の
  // 図形（perf_patterns_tiling_colored・perf_shadings_axial_radial）にかかっていた。#50 が main に入ったら、ページの
  // 端を越えていた「2-6 横にページの外」の 18 ファイル（10 は満たす、8 は断る）と perf_text_cid_truetype（断る）の記録を締める
  "knockout_groups_test.pdf": "断った:広く：直さない",
  "perf_patterns_tiling_colored.pdf": "断った:広く：直さない",
  "perf_shadings_axial_radial.pdf": "断った:広く：直さない",
  // pdf-editor#51：#35 の候補 6572488（#50 の 95e20a7 を含む）では、まとめて入れると room で断る所まで、1字ずつだと
  // 打てる（main f3c4454 は両方通って同じ組み。2026-12-17、「広く」の打ち方を足して見つけた）
  "issue19389.pdf": "不一致:広く：2-6 打ち方",
};

// ubuntu-latest（audit.yml で回す。gate の機械ではない）。2026-12-09：pdf-editor f3b3145 の GitHub の出力から作った。
const PARAGRAPH_UBUNTU_LATEST: Readonly<Record<string, string>> = {
  // 不一致（#17・#18 の記録は d0331c0 で直って外した）
  // pdf-editor#26：段落が伸びて後ろの行を送ると、送った行が下の行に重なる・送った行の語の位置が変わる・段の終わりの
  // 行が隣の段の頭へ移る（1-3。行の数が変わる場面は 2026-12-09 から判定する）。perf_text_type1 は #27（367de14）で直り、
  // perf_structure_annotations・perf_text_cff は #28（c3ff1d9）から断る（2026-12-12、main a1a7d5b で）。残りは段をまたぐ流れ
  "perf_text_cid_truetype.pdf": "不一致:1-3 字",
  // pdf-editor#28・#30（2026-12-11 に監査の「広く」を強めて見つけた。どの編集のあとでも、直した字がページの外へ出ない）：
  // 1-3 ページの外：小さなページの1行に改行・語を足すと、足した行がページの外へ出る（d55e7be）。#28（c3ff1d9）で多くは
  // 断るようになった（2026-12-11 ユーザーの決定どおり。main a1a7d5b で 39 が断り 12 が満たす）。残っていた issue15910 は
  // 線のない欄の推定（#33、main 7a01089）で、足した行がページの外へ出なくなった（2026-12-14、両方の版で）
  // 2-6 横にページの外：直した行が横に伸びて、ページの端を越える（#30。折り返すか断る）
  "ShowText-ShadingPattern.pdf": "不一致:広く：2-6 横にページの外",
  "bug1552113.pdf": "不一致:広く：2-6 横にページの外",
  "extgstate.pdf": "不一致:広く：2-6 横にページの外",
  "highlight_popup.pdf": "不一致:広く：2-6 横にページの外",
  "issue1453.pdf": "不一致:広く：2-6 横にページの外",
  "issue14881.pdf": "不一致:広く：2-6 横にページの外",
  "issue17904.pdf": "不一致:広く：2-6 横にページの外",
  "issue3694_reduced.pdf": "不一致:広く：2-6 横にページの外",
  "issue5470.pdf": "不一致:広く：2-6 横にページの外",
  "issue6108.pdf": "不一致:広く：2-6 横にページの外",
  "issue7074_reduced.pdf": "不一致:広く：2-6 横にページの外",
  "issue7446.pdf": "不一致:広く：2-6 横にページの外",
  "issue7580.pdf": "不一致:広く：2-6 横にページの外",
  "non-embedded-NuptialScript.pdf": "不一致:広く：2-6 横にページの外",
  "nonisolated_blend_smask.pdf": "不一致:広く：2-6 横にページの外",
  "opt_demo.pdf": "不一致:広く：2-6 横にページの外",
  "perf_text_render_modes.pdf": "不一致:広く：2-6 横にページの外",
  // #28（c3ff1d9）から断る：足した行がページの外へ出る・下の行や囲みに重なる編集（2026-12-12、main a1a7d5b で記録を
  // 締めた。元の「1-3 ページの外」の 39 と、元は満たすと出ていた6つ：監査の「広く」は字のベースラインで見るため）
  "bug1046314.pdf": "断った:広く：直さない",
  "bug1108301.pdf": "断った:広く：直さない",
  "bug1252420.pdf": "断った:広く：直さない",
  "bug1308536.pdf": "断った:広く：直さない",
  "bug1671312_ArialNarrow.pdf": "断った:広く：直さない",
  "bug1755507.pdf": "断った:広く：直さない",
  "bug1872721.pdf": "断った:広く：直さない",
  "bug766086.pdf": "断った:広く：直さない",
  "bug920426.pdf": "断った:広く：直さない",
  "franz.pdf": "断った:広く：直さない",
  "glyph_accent.pdf": "断った:広く：直さない",
  "issue11403_reduced.pdf": "断った:広く：直さない",
  "issue11549_reduced.pdf": "断った:広く：直さない",
  "issue11718_reduced.pdf": "断った:広く：直さない",
  "issue12418_reduced.pdf": "断った:広く：直さない",
  "issue13316_reduced.pdf": "断った:広く：直さない",
  "issue13343.pdf": "断った:広く：直さない",
  "issue15516_reduced.pdf": "断った:広く：直さない",
  "issue2840.pdf": "断った:広く：直さない",
  "issue2931.pdf": "断った:広く：直さない",
  "issue3205r.pdf": "断った:広く：直さない",
  "issue3207r.pdf": "断った:広く：直さない",
  "issue3928.pdf": "断った:広く：直さない",
  "issue4436r.pdf": "断った:広く：直さない",
  "issue5734.pdf": "断った:広く：直さない",
  "issue6019.pdf": "断った:広く：直さない",
  "issue6336.pdf": "断った:広く：直さない",
  "issue6342.pdf": "断った:広く：直さない",
  "issue6889.pdf": "断った:広く：直さない",
  "issue7101.pdf": "断った:広く：直さない",
  "issue7855.pdf": "断った:広く：直さない",
  "issue8088.pdf": "断った:広く：直さない",
  "issue8097_reduced.pdf": "断った:広く：直さない",
  "issue8229.pdf": "断った:広く：直さない",
  "issue845r.pdf": "断った:広く：直さない",
  "issue8480.pdf": "断った:広く：直さない",
  "issue8697.pdf": "断った:広く：直さない",
  "issue8960_reduced.pdf": "断った:広く：直さない",
  "issue9291.pdf": "断った:広く：直さない",
  "issue9534_reduced.pdf": "断った:広く：直さない",
  "mmtype1.pdf": "断った:広く：直さない",
  "openoffice.pdf": "断った:広く：直さない",
  "perf_text_transformed.pdf": "断った:広く：直さない",
  "pr4922.pdf": "断った:広く：直さない",
  "xref_command_missing.pdf": "断った:広く：直さない",
  // （MuPDF 1.27 でだけ見つかる段落の、pdf-editor#17 の perf_text_cff_embedded_variants・#18 の issue11913 は 11c9cbb で、
  // #23 の issue10175 は 98b7d3b で直り、2026-12-09・10 に外した）
  // 断った（#26 の perf_structure_annotations・perf_text_cff は、送るとページの外へ出る・重なる編集を断る）
  "bug1669099.pdf": "断った:行がない",
  "issue13447.pdf": "断った:直さない",
  "issue918.pdf": "断った:行がない",
  "perf_structure_annotations.pdf": "断った:直さない",
  "perf_text_cff.pdf": "断った:直さない",
  "perf_text_type3_bitmap.pdf": "断った:行がない",
  "perf_text_type3_vector.pdf": "断った:行がない",
  // 広く：直さない
  "ArabicCIDTrueType.pdf": "断った:広く：直さない",
  "annotation-freetext.pdf": "断った:広く：直さない",
  "annotation-tx2.pdf": "断った:広く：直さない",
  "annotation-tx3.pdf": "断った:広く：直さない",
  "bug1157493.pdf": "断った:広く：直さない",
  "bug1473809.pdf": "断った:広く：直さない",
  "bug1782564.pdf": "断った:広く：直さない",
  "bug1796741.pdf": "断った:広く：直さない",
  "bug1811510.pdf": "断った:広く：直さない",
  "bug1815476.pdf": "断った:広く：直さない",
  "bug1844576.pdf": "断った:広く：直さない",
  "bug1844583.pdf": "断った:広く：直さない",
  "bug1851498.pdf": "断った:広く：直さない",
  "bug1871353.1.pdf": "断った:広く：直さない",
  "bug1922766.pdf": "断った:広く：直さない",
  "bug1934157.pdf": "断った:広く：直さない",
  "bug2026037.pdf": "断った:広く：直さない",
  "bug894572.pdf": "断った:広く：直さない",
  "bug900822.pdf": "断った:広く：直さない",
  "file_pdfjs_form.pdf": "断った:広く：直さない",
  "freetexts.pdf": "断った:広く：直さない",
  "issue11144_reduced.pdf": "断った:広く：直さない",
  "issue11656.pdf": "断った:広く：直さない",
  "issue12705.pdf": "断った:広く：直さない",
  "issue14046.pdf": "断った:広く：直さない",
  "issue14415.pdf": "断った:広く：直さない",
  "issue14627.pdf": "断った:広く：直さない",
  "issue15818.pdf": "断った:広く：直さない",
  "issue15893_reduced.pdf": "断った:広く：直さない",
  "issue16473.pdf": "断った:広く：直さない",
  "issue16880.pdf": "断った:広く：直さない",
  "issue17069.pdf": "断った:広く：直さない",
  "issue17215.pdf": "断った:広く：直さない",
  "issue18032.pdf": "断った:広く：直さない",
  "issue18036.pdf": "断った:広く：直さない",
  "issue18099_reduced.pdf": "断った:広く：直さない",
  "issue19083.pdf": "断った:広く：直さない",
  "issue19800.pdf": "断った:広く：直さない",
  "issue20504.pdf": "断った:広く：直さない",
  "issue20504_skia.pdf": "断った:広く：直さない",
  "issue21579.pdf": "断った:広く：直さない",
  "issue2391-2.pdf": "断った:広く：直さない",
  "issue269_2.pdf": "断った:広く：直さない",
  "issue4402_reduced.pdf": "断った:広く：直さない",
  "issue4684.pdf": "断った:広く：直さない",
  "issue5747.pdf": "断った:広く：直さない",
  "issue5804.pdf": "断った:広く：直さない",
  "issue5874.pdf": "断った:広く：直さない",
  "issue5946.pdf": "断った:広く：直さない",
  "issue6410.pdf": "断った:広く：直さない",
  "issue7598.pdf": "断った:広く：直さない",
  "issue7901.pdf": "断った:広く：直さない",
  "issue9972-1.pdf": "断った:広く：直さない",
  "perf_images_scan_bilevel.pdf": "断った:広く：直さない",
  "perf_images_scan_gray.pdf": "断った:広く：直さない",
  "perf_structure_forms.pdf": "断った:広く：直さない",
  "perf_transparency_group_stacks.pdf": "断った:広く：直さない",
  "poppler-90-0-fuzzed.pdf": "断った:広く：直さない",
  "pr6531_2.pdf": "断った:広く：直さない",
  "prefilled_f1040.pdf": "断った:広く：直さない",
  "recursiveCompositGlyf.pdf": "断った:広く：直さない",
  "resetform.pdf": "断った:広く：直さない",
  "secHandler.pdf": "断った:広く：直さない",
  "zero_descent.pdf": "断った:広く：直さない",
  // pdf-editor#47（0c5b06f「見えなくなる字は入れない」）から断る（2026-12-16 に承認）。main 780101c では「満たす」と出ていたが、
  // 足した語か、押し出された後ろの字が、切り抜きの縁で欠けるか消えていた（MuPDF で描いて確かめた：bug1771477・issue4398・
  // issue12810 は字が縁で切れ、issue840 は 2 画素しか変わらず、issue12007_reduced・endchar は 1 画素も変わらない）。
  // 監査の 2-1 は字を読み手で読むので、描かれない字を見落としていた（見えることの確かめは監査に足す）。
  // issue1453 は「2-6 横にページの外」から断るに変わる（main に入ったら記録を締める）
  "bug1771477.pdf": "断った:広く：直さない",
  "issue12007_reduced.pdf": "断った:広く：直さない",
  "issue12810.pdf": "断った:広く：直さない",
  // 2026-12-17 に「広く」の打ち方（まとめて入れるのと1字ずつ打つのが同じ判定・同じ組み）を足すと、main f3c4454 では
  // endchar は1字ずつ打つと room で途中で断り、issue4398・issue840 は1字ずつ打つと組みが違う（issue840 は足した字が
  // 詰まって重なる。どちらも切り抜きの中で見えない所）→ pdf-editor#51。#47・#50 の候補では断る（そのときは通る）
  "endchar.pdf": "不一致:広く：2-6 打ち方",
  "issue4398.pdf": "不一致:広く：2-6 打ち方",
  "issue840.pdf": "不一致:広く：2-6 打ち方",
  // pdf-editor#50（95e20a7「伸びた行も、ほかの字・罫線・図形・ページの端にかかるなら断る」）から断る（2026-12-16 に承認）。
  // main 5e9f0e7 で同じ編集をして MuPDF で描くと、足した語で伸びた行が、隣の欄の枠（knockout_groups_test）・行の外の
  // 図形（perf_patterns_tiling_colored・perf_shadings_axial_radial）にかかっていた。#50 が main に入ったら、ページの
  // 端を越えていた「2-6 横にページの外」の 18 ファイル（10 は満たす、8 は断る）と perf_text_cid_truetype（断る）の記録を締める
  "knockout_groups_test.pdf": "断った:広く：直さない",
  "perf_patterns_tiling_colored.pdf": "断った:広く：直さない",
  "perf_shadings_axial_radial.pdf": "断った:広く：直さない",
  // pdf-editor#51：#35 の候補 6572488（#50 の 95e20a7 を含む）では、まとめて入れると room で断る所まで、1字ずつだと
  // 打てる（main f3c4454 は両方通って同じ組み。2026-12-17、「広く」の打ち方を足して見つけた）
  "issue19389.pdf": "不一致:広く：2-6 打ち方",
};

export const PARAGRAPH_KNOWN: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "MuPDF 1.23.10・poppler 24.02.0・Ghostscript 10.02.1・qpdf 11.9.0": PARAGRAPH_UBUNTU_2404,
  "MuPDF 1.27.0・poppler 26.01.0・Ghostscript 10.06.0・qpdf 12.3.2": PARAGRAPH_UBUNTU_LATEST,
};

// 監査役が見ないファイル（ファイル → 理由）。独立した実装が、決まった時間の内に読めないもの。実装者の答えによらず、
// 監査役が独立した実装の様子だけで決める（壊れた・悪意ある入力で止まることは tests/robustness で見る）。
export const CORPUS_SKIP: Readonly<Record<string, string>> = {
  // 展開すると巨大になる（展開の爆弾）。mutool trace・pdftotext が 1 ページ目を2分で読み終えない（2026-12-08）
  "bomb_giant.pdf": "展開の爆弾：MuPDF・poppler が1ページ目を2分で読み終えない",
};
