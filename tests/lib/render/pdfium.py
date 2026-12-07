# 根拠3：PDFium（Chrome の描画）でPDFの全ページを描き、PPM（P6、RGB）で書き出す。
# 使い方：python pdfium.py <pdf> <出力先> <dpi> [パスワード]。出力は <出力先>/page-<番号>.ppm。
# run.sh が用意する仮想環境の pypdfium2（版とハッシュを固定）を使う。
import os
import sys

import pypdfium2 as pdfium

if len(sys.argv) < 4:
    print("使い方: python pdfium.py <pdf> <出力先> <dpi> [パスワード]", file=sys.stderr)
    sys.exit(2)
path, outdir, dpi = sys.argv[1], sys.argv[2], float(sys.argv[3])
password = sys.argv[4] if len(sys.argv) > 4 else None
pdf = pdfium.PdfDocument(path, password=password)
pdf.init_forms()  # Chrome と同じく、フォームの欄も描く
for i in range(len(pdf)):
    page = pdf[i]
    bitmap = page.render(scale=dpi / 72, rev_byteorder=True, draw_annots=True, may_draw_forms=True, fill_color=(255, 255, 255, 255))
    w, h, stride, n = bitmap.width, bitmap.height, bitmap.stride, bitmap.n_channels
    buf = bytes(bitmap.buffer)
    rows = []
    for y in range(h):
        row = buf[y * stride : y * stride + w * n]
        if n == 3:
            rows.append(row)
        elif n == 4:
            out = bytearray(w * 3)
            out[0::3], out[1::3], out[2::3] = row[0::4], row[1::4], row[2::4]
            rows.append(bytes(out))
        elif n == 1:
            out = bytearray(w * 3)
            out[0::3] = out[1::3] = out[2::3] = row
            rows.append(bytes(out))
        else:
            raise SystemExit(f"想定しない画素の形: {n} チャンネル")
    with open(os.path.join(outdir, f"page-{i + 1}.ppm"), "wb") as f:
        f.write(b"P6\n%d %d\n255\n" % (w, h))
        f.write(b"".join(rows))
    bitmap.close()
    page.close()
pdf.close()
