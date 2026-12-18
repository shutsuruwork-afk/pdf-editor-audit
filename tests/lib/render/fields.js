// 根拠3：MuPDF（mutool run）で、1ページ目の記入欄（Widget）の値を読み、{ 名前: 値 } の JSON で書き出す。
// 使い方：mutool run fields.js <pdf>。mujs は ES5。
var doc = Document.openDocument(scriptArgs[0]);
var page = doc.loadPage(0);
var widgets = page.getWidgets();
var out = {};
for (var i = 0; i < widgets.length; i++) {
  var w = widgets[i];
  var obj = w.getObject();
  var name = obj.get("T").asString();
  out[name] = w.getValue();
}
print(JSON.stringify(out));
