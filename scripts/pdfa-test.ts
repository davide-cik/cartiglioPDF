// PDF/A conversion test: builds a set of "difficult" PDFs, converts them with
// src/pdfa.ts and writes the results to test-out/ for veraPDF (see
// .github/workflows/pdfa.yml). Run: node scripts/pdfa-test.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import {
  PDFDocument,
  PDFName,
  PDFString,
  StandardFonts,
  degrees,
  rgb,
  cmyk,
  pushGraphicsState,
  popGraphicsState,
  setFillingCmykColor,
  rectangle,
  fill,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { convertToPdfA, PdfaError } from "../src/pdfa.ts";
import { flatten } from "../src/flatten.ts";

const OUT = "test-out";
mkdirSync(`${OUT}/input`, { recursive: true });
mkdirSync(`${OUT}/pdfa`, { recursive: true });
const fontDir = "public/fonts/";
const loadFont = async (f: string) => new Uint8Array(readFileSync(fontDir + f));
const cmykProfile = new Uint8Array(readFileSync("node_modules/pdfjs-dist/iccs/CGATS001Compat-v2-micro.icc"));

// tiny PNG (RGBA 2x2) built by hand, with transparency → SMask
function png(): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, 2);
  dv.setUint32(4, 2);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Uint8Array.from([0, 255, 0, 0, 255, 0, 0, 255, 128, 0, 0, 255, 0, 0, 0, 255, 255, 0, 64]);
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const res = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    res.set(p, o);
    o += p.length;
  }
  return res;
}

async function kitchenSink(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle("Prova PDF/A àèìòù");
  doc.setAuthor("Davide Giansoldati");
  doc.setSubject("Test di conversione");
  doc.setKeywords(["pdf/a", "test"]);
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const timesB = await doc.embedFont(StandardFonts.TimesRomanBold);
  const courI = await doc.embedFont(StandardFonts.CourierOblique);
  const p1 = doc.addPage([595, 842]);
  p1.drawText("Standard fonts non incorporati: àèéìòù €", { x: 50, y: 780, size: 14, font: helv });
  p1.drawText("Times Bold — “virgolette” ‘singole’ …", { x: 50, y: 750, size: 14, font: timesB });
  p1.drawText("Courier Oblique 0123456789", { x: 50, y: 720, size: 14, font: courI });
  p1.drawRectangle({ x: 50, y: 600, width: 200, height: 60, color: rgb(1, 0.8, 0), opacity: 0.4 });
  p1.drawCircle({ x: 400, y: 630, size: 30, color: cmyk(0, 0.6, 1, 0) });
  p1.pushOperators(pushGraphicsState(), setFillingCmykColor(1, 0, 0, 0), rectangle(300, 520, 80, 40), fill(), popGraphicsState());
  const img = await doc.embedPng(png());
  p1.drawImage(img, { x: 50, y: 450, width: 80, height: 80, opacity: 0.8 });
  // form
  const form = doc.getForm();
  const tf = form.createTextField("nome");
  tf.setText("Mario Rossi");
  tf.addToPage(p1, { x: 50, y: 380, width: 200, height: 24 });
  const cb = form.createCheckBox("ok");
  cb.check();
  cb.addToPage(p1, { x: 270, y: 382, width: 18, height: 18 });
  // annotations: URI link, Text note without appearance, file attachment
  const ctx = doc.context;
  const link = ctx.register(
    ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 300, 250, 320], Border: [0, 0, 0], A: { S: "URI", URI: PDFString.of("https://example.com") } }),
  );
  const note = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [300, 300, 320, 320], Contents: PDFString.of("nota") }));
  const jsLink = ctx.register(
    ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 260, 250, 280], A: { S: "JavaScript", JS: PDFString.of("app.alert(1)") } }),
  );
  const annots = p1.node.Annots() ?? ctx.obj([]);
  annots.push(link);
  annots.push(note);
  annots.push(jsLink);
  p1.node.set(PDFName.of("Annots"), annots);
  // JavaScript open action + names, attachment
  doc.catalog.set(PDFName.of("OpenAction"), ctx.obj({ S: "JavaScript", JS: PDFString.of("app.alert('ciao')") }));
  await doc.attach(new TextEncoder().encode("allegato"), "nota.txt", { mimeType: "text/plain" });
  // second page rotated, with an embedded subset font (Type0)
  doc.registerFontkit(fontkit);
  const lib = await doc.embedFont(await loadFont("LiberationSerif-Italic.ttf"), { subset: true });
  const p2 = doc.addPage([595, 842]);
  p2.setRotation(degrees(90));
  p2.drawText("Font incorporato in subset: Ωμέγα Привет ĞŞ", { x: 50, y: 700, size: 16, font: lib });
  return doc.save();
}

