// 根拠1：ISO 32000-2:2020 §7.2（字句）・§7.3（オブジェクト）・§7.5.2（ヘッダ）。
// 期待値は仕様の本文と例から作る。実装の挙動に合わせて変えない。
import { describe, expect, it } from "vitest";
import { PdfDict, parseObject, readPdfVersion, type PdfObject } from "@pdf-editor/core";
import { D, N, R, S, SH, b, plain, type Plain } from "../lib/util";

const p = (s: string): Plain => plain(parseObject(b(s)));

/** 仕様上その値にならないことだけを求める（不正な入力をどう扱うかは仕様が定めない）。 */
function notParsedAs(src: string, unwanted: PdfObject) {
  let got: PdfObject | undefined;
  try {
    got = parseObject(b(src));
  } catch {
    return;
  }
  expect(got).not.toEqual(unwanted);
}

describe("§7.2.3 空白と区切り文字", () => {
  it("6種の空白（NUL, HT, LF, FF, CR, SP）はどれも区切りになる", () => {
    expect(p("[1\x002\t3\n4\x0c5\r6 7]")).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
  it("空白の連続は1つの空白と同じ", () => {
    expect(p("[1 \r\n\t\x00 \x0c 2]")).toEqual([1, 2]);
  });
  it("区切り文字は空白なしでトークンを終える", () => {
    expect(p("[/A/B(c)<64>[1]<</K 1>>]")).toEqual([N("A"), N("B"), S("c"), S("d"), [1], D({ K: 1 })]);
  });
  it("先頭の空白は読み飛ばす", () => {
    expect(p(" \r\n\t42")).toEqual(42);
  });
});

describe("§7.2.4 コメント", () => {
  it("% から行末まではコメントで、空白1つとして扱う", () => {
    expect(p("[1% comment ( /%) blah blah blah\n2]")).toEqual([1, 2]);
  });
  it("CR だけの行末でもコメントは終わる", () => {
    expect(p("[1%c\r2]")).toEqual([1, 2]);
  });
  it("コメントは直前のトークンを終える", () => {
    expect(p("[/A%c\n/B]")).toEqual([N("A"), N("B")]);
    expect(p("[true%c\nfalse]")).toEqual([true, false]);
  });
  it("文字列の中の % はコメントではない", () => {
    expect(p("(a%b)")).toEqual(S("a%b"));
  });
  it("オブジェクトの前のコメントは読み飛ばす", () => {
    expect(p("%first\n%second\r\n7")).toEqual(7);
  });
});

describe("§7.3.2 真偽値", () => {
  it("true と false", () => {
    expect(p("true")).toBe(true);
    expect(p("false")).toBe(false);
  });
  it("キーワードは大文字小文字を区別する", () => {
    notParsedAs("True", true);
    notParsedAs("FALSE", false);
  });
});

describe("§7.3.3 数値", () => {
  it("整数の例", () => {
    expect(p("[123 43445 +17 -98 0]")).toEqual([123, 43445, 17, -98, 0]);
  });
  it("実数の例", () => {
    expect(p("[34.5 -3.62 +123.6 4. -.002 0.0]")).toEqual([34.5, -3.62, 123.6, 4, -0.002, 0]);
  });
  it("先頭の0は値を変えない", () => {
    expect(p("[007 00.5]")).toEqual([7, 0.5]);
  });
});

describe("§7.3.4.2 リテラル文字列", () => {
  it("仕様の例", () => {
    expect(p("(This is a string)")).toEqual(S("This is a string"));
    expect(p("(Strings may contain balanced parentheses ( ) and\nspecial characters (*!&}^% and so on).)")).toEqual(
      S("Strings may contain balanced parentheses ( ) and\nspecial characters (*!&}^% and so on)."),
    );
    expect(p("()")).toEqual(S(""));
    expect(p("(It has zero (0) length.)")).toEqual(S("It has zero (0) length."));
  });
  it("表3のエスケープ", () => {
    expect(p("(\\n\\r\\t\\b\\f\\(\\)\\\\)")).toEqual(S("\n\r\t\b\f()\\"));
  });
  it("エスケープした括弧は対にならなくてよい", () => {
    expect(p("(a\\)b)")).toEqual(S("a)b"));
    expect(p("(a\\(b)")).toEqual(S("a(b"));
  });
  it("入れ子の括弧", () => {
    expect(p("(a(b(c)d)e)")).toEqual(S("a(b(c)d)e"));
  });
  it("\\ddd は8進で1〜3桁", () => {
    expect(p("(\\53)")).toEqual(S("+"));
    expect(p("(\\053)")).toEqual(S("+"));
    expect(p("(\\0053)")).toEqual(S("\x053"));
    expect(p("(\\5)")).toEqual(S("\x05"));
    expect(p("(\\7a)")).toEqual(S("\x07a"));
    expect(p("(\\101\\102)")).toEqual(S("AB"));
  });
  it("8進の上位の桁あふれは無視する", () => {
    expect(p("(\\777)")).toEqual(SH("ff"));
    expect(p("(\\400)")).toEqual(SH("00"));
  });
  it("表3にない文字の前の \\ は無視する", () => {
    expect(p("(\\q\\8\\9)")).toEqual(S("q89"));
  });
  it("\\ と行末は行の継続で、どちらも文字列に入らない", () => {
    expect(p("(These \\\ntwo strings \\\rare the same \\\r\none.)")).toEqual(S("These two strings are the same one."));
  });
  it("エスケープしない行末（CR・LF・CRLF）は LF 1つになる", () => {
    expect(p("(a\rb\nc\r\nd)")).toEqual(S("a\nb\nc\nd"));
    expect(p("(a\n\rb)")).toEqual(S("a\n\nb"));
  });
  it("\\r と \\n で書いた改行は変えない", () => {
    expect(p("(a\\r\\nb)")).toEqual(S("a\r\nb"));
  });
  it("任意のバイトをそのまま持てる", () => {
    let all = "";
    for (let i = 0; i < 256; i++) if (i !== 0x28 && i !== 0x29 && i !== 0x5c && i !== 0x0d) all += String.fromCharCode(i);
    expect(p(`(${all})`)).toEqual(S(all));
  });
});

describe("§7.3.4.3 16進文字列", () => {
  it("仕様の例", () => {
    expect(p("<4E6F762073686D6F7A206B6120706F702E>")).toEqual(S("Nov shmoz ka pop."));
  });
  it("大文字・小文字どちらの16進数字も読む", () => {
    expect(p("<aBcDeF>")).toEqual(SH("abcdef"));
  });
  it("空白は無視する", () => {
    expect(p("<90 1F\r\nA3\t\x0c\x00>")).toEqual(SH("901fa3"));
  });
  it("奇数桁なら最後の桁の後に 0 を補う", () => {
    expect(p("<901FA>")).toEqual(SH("901fa0"));
    expect(p("<7>")).toEqual(SH("70"));
  });
  it("空の16進文字列", () => {
    expect(p("<>")).toEqual(S(""));
  });
});

describe("§7.3.5 名前", () => {
  it("表4の例", () => {
    expect(p("/Name1")).toEqual(N("Name1"));
    expect(p("/ASomewhatLongerName")).toEqual(N("ASomewhatLongerName"));
    expect(p("/A;Name_With-Various***Characters?")).toEqual(N("A;Name_With-Various***Characters?"));
    expect(p("/1.2")).toEqual(N("1.2"));
    expect(p("/$$")).toEqual(N("$$"));
    expect(p("/@pattern")).toEqual(N("@pattern"));
    expect(p("/.notdef")).toEqual(N(".notdef"));
    expect(p("/Lime#20Green")).toEqual(N("Lime Green"));
    expect(p("/paired#28#29parentheses")).toEqual(N("paired()parentheses"));
    expect(p("/The_Key_of_F#23_Minor")).toEqual(N("The_Key_of_F#_Minor"));
    expect(p("/A#42")).toEqual(N("AB"));
  });
  it("#xx は大文字・小文字どちらの16進数字も読む", () => {
    expect(p("/#4a#4B")).toEqual(N("JK"));
  });
  it("#xx で任意のバイト（0x80 以上を含む）を表せる", () => {
    expect(p("/#e3#81#82")).toEqual(N("\xe3\x81\x82"));
  });
  it("/ だけの名前は空の名前", () => {
    expect(p("[/ /A]")).toEqual([N(""), N("A")]);
  });
  it("名前は大文字小文字を区別する", () => {
    expect(p("<</A 1 /a 2>>")).toEqual(D({ A: 1, a: 2 }));
  });
  it("名前の文字と、#xx で書いた同じ文字は同じ名前", () => {
    expect(p("/#41")).toEqual(p("/A"));
  });
});

describe("§7.3.6 配列", () => {
  it("仕様の例", () => {
    expect(p("[549 3.14 false (Ralph) /SomeName]")).toEqual([549, 3.14, false, S("Ralph"), N("SomeName")]);
  });
  it("空の配列と入れ子", () => {
    expect(p("[]")).toEqual([]);
    expect(p("[[1] [[]] [[2 [3]]]]")).toEqual([[1], [[]], [[2, [3]]]]);
  });
  it("配列の要素の null は残る", () => {
    expect(p("[null 1 null]")).toEqual([null, 1, null]);
  });
});

describe("§7.3.7 辞書", () => {
  it("仕様の例", () => {
    const src =
      "<< /Type /Example\n/Subtype /DictionaryExample\n/Version 0.01\n/IntegerItem 12\n" +
      "/StringItem (a string)\n/Subdictionary << /Item1 0.4\n/Item2 true\n/LastItem (not!)\n" +
      "/VeryLastItem (OK)\n>>\n>>";
    expect(p(src)).toEqual(
      D({
        Type: N("Example"),
        Subtype: N("DictionaryExample"),
        Version: 0.01,
        IntegerItem: 12,
        StringItem: S("a string"),
        Subdictionary: D({ Item1: 0.4, Item2: true, LastItem: S("not!"), VeryLastItem: S("OK") }),
      }),
    );
  });
  it("空の辞書", () => {
    expect(p("<<>>")).toEqual(D({}));
  });
  it("値が null の項目は、項目がないのと同じ", () => {
    const d = parseObject(b("<< /A null /B 1 >>")) as PdfDict;
    expect(d).toBeInstanceOf(PdfDict);
    expect([...d.map.keys()]).toEqual(["B"]);
    expect(d.get("A") ?? null).toBeNull();
  });
  it("値には任意のオブジェクトを置ける", () => {
    expect(p("<</A[1 2]/B<</C<00>>>/D 3 0 R/E/F>>")).toEqual(
      D({ A: [1, 2], B: D({ C: SH("00") }), D: R(3, 0), E: N("F") }),
    );
  });
  it("キーは #xx を解いた名前で比べる", () => {
    expect(p("<</#41 1>>")).toEqual(D({ A: 1 }));
  });
});

describe("§7.3.9 null", () => {
  it("null", () => {
    expect(p("null")).toBeNull();
  });
  it("キーワードは大文字小文字を区別する", () => {
    notParsedAs("Null", null);
  });
});

describe("§7.3.10 間接参照", () => {
  it("「番号 世代 R」は参照", () => {
    expect(p("12 0 R")).toEqual(R(12, 0));
    expect(p("12 3 R")).toEqual(R(12, 3));
  });
  it("配列の中の参照と整数を区別する", () => {
    expect(p("[1 0 R 2 0 R]")).toEqual([R(1, 0), R(2, 0)]);
    expect(p("[1 2 3]")).toEqual([1, 2, 3]);
    expect(p("[1 0 2 0 R]")).toEqual([1, 0, R(2, 0)]);
    expect(p("[1 0 R 5]")).toEqual([R(1, 0), 5]);
    expect(p("[1 0]")).toEqual([1, 0]);
  });
  it("トークンの間は任意の空白・コメントでよい", () => {
    expect(p("[7\r\n0%c\nR]")).toEqual([R(7, 0)]);
  });
  it("辞書の値の参照", () => {
    expect(p("<</Parent 3 0 R/Count 2>>")).toEqual(D({ Parent: R(3, 0), Count: 2 }));
  });
});

describe("§7.5.2 ファイルヘッダ", () => {
  it("%PDF-x.y からバージョンを読む", () => {
    expect(readPdfVersion(b("%PDF-2.0\n%\xe2\xe3\xcf\xd3\n"))).toBe("2.0");
    expect(readPdfVersion(b("%PDF-1.7\r\n"))).toBe("1.7");
    expect(readPdfVersion(b("%PDF-1.4\r"))).toBe("1.4");
  });
  it("ヘッダがなければ null", () => {
    expect(readPdfVersion(b("hello world\n"))).toBeNull();
    expect(readPdfVersion(new Uint8Array(0))).toBeNull();
  });
});

describe("読み始めの位置", () => {
  it("pos から読み始める", () => {
    expect(plain(parseObject(b("garbage 42"), 8))).toEqual(42);
  });
});
