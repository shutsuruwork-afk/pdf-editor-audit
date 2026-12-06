// 文字の取り出し：どの字が、どこに描かれるか。
// 根拠1：§9.3（テキスト状態：Tc・Tw・Tz・TL・Tf・Tr・Ts）、§9.4.2（Td・TD・Tm・T*）、§9.4.3（Tj・'・"・TJ）、
//        §9.4.4（Trm = [Tfs×Th 0 0 Tfs 0 Trise] × Tm × CTM、字の送り tx = ((w0 − Tj/1000) × Tfs + Tc + Tw) × Th、
//        Tw は1バイトのコード 32 にだけかかる）、§8.3.4・§8.4.4（cm）、§8.10.1（フォームの /Matrix）、
//        §9.6.2（/Widths は 1000 分の1の単位）、§9.6.4（Type 3 は /Widths を FontMatrix で移す）、
//        §9.6.5 と附属書D（WinAnsi・MacRoman の符号と字の名前、/Differences）、§9.10.2（字の名前から Unicode。
//        附属書D の名前は Adobe Glyph List の対応）。
// 期待値は、監査役がこの節どおりに書いたテキスト状態の計算（下の Model）で求める。
import { describe, expect, it } from "vitest";
import { PdfDocument, TextExtractor } from "@pdf-editor/core";
import { streamObject, writePdf, type Part } from "../lib/pdfwrite";
import { rng } from "../lib/util";

type M = [number, number, number, number, number, number];
const I: M = [1, 0, 0, 1, 0, 0];
/** 行ベクトルの約束（§8.3.4）での積 a × b */
const mul = (a: M, c: M): M => [
  a[0] * c[0] + a[1] * c[2],
  a[0] * c[1] + a[1] * c[3],
  a[2] * c[0] + a[3] * c[2],
  a[2] * c[1] + a[3] * c[3],
  a[4] * c[0] + a[5] * c[2] + c[4],
  a[4] * c[1] + a[5] * c[3] + c[5],
];

// --- 書体 ---------------------------------------------------------------------
interface FontSpec {
  name: string;
  /** 使ってよいコードと、その Unicode（附属書D の符号表と字の名前の対応から） */
  codes: Map<number, string>;
  /** テキスト空間での送り w0 */
  w0: (code: number) => number;
  objects: (num: (k: string) => number) => Part[][];
}

const ASCII = new Map<number, string>();
for (let c = 32; c <= 126; c++) ASCII.set(c, String.fromCharCode(c));
const widthOf = (code: number, salt: number) => 250 + ((code * 37 + salt * 11) % 500);
const widthsArray = (salt: number) => `[${Array.from({ length: 224 }, (_, i) => widthOf(32 + i, salt)).join(" ")}]`;
const descriptor = (name: string) =>
  `<< /Type /FontDescriptor /FontName /${name} /Flags 32 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>`;

// F1：Type 1（埋め込みなし・標準14書体でない名前）、WinAnsi に /Differences を重ねる
const F1_DIFF: [number, string, string][] = [
  [160, "Euro", "€"], [161, "eacute", "é"], [162, "germandbls", "ß"], [163, "Aring", "Å"],
  [164, "ydieresis", "ÿ"], [165, "emdash", "—"], [166, "quotedblleft", "“"], [167, "bullet", "•"],
];
const F1: FontSpec = {
  name: "F1",
  codes: new Map([...ASCII, ...F1_DIFF.map(([c, , u]) => [c, u] as [number, string])]),
  w0: (c) => widthOf(c, 1) / 1000,
  objects: (num) => [
    [`<< /Type /Font /Subtype /Type1 /BaseFont /AuditSans /FirstChar 32 /LastChar 255 /Widths ${widthsArray(1)} ` +
      `/FontDescriptor ${num("F1d")} 0 R /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding ` +
      `/Differences [160 ${F1_DIFF.map(([, n]) => `/${n}`).join(" ")}] >> >>`],
    [descriptor("AuditSans")],
  ],
};

