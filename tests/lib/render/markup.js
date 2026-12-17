// mutool run markup.js <file> <page（1 から）>
// MuPDF が描く、文字に付ける注釈（§12.5.6.10：Highlight・Underline・StrikeOut・Squiggly）の外観を、注釈ごとに1行の JSON で
// 書き出す（tests/corpus/scenes.test.ts の「飾りの描き方」の場面が使う）。外観は MuPDF の annot.run で描かせ、道を
// 装置の座標（72dpi、左上が原点、y は下へ）の点に直す。タイルの模様（§8.7.3.2）は、模様の1つぶんを、塗る範囲
// （タイルの area）に並べて広げる。描くときの切り抜き（外観の BBox・模様を塗る四角）は、点の範囲を狭めないが、
// 模様を並べる範囲として使う。
//   { type, quads: [[x0, y0, x1, y1], ...]（装置の座標の四角。QuadPoints の4点を囲むもの）,
//     ops: [{ op: "fill" | "stroke", color, alpha, width（線の太さ：[横の倍率をかけたもの, 縦の倍率をかけたもの]）,
//             subpaths: [[[kind, x, y, ...], ...], ...]（kind：m・l・h は点1つ、c は制御点2つと終わりの点）}] }
var doc = Document.openDocument(scriptArgs[0]);
var page = doc.loadPage(parseInt(scriptArgs[1]) - 1);
var KINDS = { Highlight: 1, Underline: 1, StrikeOut: 1, Squiggly: 1 };

function apply(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}
// 道を、装置の座標の点の列にする（c は制御点2つと終わりの点）。clip（タイルの空間の [x0, y0, x1, y1]）があれば、点をその
// 中へ寄せる（模様は塗る範囲の外を描かない）
function subpaths(path, ctm, dx, dy, clip) {
  var out = [];
  var cur = null;
  var at = function (x, y) {
    var px = x + dx;
    var py = y + dy;
    if (clip) {
      px = Math.min(Math.max(px, clip[0]), clip[2]);
      py = Math.min(Math.max(py, clip[1]), clip[3]);
    }
    return apply(ctm, px, py);
  };
  path.walk({
    moveTo: function (x, y) { cur = [["m"].concat(at(x, y))]; out.push(cur); },
    lineTo: function (x, y) { cur.push(["l"].concat(at(x, y))); },
    curveTo: function (x1, y1, x2, y2, x3, y3) { cur.push(["c"].concat(at(x1, y1), at(x2, y2), at(x3, y3))); },
    closePath: function () { cur.push(["h"].concat(cur[0].slice(1))); },
  });
  return out;
}

// 注釈の外観を描かせる前に、/QuadPoints を読む（ページの座標 → 装置の座標）
// MuPDF の装置の座標は、CropBox（なければ MediaBox）の左上が原点。回したページは扱わない（場面のファイルにない）
var pageObj = page.getObject();
var box = pageObj.get("CropBox");
if (!box || !box.isArray()) box = pageObj.get("MediaBox");
var mx0 = Math.min(box.get(0).valueOf(), box.get(2).valueOf());
var my1 = Math.max(box.get(1).valueOf(), box.get(3).valueOf());
var rotate = pageObj.get("Rotate");
if (rotate && rotate.valueOf() % 360 !== 0) throw new Error("回したページ");
var annots = page.getAnnotations();
for (var i = 0; i < annots.length; i++) {
  var a = annots[i];
  var type = a.getType();
  if (!KINDS[type]) continue;
  var obj = a.getObject();
  var qp = obj.get("QuadPoints");
  var quads = [];
  for (var k = 0; k + 7 < qp.length; k += 8) {
    var xs = [], ys = [];
    for (var j = 0; j < 8; j += 2) {
      xs.push(qp.get(k + j).valueOf() - mx0);
      ys.push(my1 - qp.get(k + j + 1).valueOf());
    }
    quads.push([Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs), Math.max.apply(null, ys)]);
  }
  var ops = [];
  var tile = null;
  var record = function (op, path, ctm, color, alpha, width) {
    var paths = [];
    if (tile) {
      // 模様の1つぶん（タイルの空間）を、塗る範囲に並べる
      var ax0 = tile.area[0], ay0 = tile.area[1], ax1 = tile.area[2], ay1 = tile.area[3];
      // 範囲の端の丸め（MuPDF 1.27 は area の左下を -0.00006 などと出す）で、外の1つぶんを並べないよう、1/1000 だけ内へ寄せる
      var ex = tile.xstep / 1000;
      var ey = tile.ystep / 1000;
      for (var ty = Math.floor((ay0 + ey) / tile.ystep); ty * tile.ystep < ay1 - ey; ty++) {
        for (var tx = Math.floor((ax0 + ex) / tile.xstep); tx * tile.xstep < ax1 - ex; tx++) {
          paths = paths.concat(subpaths(path, tile.ctm, tx * tile.xstep, ty * tile.ystep, tile.area));
        }
      }
    } else {
      paths = subpaths(path, ctm, 0, 0, null);
    }
    var w = width === undefined ? null : [Math.abs(width * Math.sqrt(ctm[0] * ctm[0] + ctm[1] * ctm[1])), Math.abs(width * Math.sqrt(ctm[2] * ctm[2] + ctm[3] * ctm[3]))];
    ops.push({ op: op, color: color, alpha: alpha, width: w, subpaths: paths });
  };
  var dev = {
    fillPath: function (path, evenOdd, ctm, cs, color, alpha) { record("fill", path, ctm, color, alpha); },
    strokePath: function (path, stroke, ctm, cs, color, alpha) { record("stroke", path, ctm, color, alpha, stroke.lineWidth); },
    beginTile: function (area, view, xstep, ystep, ctm, id) {
      tile = { area: area, xstep: xstep, ystep: ystep, ctm: ctm };
      return 0;
    },
    endTile: function () { tile = null; },
  };
  a.run(dev, [1, 0, 0, 1, 0, 0]);
  print(JSON.stringify({ type: type, quads: quads, ops: ops }));
}
