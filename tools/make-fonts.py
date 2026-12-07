# 監査用のフォントを作る（監査役の自作。CC0 として自由に使ってよい）。
# 使い方：python tools/make-fonts.py <出力先>（fontTools 4.69.1 で作り、出力を tests/fixtures/fonts/ に置く）。
#
# 字の形は、字ごとに決まった種の乱数で作る（実在の書体の形は使わない）。描画系が同じ字形を同じに描くこと、
# 違う字は違う形に見えることだけが要る。輪郭には、四角の並び・斜めの帯・曲線（2次・3次）を混ぜる。
#   AuditSans：TrueType の輪郭（glyf）。AuditSerif：CFF の輪郭。字の集まりは同じ。
# 監査テストが使う値（字ごとの字形の番号・名前・幅）を <名前>.json に、CFF の表そのもの（FontFile3 の Type1C 用）を
# AuditSerif.cff に書く。
import json
import random
import sys
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.agl import UV2AGL
from fontTools.ttLib import TTFont

LATIN = [chr(c) for c in range(0x21, 0x7F)] + list("éèêëàâäçîïôöùûüÿñßÉÀÇÜÖÄ")
KANA = [chr(c) for c in range(0x3041, 0x3094)] + [chr(c) for c in range(0x30A1, 0x30F4)]
CJK_PUNCT = list("、。「」ー・（）！？：　")
KANJI = list("日本語文書編集監査請求御中株式会社年月日金額合計税込東京都様見積内容数量単価備考以上下記通知事別同回待末確行認転返願付支払期限締切前後新旧改訂版正誤済未定変更追加削除")
CHARS = list(dict.fromkeys(LATIN + KANA + CJK_PUNCT + KANJI))  # 重なりを除く（順は保つ）


def glyph_name(ch: str) -> str:
    cp = ord(ch)
    return UV2AGL.get(cp, f"uni{cp:04X}") if cp < 0x3000 else f"uni{cp:04X}"


def wide(ch: str) -> bool:
    return ord(ch) >= 0x3000


def advance(ch: str, r: random.Random) -> int:
    if wide(ch):
        return 1000
    if ch.isdigit():
        return 560  # 数字は同じ幅（表の数字。実在の書体の多くと同じ）
    return r.randrange(380, 760, 10)