// F2：TrueType（埋め込みなし）、MacRomanEncoding（附属書D の Mac の列）
const MAC: [number, string][] = [[0x81, "Å"], [0x8e, "é"], [0xa7, "ß"], [0xd8, "ÿ"], [0xd1, "—"], [0xd2, "“"], [0xa5, "•"]];
const F2: FontSpec = {
  name: "F2",
  codes: new Map([...ASCII, ...MAC]),
  w0: (c) => widthOf(c, 2) / 1000,
  objects: (num) => [
    [`<< /Type /Font /Subtype /TrueType /BaseFont /AuditSerif /FirstChar 32 /LastChar 255 /Widths ${widthsArray(2)} ` +
      `/FontDescriptor ${num("F2d")} 0 R /Encoding /MacRomanEncoding >>`],
    [descriptor("AuditSerif")],
  ],
};

// F3：Type 1、WinAnsiEncoding の上半分（附属書D の Win の列）
const WIN: [number, string][] = [[0x80, "€"], [0xe9, "é"], [0xdf, "ß"], [0xc5, "Å"], [0xff, "ÿ"], [0x97, "—"], [0x93, "“"], [0x95, "•"]];
const F3: FontSpec = {
  name: "F3",
  codes: new Map([...ASCII, ...WIN]),
  w0: (c) => widthOf(c, 3) / 1000,
  objects: (num) => [
    [`<< /Type /Font /Subtype /Type1 /BaseFont /AuditMono /FirstChar 32 /LastChar 255 /Widths ${widthsArray(3)} ` +
      `/FontDescriptor ${num("F3d")} 0 R /Encoding /WinAnsiEncoding >>`],
    [descriptor("AuditMono")],
  ],
};

// F4：Type 3。FontMatrix は 1/500、字の名前は /Differences（a〜e と space）
const T3_NAMES: [number, string, string][] = [[32, "space", " "], [97, "a", "a"], [98, "b", "b"], [99, "c", "c"], [100, "d", "d"], [101, "e", "e"]];
const T3_WIDTHS = new Map(T3_NAMES.map(([c], i) => [c, 300 + i * 70]));
const F4: FontSpec = {
  name: "F4",
  codes: new Map(T3_NAMES.map(([c, , u]) => [c, u])),
  w0: (c) => T3_WIDTHS.get(c)! * 0.002,
  objects: (num) => [
    [`<< /Type /Font /Subtype /Type3 /FontBBox [0 0 500 500] /FontMatrix [0.002 0 0 0.002 0 0] ` +
      `/CharProcs << ${T3_NAMES.map(([, n]) => `/${n} ${num(`p_${n}`)} 0 R`).join(" ")} >> ` +
      `/Encoding << /Type /Encoding /Differences [32 /space 97 /a /b /c /d /e] >> /FirstChar 32 /LastChar 101 ` +
      `/Widths [${Array.from({ length: 70 }, (_, i) => T3_WIDTHS.get(32 + i) ?? 0).join(" ")}] /Resources << >> >>`],
    ...T3_NAMES.map(([c]) => streamObject("", `${T3_WIDTHS.get(c)} 0 0 0 ${T3_WIDTHS.get(c)} 400 d1 0 0 m 100 0 l 100 400 l h f`)),
  ],
};

const FONTS = [F1, F2, F3, F4];

// --- 監査役のテキスト状態の計算（§9.3・§9.4） -------------------------------------
interface Expected {
  text: string;
  matrix: M;
  advance: [number, number];
  renderMode: number;
}

class Model {
  ctm: M = I;
  tm: M = I;
  tlm: M = I;
  tc = 0;
  tw = 0;
  th = 1;
  tl = 0;
  tfs = 1;
  trise = 0;
  tr = 0;
  font: FontSpec = F1;
  readonly out: Expected[] = [];
  private stack: { ctm: M; tc: number; tw: number; th: number; tl: number; tfs: number; trise: number; tr: number; font: FontSpec }[] = [];