async function arialNotEmbedded(): Promise<Uint8Array> {
  // TrueType "Arial" referenced but not embedded, as Office often does
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 200]);
  const ctx = doc.context;
  const font = ctx.register(
    ctx.obj({ Type: "Font", Subtype: "TrueType", BaseFont: "Arial,Bold", FirstChar: 32, LastChar: 32, Widths: [278], Encoding: "WinAnsiEncoding" }),
  );
  page.node.setFontDictionary(PDFName.of("F1"), font);
  const content = ctx.flateStream("BT /F1 18 Tf 30 100 Td (Arial non incorporato) Tj ET");
  page.node.set(PDFName.of("Contents"), ctx.register(content));
  return doc.save();
}

async function symbolFont(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const f = await doc.embedFont(StandardFonts.Symbol);
  doc.addPage([300, 200]).drawText("αβγ", { x: 30, y: 100, size: 20, font: f });
  return doc.save();
}

let failed = false;
const cases: [string, () => Promise<Uint8Array>, "ok" | "error"][] = [
  ["kitchen-sink", kitchenSink, "ok"],
  ["arial-not-embedded", arialNotEmbedded, "ok"],
  ["symbol-font", symbolFont, "error"],
];
try {
  cases.push(["sample", async () => new Uint8Array(readFileSync("testdata/sample.pdf")), "ok"]);
  readFileSync("testdata/sample.pdf");
} catch {
  cases.pop();
}

// What the app saves after edits: overlay text (embedded Liberation) and a
// multiply-blended highlight, written by src/flatten.ts.
async function edited(): Promise<Uint8Array> {
  const base = await kitchenSink();
  const doc = await PDFDocument.load(base);
  const viewports = doc.getPages().map((p) => {
    const { width, height } = p.getSize();
    return { rotation: 0, width, height, convertToPdfPoint: (x: number, y: number) => [x, height - y] } as any;
  });
  const objs: any[] = [
    { id: "t1", page: 0, type: "text", x: 60, y: 120, text: "Aggiunto: àèìòù € Ωμέγα Привет\nseconda riga", size: 14, font: "Helvetica", bold: true, italic: false, color: "#a01020" },
    { id: "t2", page: 0, type: "text", x: 60, y: 170, text: "Courier aggiunto", size: 12, font: "Courier", bold: false, italic: false, color: "#000000" },
    { id: "r1", page: 0, type: "rect", x: 55, y: 115, w: 300, h: 22, fill: "#ffe600", stroke: null, lineWidth: 0, opacity: 0.4, multiply: true },
  ];
  return flatten(base, objs, viewports, loadFont);
}
cases.push(["edited", edited, "ok"]);

for (const [name, make, expect] of cases) {
  const input = await make();
  writeFileSync(`${OUT}/input/${name}.pdf`, input);
  try {
    const { bytes, changes } = await convertToPdfA(input, { loadFont, cmykProfile });
    writeFileSync(`${OUT}/pdfa/${name}.pdf`, bytes);
    console.log(`${name}: convertito (${bytes.length} byte)${changes.length ? "\n  - " + changes.join("\n  - ") : ""}`);
    if (expect === "error") {
      console.log(`::error::${name}: doveva fallire ma è stato convertito`);
      failed = true;
    }
  } catch (e) {
    if (e instanceof PdfaError && expect === "error") console.log(`${name}: rifiutato come previsto (${e.problems.join("; ")})`);
    else {
      console.log(`::error::${name}: ${e instanceof Error ? e.message : e}`);
      failed = true;
    }
  }
}
process.exit(failed ? 1 : 0);
