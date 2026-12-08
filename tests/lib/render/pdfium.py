# 根拠3：PDFium（Chrome の描画）でPDFの全ページを描き、PPM（P6、RGB）で書き出す。
# 使い方：python pdfium.py <pdf> <出力先> <dpi> [パスワード]。出力は <出力先>/page-<番号>.ppm。
#         python pdfium.py --serve：標準入力の1行ごとの JSON（{"file","outdir","dpi","password","page"}。page があればその1ページだけ）を順に描き、1行ずつ
#         「@@audit ok」か「@@audit error <理由>」を返す（起動の時間を1回で済ませる。文書ごとに開いて閉じる）。
# run.sh が用意する仮想環境の pypdfium2（版とハッシュを固定）を使う。
import json
import os
import sys

import pypdfium2 as pdfium


def render(path, outdir, dpi, password, only=None):
    pdf = pdfium.PdfDocument(path, password=password)
    try:
        pdf.init_forms()  # Chrome と同じく、フォームの欄も描く
        for i in range(len(pdf)) if only is None else [only - 1]:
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
                    raise ValueError(f"想定しない画素の形: {n} チャンネル")
            with open(os.path.join(outdir, f"page-{i + 1}.ppm"), "wb") as f:
                f.write(b"P6\n%d %d\n255\n" % (w, h))
                f.write(b"".join(rows))
            bitmap.close()
            page.close()
    finally:
        pdf.close()


if len(sys.argv) == 2 and sys.argv[1] == "--serve":
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            r = json.loads(line)
            render(r["file"], r["outdir"], float(r["dpi"]), r.get("password"), r.get("page"))
            print("@@audit ok", flush=True)
        except Exception as e:  # 描けなかった理由を返し、次の文書に進む
            print("@@audit error " + " ".join(str(e).split()), flush=True)
elif len(sys.argv) >= 4:
    render(sys.argv[1], sys.argv[2], float(sys.argv[3]), sys.argv[4] if len(sys.argv) > 4 else None)
else:
    print("使い方: python pdfium.py <pdf> <出力先> <dpi> [パスワード] | python pdfium.py --serve", file=sys.stderr)
    sys.exit(2)