  q() {
    this.stack.push({ ctm: this.ctm, tc: this.tc, tw: this.tw, th: this.th, tl: this.tl, tfs: this.tfs, trise: this.trise, tr: this.tr, font: this.font });
  }
  Q() {
    Object.assign(this, this.stack.pop()!);
  }
  cm(m: M) {
    this.ctm = mul(m, this.ctm);
  }
  BT() {
    this.tm = I;
    this.tlm = I;
  }
  Td(tx: number, ty: number) {
    this.tlm = mul([1, 0, 0, 1, tx, ty], this.tlm);
    this.tm = this.tlm;
  }
  TD(tx: number, ty: number) {
    this.tl = -ty;
    this.Td(tx, ty);
  }
  Tm(m: M) {
    this.tm = m;
    this.tlm = m;
  }
  Tstar() {
    this.Td(0, -this.tl);
  }
  show(codes: number[]) {
    for (const code of codes) {
      const trm = mul(mul([this.tfs * this.th, 0, 0, this.tfs, 0, this.trise], this.tm), this.ctm);
      const tx = (this.font.w0(code) * this.tfs + this.tc + (code === 32 ? this.tw : 0)) * this.th;
      const userM = mul(this.tm, this.ctm);
      this.out.push({ text: this.font.codes.get(code)!, matrix: trm, advance: [tx * userM[0], tx * userM[1]], renderMode: this.tr });
      this.tm = mul([1, 0, 0, 1, tx, 0], this.tm);
    }
  }
  adjust(n: number) {
    this.tm = mul([1, 0, 0, 1, (-n / 1000) * this.tfs * this.th, 0], this.tm);
  }
}

// --- 乱数で命令の列を作る ----------------------------------------------------------
const num = (r: () => number, lo: number, hi: number, digits = 2) => Number((lo + r() * (hi - lo)).toFixed(digits));
const fmt = (x: number) => {
  const s = x.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
};

function stringOf(r: () => number, font: FontSpec): { codes: number[]; text: string } {
  const all = [...font.codes.keys()];
  const n = 1 + Math.floor(r() * 8);
  const codes = Array.from({ length: n }, () => (r() < 0.15 && font.codes.has(32) ? 32 : all[Math.floor(r() * all.length)]!));
  if (r() < 0.3) return { codes, text: `<${codes.map((c) => c.toString(16).padStart(2, "0")).join("")}>` };
  let s = "(";
  for (const c of codes) {
    if (c === 0x28 || c === 0x29 || c === 0x5c) s += `\\${String.fromCharCode(c)}`;
    else if (c < 0x20 || c > 0x7e) s += `\\${c.toString(8).padStart(3, "0")}`;
    else s += String.fromCharCode(c);
  }
  return { codes, text: `${s})` };
}