def shapes(ch: str, adv: int, r: random.Random):
    """字の輪郭：[(種類, 点の並び)]。種類は 'poly'（折れ線）か 'quad'（2次曲線の円）か 'cubic'（3次曲線の円）。"""
    out = []
    if ch == "　":
        return out
    cols, rows = (6, 7) if wide(ch) else (4, 6)
    left, right = (80, adv - 80) if wide(ch) else (40, adv - 40)
    bottom, top = (-60, 780) if wide(ch) else (0, 700)
    cw = (right - left) // cols
    rh = (top - bottom) // rows
    for i in range(cols):
        for j in range(rows):
            if r.random() < 0.38:
                x0, y0 = left + i * cw, bottom + j * rh
                # 時計回り（TrueType の外の輪郭の向き）
                out.append(("poly", [(x0, y0), (x0, y0 + rh), (x0 + cw, y0 + rh), (x0 + cw, y0)]))
    if not out:
        out.append(("poly", [(left, bottom), (left, bottom + rh), (left + cw, bottom + rh), (left + cw, bottom)]))
    # 斜めの帯
    t = 36
    xa, xb = left + r.randrange(0, max(1, (right - left) // 2)), right - r.randrange(0, max(1, (right - left) // 3))
    out.append(("poly", [(xa, bottom), (xb - t, top), (xb, top), (xa + t, bottom)]))
    # 円（曲線）
    cx, cy = (left + right) // 2 + r.randrange(-40, 41), (bottom + top) // 2 + r.randrange(-80, 81)
    rad = r.randrange(60, 140)
    out.append(("quad" if r.random() < 0.5 else "cubic", [(cx, cy, rad)]))
    return out


def draw(pen, items, cubic_ok: bool):
    for kind, pts in items:
        if kind == "poly":
            pen.moveTo(pts[0])
            for p in pts[1:]:
                pen.lineTo(p)
            pen.closePath()
        else:
            cx, cy, rad = pts[0]
            k = 0.5523 * rad
            # 時計回りの円：上 → 右 → 下 → 左
            if kind == "cubic" and cubic_ok:
                pen.moveTo((cx, cy + rad))
                pen.curveTo((cx + k, cy + rad), (cx + rad, cy + k), (cx + rad, cy))
                pen.curveTo((cx + rad, cy - k), (cx + k, cy - rad), (cx, cy - rad))
                pen.curveTo((cx - k, cy - rad), (cx - rad, cy - k), (cx - rad, cy))
                pen.curveTo((cx - rad, cy + k), (cx - k, cy + rad), (cx, cy + rad))
            else:
                pen.moveTo((cx, cy + rad))
                pen.qCurveTo((cx + rad, cy + rad), (cx + rad, cy))
                pen.qCurveTo((cx + rad, cy - rad), (cx, cy - rad))
                pen.qCurveTo((cx - rad, cy - rad), (cx - rad, cy))
                pen.qCurveTo((cx - rad, cy + rad), (cx, cy + rad))
            pen.closePath()


def build(family: str, seed: int, cff: bool, out: Path):
    names = [".notdef", "space"] + [glyph_name(c) for c in CHARS]
    cmap = {0x20: "space"}
    metrics = {".notdef": (500, 0), "space": (280, 0)}
    outlines = {".notdef": [("poly", [(50, 0), (50, 700), (450, 700), (450, 0)])], "space": []}
    for ch in CHARS:
        r = random.Random(f"{family}:{seed}:{ord(ch)}")
        adv = advance(ch, r)
        n = glyph_name(ch)
        cmap[ord(ch)] = n
        outlines[n] = shapes(ch, adv, r)
        metrics[n] = (adv, 0)

    fb = FontBuilder(1000, isTTF=not cff)
    fb.setupGlyphOrder(names)
    fb.setupCharacterMap(cmap)
    if cff:
        charstrings = {}
        for n in names:
            pen = T2CharStringPen(metrics[n][0], None)
            draw(pen, outlines[n], cubic_ok=True)
            charstrings[n] = pen.getCharString()
        fb.setupCFF(f"{family}-Regular", {"FullName": f"{family} Regular", "FamilyName": family, "Weight": "Regular"}, charstrings, {})
    else:
        glyphs = {}
        for n in names:
            pen = TTGlyphPen(None)
            draw(pen, outlines[n], cubic_ok=False)
            glyphs[n] = pen.glyph()
        fb.setupGlyf(glyphs)
    lsb = {}
    for n in names:
        xs = [x for kind, pts in outlines[n] for x in ([p[0] for p in pts] if kind == "poly" else [pts[0][0] - pts[0][2]])]
        lsb[n] = (metrics[n][0], min(xs) if xs else 0)
    fb.setupHorizontalMetrics(lsb)
    fb.setupHorizontalHeader(ascent=880, descent=-120, lineGap=0)
    fb.setupNameTable(
        {
            "familyName": family,
            "styleName": "Regular",
            "uniqueFontIdentifier": f"pdf-editor-audit:{family}:1",
            "fullName": f"{family} Regular",
            "psName": f"{family}-Regular",
            "version": "Version 1.000",
            "copyright": "Generated by pdf-editor-audit (CC0 1.0: no rights reserved)",
            "licenseDescription": "CC0 1.0 Universal",
        }
    )
    fb.setupOS2(
        sTypoAscender=880,
        sTypoDescender=-120,
        sTypoLineGap=0,
        usWinAscent=900,
        usWinDescent=140,
        fsType=0,  # 埋め込み・編集の制限なし
        achVendID="AUDT",
        sxHeight=500,
        sCapHeight=700,
    )
    fb.setupPost(keepGlyphNames=True)
    fb.updateHead(created=0x00000000E0000000, modified=0x00000000E0000000)
    fb.font.recalcTimestamp = False
    fb.save(str(out))

    font = TTFont(str(out))
    order = font.getGlyphOrder()
    hmtx = font["hmtx"]
    info = {
        "family": family,
        "postscript": f"{family}-Regular",
        "unitsPerEm": font["head"].unitsPerEm,
        "ascent": font["hhea"].ascent,
        "descent": font["hhea"].descent,
        "bbox": [font["head"].xMin, font["head"].yMin, font["head"].xMax, font["head"].yMax],
        "glyphs": {chr(cp): {"gid": order.index(n), "name": n, "advance": hmtx[n][0]} for cp, n in sorted(font.getBestCmap().items())},
        "notdef": {"gid": 0, "name": ".notdef", "advance": hmtx[".notdef"][0]},
    }
    out.with_suffix(".json").write_text(json.dumps(info, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    if cff:
        out.with_suffix(".cff").write_bytes(font.getTableData("CFF "))


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    build("AuditSans", 1, False, out / "AuditSans.ttf")
    build("AuditSerif", 2, True, out / "AuditSerif.otf")


if __name__ == "__main__":
    main()