function page(seed: number): { content: string; expected: Expected[] } {
  const r = rng(seed);
  const m = new Model();
  const lines: string[] = [];
  const emit = (s: string) => lines.push(s);
  const setFont = () => {
    m.font = FONTS[Math.floor(r() * FONTS.length)]!;
    m.tfs = r() < 0.1 ? -num(r, 6, 20) : num(r, 6, 30);
    emit(`/${m.font.name} ${fmt(m.tfs)} Tf`);
  };
  for (let block = 0; block < 4; block++) {
    emit("q");
    m.q();
    if (r() < 0.7) {
      const a = Math.PI * 2 * r();
      const s = num(r, 0.5, 2);
      const cm: M = [Number((s * Math.cos(a)).toFixed(4)), Number((s * Math.sin(a)).toFixed(4)), Number((-s * Math.sin(a)).toFixed(4)), Number((s * Math.cos(a)).toFixed(4)), num(r, -100, 300), num(r, -100, 300)];
      emit(`${cm.map(fmt).join(" ")} cm`);
      m.cm(cm);
    }
    emit("BT");
    m.BT();
    setFont();
    for (let k = 0; k < 25; k++) {
      const op = r();
      if (op < 0.06) {
        const v = num(r, -2, 4);
        emit(`${fmt(v)} Tc`);
        m.tc = v;
      } else if (op < 0.12) {
        const v = num(r, -3, 8);
        emit(`${fmt(v)} Tw`);
        m.tw = v;
      } else if (op < 0.16) {
        const v = num(r, 30, 200, 1);
        emit(`${fmt(v)} Tz`);
        m.th = v / 100;
      } else if (op < 0.2) {
        const v = num(r, 5, 30);
        emit(`${fmt(v)} TL`);
        m.tl = v;
      } else if (op < 0.24) {
        const v = num(r, -5, 5);
        emit(`${fmt(v)} Ts`);
        m.trise = v;
      } else if (op < 0.27) {
        const v = Math.floor(r() * 8);
        emit(`${v} Tr`);
        m.tr = v;
      } else if (op < 0.31) {
        setFont();
      } else if (op < 0.37) {
        const x = num(r, -50, 200), y = num(r, -50, 50);
        emit(`${fmt(x)} ${fmt(y)} Td`);
        m.Td(x, y);
      } else if (op < 0.41) {
        const x = num(r, -50, 200), y = num(r, -50, 50);
        emit(`${fmt(x)} ${fmt(y)} TD`);
        m.TD(x, y);
      } else if (op < 0.45) {
        const t: M = [num(r, -2, 2), num(r, -1, 1), num(r, -1, 1), num(r, -2, 2), num(r, 0, 500), num(r, 0, 700)];
        emit(`${t.map(fmt).join(" ")} Tm`);
        m.Tm(t);
      } else if (op < 0.49) {
        emit("T*");
        m.Tstar();
      } else if (op < 0.65) {
        const s = stringOf(r, m.font);
        emit(`${s.text} Tj`);
        m.show(s.codes);
      } else if (op < 0.71) {
        const s = stringOf(r, m.font);
        emit(`${s.text} '`);
        m.Tstar();
        m.show(s.codes);
      } else if (op < 0.77) {
        const aw = num(r, -2, 5), ac = num(r, -1, 2);
        const s = stringOf(r, m.font);
        emit(`${fmt(aw)} ${fmt(ac)} ${s.text} "`);
        m.tw = aw;
        m.tc = ac;
        m.Tstar();
        m.show(s.codes);
      } else {
        const parts: string[] = [];
        const n = 1 + Math.floor(r() * 5);
        for (let j = 0; j < n; j++) {
          if (r() < 0.5) {
            const s = stringOf(r, m.font);
            parts.push(s.text);
            m.show(s.codes);
          } else {
            const adj = num(r, -400, 600, 0);
            parts.push(fmt(adj));
            m.adjust(adj);
          }
        }
        emit(`[${parts.join(" ")}] TJ`);
      }
    }
    emit("ET");
    emit("Q");
    m.Q();
  }
  // フォーム XObject の中の字（§8.10.1：CTM = /Matrix × 呼んだときの CTM）
  emit("q 1 0 0 1 30 40 cm /Fm1 Do Q");
  m.q();
  m.cm([1, 0, 0, 1, 30, 40]);
  m.cm(FORM_MATRIX);
  m.BT();
  m.font = F1;
  m.tfs = 11;
  m.tc = 0; // フォームの中の Tc・Tw などは呼んだときの値を受け継ぐ。期待値を単純にするため、フォームで設定し直す
  m.tw = 0;
  m.th = 1;
  m.trise = 0;
  m.tr = 0;
  m.Td(5, 7);
  m.show([...FORM_TEXT].map((c) => c.charCodeAt(0)));
  m.Q();
  return { content: lines.join("\n"), expected: m.out };
}

const FORM_MATRIX: M = [0.8, 0.2, -0.2, 0.8, 10, 20];
const FORM_TEXT = "Form text";

function buildPdf(content: string): Uint8Array {
  const order: string[] = ["catalog", "pages", "page", "content", "form"];
  const extra: Record<string, Part[]> = {};
  const fontRoots: Record<string, number> = {};
  // 番号を決める
  const pending: [string, Part[]][] = [];
  const index = (k: string) => {
    let i = order.indexOf(k);
    if (i < 0) {
      order.push(k);
      i = order.length - 1;
    }
    return i + 1;
  };
  for (const f of FONTS) {
    const objs = f.objects((k) => index(`${f.name}:${k}`));
    fontRoots[f.name] = index(`${f.name}:root`);
    pending.push([`${f.name}:root`, objs[0]!]);
    objs.slice(1).forEach((o, i) => {
      // 2つ目以降は、objects の中で num() を呼んだ順の名前に対応させる
      const key = order.filter((k) => k.startsWith(`${f.name}:`) && k !== `${f.name}:root`)[i]!;
      pending.push([key, o]);
    });
  }
  for (const [k, o] of pending) extra[k] = o;
  const fontsDict = `<< ${FONTS.map((f) => `/${f.name} ${fontRoots[f.name]} 0 R`).join(" ")} >>`;
  const objects: Part[][] = order.map((k) => {
    switch (k) {
      case "catalog":
        return [`<< /Type /Catalog /Pages ${index("pages")} 0 R >>`];
      case "pages":
        return [`<< /Type /Pages /Kids [${index("page")} 0 R] /Count 1 >>`];
      case "page":
        return [`<< /Type /Page /Parent ${index("pages")} 0 R /MediaBox [0 0 612 792] /Contents ${index("content")} 0 R ` +
          `/Resources << /Font ${fontsDict} /XObject << /Fm1 ${index("form")} 0 R >> >> >>`];
      case "content":
        return streamObject("", content);
      case "form":
        return streamObject(
          `/Type /XObject /Subtype /Form /BBox [0 0 300 100] /Matrix [${FORM_MATRIX.join(" ")}] /Resources << /Font ${fontsDict} >>`,
          `BT /F1 11 Tf 0 Tc 0 Tw 100 Tz 0 Ts 0 Tr 5 7 Td (${FORM_TEXT}) Tj ET`,
        );
      default:
        return extra[k]!;
    }
  });
  return writePdf(objects);
}

const close = (a: number, e: number) => Math.abs(a - e) <= 1e-6 * Math.max(1, Math.abs(e));

describe("文字の取り出し（§9.3・§9.4・§9.6・§9.10.2）", () => {
  it("乱数で作った 40 ページで、どの字も、作ったとおりの Unicode・位置（Trm）・送り・描画モードになる（種 20261207）", () => {
    for (let k = 0; k < 40; k++) {
      const { content, expected } = page(20261207 + k);
      const doc = PdfDocument.load(buildPdf(content));
      const [p] = doc.getPages();
      const got = new TextExtractor(doc).page(p!.dict);
      const ours = got.chars.map((c) => ({ text: c.text, matrix: [...c.matrix], advance: [...c.advance], renderMode: c.renderMode }));
      const where = `ページ ${k}\n${content.slice(0, 600)}`;
      expect(ours.map((c) => c.text).join(""), where).toBe(expected.map((c) => c.text).join(""));
      expect(ours.length, where).toBe(expected.length);
      ours.forEach((c, i) => {
        const e = expected[i]!;
        const ok = c.matrix.every((v, j) => close(v, e.matrix[j]!)) && c.advance.every((v, j) => close(v, e.advance[j]!));
        if (!ok) expect({ i, text: c.text, matrix: c.matrix, advance: c.advance }, where).toEqual({ i, text: e.text, matrix: e.matrix, advance: e.advance });
        expect(c.renderMode, `${where}\n字 ${i}`).toBe(e.renderMode);
      });
      expect(got.complete).toBe(true);
    }
  });
});
