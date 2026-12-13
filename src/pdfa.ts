// Conversion to PDF/A-2b (ISO 19005-2, level B).
//
// What it does to the document:
//  - fonts: every font must be embedded; non-embedded standard fonts
//    (Helvetica/Arial, Times, Courier) get a metric-compatible Liberation
//    TrueType program, other non-embedded fonts make the conversion fail
//  - colour: sRGB output intent; DefaultCMYK (ICC) so DeviceCMYK is allowed
//  - forms are flattened, JavaScript / forbidden actions / attachments /
//    multimedia annotations are removed, annotations get the Print flag
//  - XMP metadata with the PDF/A identification, kept in sync with /Info
//  - trailer /ID, classic cross-reference table
//
// Pure pdf-lib code: runs in the app and in Node (scripts/pdfa-cli.ts).

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFStream,
  PDFString,
  type PDFObject,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { srgbIccProfile } from "./icc.ts";
import { liberationFile, substituteFor, type FontLoader } from "./fonts.ts";

export class PdfaError extends Error {
  problems: string[];
  constructor(problems: string[]) {
    super("Il documento non può essere convertito in PDF/A:\n- " + problems.join("\n- "));
    this.problems = problems;
  }
}

export interface PdfaOptions {
  loadFont: FontLoader;
  /** ICC profile for DefaultCMYK (CMYK, N=4). */
  cmykProfile: Uint8Array;
  title?: string;
  producer?: string;
}

export interface PdfaResult {
  bytes: Uint8Array;
  /** Things that were changed or removed to make the file conform. */
  changes: string[];
}

const N = (s: string) => PDFName.of(s);

const ALLOWED_ACTIONS = new Set(["GoTo", "GoToR", "GoToE", "Thread", "URI", "SubmitForm", "Named"]);
const ALLOWED_NAMED = new Set(["NextPage", "PrevPage", "FirstPage", "LastPage"]);
const FORBIDDEN_ANNOTS = new Set(["Sound", "Movie", "Screen", "3D", "RichMedia", "FileAttachment"]);
const BLEND_MODES = new Set([
  "Normal", "Compatible", "Multiply", "Screen", "Overlay", "Darken", "Lighten", "ColorDodge",
  "ColorBurn", "HardLight", "SoftLight", "Difference", "Exclusion", "Hue", "Saturation", "Color", "Luminosity",
]);
const INTENTS = new Set(["RelativeColorimetric", "AbsoluteColorimetric", "Perceptual", "Saturation"]);

export async function convertToPdfA(input: Uint8Array, opts: PdfaOptions): Promise<PdfaResult> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(input, { updateMetadata: false });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new PdfaError([/encrypt/i.test(msg) ? "il PDF è protetto da password o cifrato" : `PDF non leggibile (${msg})`]);
  }
  if (doc.isEncrypted) throw new PdfaError(["il PDF è protetto da password o cifrato"]);
  doc.registerFontkit(fontkit);
  const ctx = doc.context;
  const problems: string[] = [];
  const changes = new Set<string>();
  const look = (o: PDFObject | undefined) => (o ? ctx.lookup(o) : undefined);
  const dictOf = (o: PDFObject | undefined) => {
    const v = look(o);
    return v instanceof PDFDict ? v : v instanceof PDFStream ? v.dict : undefined;
  };
  const nameOf = (o: PDFObject | undefined) => {
    const v = look(o);
    return v instanceof PDFName ? v.decodeText() : undefined;
  };

  // ---------------------------------------------------------------- forms
  const catalog = doc.catalog;
  const acro = dictOf(catalog.get(N("AcroForm")));
  if (acro) {
    if (acro.has(N("XFA"))) changes.add("rimossi i dati XFA del modulo");
    try {
      const form = doc.getForm();
      if (form.getFields().length) {
        form.flatten({ updateFieldAppearances: false });
        changes.add("campi del modulo resi parte della pagina (non più compilabili)");
      }
    } catch {
      // keep the widgets: valid in PDF/A as long as they have appearances
    }
    const acro2 = dictOf(catalog.get(N("AcroForm")));
    if (acro2) {
      acro2.delete(N("XFA"));
      acro2.delete(N("NeedAppearances"));
      const fields = look(acro2.get(N("Fields")));
      if (!(fields instanceof PDFArray) || fields.size() === 0) catalog.delete(N("AcroForm"));
    }
  }

  // ---------------------------------------------------------------- catalog
  const actionOk = (a: PDFObject | undefined): boolean => {
    const d = dictOf(a);
    if (!d) return true;
    const s = nameOf(d.get(N("S")));
    if (!s || !ALLOWED_ACTIONS.has(s)) return false;
    if (s === "Named" && !ALLOWED_NAMED.has(nameOf(d.get(N("N"))) ?? "")) return false;
    d.delete(N("Next")); // chained actions are not checked: drop them
    return true;
  };
  if (catalog.has(N("AA"))) {
    catalog.delete(N("AA"));
    changes.add("rimosse le azioni automatiche del documento");
  }
  const open = catalog.get(N("OpenAction"));
  if (open && !(look(open) instanceof PDFArray) && !actionOk(open)) {
    catalog.delete(N("OpenAction"));
    changes.add("rimossa l'azione di apertura (script)");
  }
  const names = dictOf(catalog.get(N("Names")));
  if (names) {
    if (names.has(N("JavaScript"))) {
      names.delete(N("JavaScript"));
      changes.add("rimossi gli script JavaScript");
    }
    if (names.has(N("EmbeddedFiles"))) {
      names.delete(N("EmbeddedFiles"));
      changes.add("rimossi i file allegati");
    }
  }
  // associated files (/AF) point at embedded files too
  if (catalog.has(N("AF"))) changes.add("rimossi i file allegati");
  for (const k of ["Collection", "Requirements", "Perms", "AF"]) catalog.delete(N(k));
  // bookmarks: drop forbidden actions
  const fixOutlines = (first: PDFObject | undefined, seen = new Set<PDFObject>()) => {
    let item = dictOf(first);
    while (item && !seen.has(item)) {
      seen.add(item);
      if (item.has(N("A")) && !actionOk(item.get(N("A")))) item.delete(N("A"));
      fixOutlines(item.get(N("First")), seen);
      item = dictOf(item.get(N("Next")));
    }
  };
  const outlines = dictOf(catalog.get(N("Outlines")));
  if (outlines) fixOutlines(outlines.get(N("First")));
  // optional content: every configuration needs a Name, no AS
  const ocp = dictOf(catalog.get(N("OCProperties")));
  if (ocp) {
    const configs = [ocp.get(N("D")), ...((look(ocp.get(N("Configs"))) as PDFArray | undefined)?.asArray() ?? [])];
    configs.forEach((c, i) => {
      const d = dictOf(c);
      if (!d) return;
      if (!d.has(N("Name"))) d.set(N("Name"), PDFString.of(i ? `Config ${i}` : "Default"));
      d.delete(N("AS"));
    });
  }

  // ---------------------------------------------------------------- colour
  const cmykStream = ctx.flateStream(opts.cmykProfile, { N: 4 });
  const cmykRef = ctx.register(cmykStream);
  const defaultCmyk = ctx.obj([N("ICCBased"), cmykRef]);

  // ---------------------------------------------------------------- fonts
  const fontPrograms = new Map<string, { ref: PDFRef; font: any }>();
  const loadSubstitute = async (file: string) => {
    if (!fontPrograms.has(file)) {
      const data = await opts.loadFont(file);
      const ref = ctx.register(ctx.flateStream(data, { Length1: data.length }));
      fontPrograms.set(file, { ref, font: fontkit.create(data) });
    }
    return fontPrograms.get(file)!;
  };
  const fixedFonts = new Set<PDFDict>();

  const isEmbedded = (fd: PDFDict | undefined) =>
    !!fd && (fd.has(N("FontFile")) || fd.has(N("FontFile2")) || fd.has(N("FontFile3")));

  const fixFont = async (font: PDFDict) => {
    if (fixedFonts.has(font)) return;
    fixedFonts.add(font);
    const subtype = nameOf(font.get(N("Subtype")));
    const base = nameOf(font.get(N("BaseFont"))) ?? "(senza nome)";
    if (subtype === "Type3") {
      const res = dictOf(font.get(N("Resources")));
      if (res) await walkResources(res);
      return;
    }
    if (subtype === "Type0") {
      const desc = look(font.get(N("DescendantFonts")));
      const cid = desc instanceof PDFArray ? dictOf(desc.get(0)) : undefined;
      if (!cid || !isEmbedded(dictOf(cid.get(N("FontDescriptor"))))) problems.push(`il font "${base}" non è incorporato`);
      else if (nameOf(cid.get(N("Subtype"))) === "CIDFontType2" && !cid.has(N("CIDToGIDMap"))) cid.set(N("CIDToGIDMap"), N("Identity"));
      return;
    }
    if (isEmbedded(dictOf(font.get(N("FontDescriptor"))))) return;
    const sub = substituteFor(base);
    if (!sub) {
      problems.push(`il font "${base}" non è incorporato e non ha un sostituto compatibile`);
      return;
    }
    await embedSubstitute(font, base, liberationFile(sub.family, sub.bold, sub.italic), sub.family);
    changes.add("incorporati i font standard mancanti (Liberation, metriche compatibili)");
  };

  const embedSubstitute = async (font: PDFDict, base: string, file: string, family: string) => {
    const { ref, font: fk } = await loadSubstitute(file);
    const glyphByName = glyphNameIndex(fk);
    // work out the glyph name of every code 32..255
    const enc = look(font.get(N("Encoding")));
    let baseEnc = "StandardEncoding";
    let diffs: PDFArray | undefined;
    if (enc instanceof PDFName) baseEnc = enc.decodeText();
    else if (enc instanceof PDFDict) {
      baseEnc = nameOf(enc.get(N("BaseEncoding"))) ?? "StandardEncoding";
      const d = look(enc.get(N("Differences")));
      if (d instanceof PDFArray) diffs = d;
    }
    if (/symbol|dingbat/i.test(base)) {
      problems.push(`il font simbolico "${base}" non è incorporato`);
      return;
    }
    const names: (string | null)[] = new Array(256).fill(null);
    const useMac = baseEnc === "MacRomanEncoding";
    for (let c = 32; c < 256; c++) names[c] = useMac ? macRomanName(c) : winAnsiName(c);
    const newDiffs: PDFObject[] = [];
    if (baseEnc !== "WinAnsiEncoding" && baseEnc !== "MacRomanEncoding") {
      // StandardEncoding (implicit for standard fonts): express it as
      // WinAnsi + Differences, the only form PDF/A allows for TrueType
      for (const [code, name] of STANDARD_DIFFS) {
        names[code] = name;
        newDiffs.push(PDFNumber.of(code), N(name));
      }
    }
    if (diffs) {
      let code = 0;
      for (const item of diffs.asArray()) {
        const v = look(item);
        if (v instanceof PDFNumber) code = v.asNumber();
        else if (v instanceof PDFName) {
          if (code < 256) names[code] = v.decodeText();
          newDiffs.push(PDFNumber.of(code), v);
          code++;
        }
      }
    }
    const scale = 1000 / fk.unitsPerEm;
    const widths: PDFNumber[] = [];
    for (let c = 32; c < 256; c++) {
      const name = names[c];
      let w = 0;
      if (name) {
        const gid = glyphByName.get(name) ?? glyphIdForName(fk, name);
        if (gid !== undefined) w = Math.round(fk.getGlyph(gid).advanceWidth * scale);
      }
      widths.push(PDFNumber.of(w));
    }
    const flags = 32 | (family === "Serif" ? 2 : 0) | (family === "Mono" ? 1 : 0) | (fk.italicAngle ? 64 : 0);
    const bb = fk.bbox;
    const fd = ctx.obj({
      Type: "FontDescriptor",
      FontName: N(fk.postscriptName ?? file.replace(".ttf", "")),
      Flags: flags,
      FontBBox: [bb.minX, bb.minY, bb.maxX, bb.maxY].map((v: number) => Math.round(v * scale)),
      ItalicAngle: fk.italicAngle,
      Ascent: Math.round(fk.ascent * scale),
      Descent: Math.round(fk.descent * scale),
      CapHeight: Math.round((fk.capHeight || fk.ascent) * scale),
      StemV: 80,
      FontFile2: ref,
    });
    font.set(N("Subtype"), N("TrueType"));
    font.set(N("BaseFont"), N(fk.postscriptName ?? file.replace(".ttf", "")));
    font.set(N("FirstChar"), PDFNumber.of(32));
    font.set(N("LastChar"), PDFNumber.of(255));
    font.set(N("Widths"), ctx.obj(widths));
    font.set(N("FontDescriptor"), ctx.register(fd));
    font.set(
      N("Encoding"),
      newDiffs.length
        ? ctx.obj({ Type: "Encoding", BaseEncoding: useMac ? "MacRomanEncoding" : "WinAnsiEncoding", Differences: newDiffs })
        : N(useMac ? "MacRomanEncoding" : "WinAnsiEncoding"),
    );
  };

  // ---------------------------------------------------------------- resources
  const seenRes = new Set<PDFDict>();
  const seenXObj = new Set<PDFObject>();

  const walkResources = async (res: PDFDict): Promise<void> => {
    if (seenRes.has(res)) return;
    seenRes.add(res);
    // DefaultCMYK makes any DeviceCMYK use in this scope colour-managed
    let cs = dictOf(res.get(N("ColorSpace")));
    if (!cs) {
      cs = ctx.obj({});
      res.set(N("ColorSpace"), cs);
    }
    if (!cs.has(N("DefaultCMYK"))) cs.set(N("DefaultCMYK"), defaultCmyk);

    const fonts = dictOf(res.get(N("Font")));
    if (fonts) for (const [, f] of fonts.entries()) {
      const fd = dictOf(f);
      if (fd) await fixFont(fd);
    }
    const gs = dictOf(res.get(N("ExtGState")));
    if (gs) for (const [, g] of gs.entries()) {
      const d = dictOf(g);
      if (!d) continue;
      d.delete(N("TR"));
      d.delete(N("HTP"));
      const tr2 = look(d.get(N("TR2")));
      if (tr2 && !(tr2 instanceof PDFName && tr2.decodeText() === "Default")) d.delete(N("TR2"));
      const ri = nameOf(d.get(N("RI")));
      if (ri && !INTENTS.has(ri)) d.delete(N("RI"));
      const bm = look(d.get(N("BM")));
      if (bm instanceof PDFName && !BLEND_MODES.has(bm.decodeText())) d.set(N("BM"), N("Normal"));
      if (bm instanceof PDFArray) d.set(N("BM"), N("Normal"));
      const smask = dictOf(d.get(N("SMask")));
      const g2 = smask && look(smask.get(N("G")));
      if (g2 instanceof PDFStream) await walkXObject(g2);
    }
    const xo = dictOf(res.get(N("XObject")));
    if (xo) for (const [, x] of xo.entries()) {
      const s = look(x);
      if (s instanceof PDFStream) await walkXObject(s);
    }
    const pats = dictOf(res.get(N("Pattern")));
    if (pats) for (const [, p] of pats.entries()) {
      const s = look(p);
      const pr = s instanceof PDFStream ? dictOf(s.dict.get(N("Resources"))) : undefined;
      if (pr) await walkResources(pr);
    }
  };

  const walkXObject = async (s: PDFStream): Promise<void> => {
    if (seenXObj.has(s)) return;
    seenXObj.add(s);
    const d = s.dict;
    const sub = nameOf(d.get(N("Subtype")));
    d.delete(N("OPI"));
    d.delete(N("AF"));
    if (sub === "Image") {
      if (d.has(N("Interpolate"))) d.delete(N("Interpolate"));
      d.delete(N("Alternates"));
      const filters = look(d.get(N("Filter")));
      const fl = filters instanceof PDFArray ? filters.asArray().map((f) => nameOf(f)) : [nameOf(filters)];
      if (fl.includes("LZWDecode")) problems.push("immagini con compressione LZW (non ammessa)");
      const sm = look(d.get(N("SMask")));
      if (sm instanceof PDFStream) await walkXObject(sm);
      return;
    }
    if (sub === "PS" || nameOf(d.get(N("Subtype2"))) === "PS") {
      problems.push("contenuti PostScript incorporati");
      return;
    }
    d.delete(N("PS"));
    let res = dictOf(d.get(N("Resources")));
    if (!res) {
      res = ctx.obj({});
      d.set(N("Resources"), res);
    }
    await walkResources(res);
  };

  // ---------------------------------------------------------------- pages
  for (const page of doc.getPages()) {
    const node = page.node;
    node.normalize();
    node.delete(N("AA"));
    node.delete(N("AF"));
    const res = node.Resources();
    if (res) await walkResources(res);
    const annots = node.Annots();
    if (!annots) continue;
    const keep: PDFObject[] = [];
    for (const ref of annots.asArray()) {
      const a = dictOf(ref);
      if (!a) continue;
      const sub = nameOf(a.get(N("Subtype"))) ?? "";
      if (FORBIDDEN_ANNOTS.has(sub)) {
        changes.add(sub === "FileAttachment" ? "rimossi gli allegati nelle annotazioni" : "rimossi contenuti multimediali");
        continue;
      }
      a.delete(N("AA"));
      a.delete(N("AF"));
      if (a.has(N("A")) && !actionOk(a.get(N("A")))) a.delete(N("A"));
      if (sub !== "Popup") {
        const rect = look(a.get(N("Rect")));
        const r = rect instanceof PDFArray ? rect.asArray().map((v) => (look(v) as PDFNumber)?.asNumber?.() ?? 0) : [0, 0, 0, 0];
        const zero = Math.abs(r[2] - r[0]) < 0.001 || Math.abs(r[3] - r[1]) < 0.001;
        const ap = dictOf(a.get(N("AP")));
        if (!ap && sub !== "Link" && !zero) {
          changes.add("rimosse annotazioni senza aspetto grafico");
          continue;
        }
        if (ap) {
          ap.delete(N("D"));
          ap.delete(N("R"));
          const n = look(ap.get(N("N")));
          if (n instanceof PDFStream) await walkXObject(n);
          else if (n instanceof PDFDict) for (const [, v] of n.entries()) {
            const s = look(v);
            if (s instanceof PDFStream) await walkXObject(s);
          }
        }
        let f = (look(a.get(N("F"))) as PDFNumber | undefined)?.asNumber?.() ?? 0;
        f = (f | 4) & ~(1 | 2 | 32 | 256);
        if (sub === "Text") f |= 8 | 16;
        a.set(N("F"), PDFNumber.of(f));
      }
      keep.push(ref);
    }
    if (keep.length !== annots.size()) node.set(N("Annots"), ctx.obj(keep));
  }

  if (problems.length) throw new PdfaError([...new Set(problems)]);

  // ---------------------------------------------------------------- output intent
  const icc = srgbIccProfile();
  const iccRef = ctx.register(ctx.flateStream(icc, { N: 3 }));
  catalog.set(
    N("OutputIntents"),
    ctx.obj([
      ctx.obj({
        Type: "OutputIntent",
        S: "GTS_PDFA1",
        OutputConditionIdentifier: PDFString.of("sRGB IEC61966-2.1"),
        Info: PDFString.of("sRGB IEC61966-2.1"),
        RegistryName: PDFString.of("http://www.color.org"),
        DestOutputProfile: iccRef,
      }),
    ]),
  );

  // ---------------------------------------------------------------- metadata
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  const created = doc.getCreationDate();
  const createDate = created && !isNaN(created.getTime()) ? new Date(Math.floor(created.getTime() / 1000) * 1000) : now;
  const title = opts.title ?? doc.getTitle();
  const author = doc.getAuthor();
  const subject = doc.getSubject();
  const keywords = doc.getKeywords();
  const creator = doc.getCreator() || "CartiglioPDF";
  const producer = opts.producer ?? "CartiglioPDF (pdf-lib)";
  // rewrite /Info so it matches the XMP exactly
  const info = ctx.obj({});
  ctx.trailerInfo.Info = ctx.register(info);
  if (title) doc.setTitle(title);
  if (author) doc.setAuthor(author);
  if (subject) doc.setSubject(subject);
  if (keywords) info.set(N("Keywords"), PDFHexString.fromText(keywords));
  doc.setCreator(creator);
  doc.setProducer(producer);
  doc.setCreationDate(createDate);
  doc.setModificationDate(now);

  const xmp = buildXmp({ title, author, subject, keywords, creator, producer, createDate, modDate: now });
  const meta = ctx.stream(new TextEncoder().encode(xmp), { Type: "Metadata", Subtype: "XML" });
  catalog.set(N("Metadata"), ctx.register(meta));

  // ---------------------------------------------------------------- trailer ID
  const rnd = new Uint8Array(16);
  crypto.getRandomValues(rnd);
  const hex = [...rnd].map((b) => b.toString(16).padStart(2, "0")).join("");
  const oldId = look(ctx.trailerInfo.ID as PDFObject | undefined);
  const first = oldId instanceof PDFArray ? oldId.get(0) : PDFHexString.of(hex);
  ctx.trailerInfo.ID = ctx.obj([first, PDFHexString.of(hex)]);

  removeUnreachable(doc);
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  return { bytes, changes: [...changes] };
}

/** True if the file declares PDF/A conformance in its XMP metadata. */
export function declaredPdfA(xmp: string | null | undefined): string | null {
  if (!xmp) return null;
  const part = /pdfaid:part(?:>|=")\s*(\d)/.exec(xmp)?.[1];
  const conf = /pdfaid:conformance(?:>|=")\s*([ABU])/i.exec(xmp)?.[1];
  return part ? `PDF/A-${part}${(conf ?? "").toLowerCase()}` : null;
}

// ---------------------------------------------------------------- helpers
/** Deletes objects nothing points to any more (removed attachments,
 *  scripts, annotations), so they are not written to the file. */
function removeUnreachable(doc: PDFDocument) {
  const ctx = doc.context;
  const seen = new Set<string>();
  const stack: PDFObject[] = [ctx.trailerInfo.Root, ctx.trailerInfo.Info].filter(Boolean) as PDFObject[];
  while (stack.length) {
    let o = stack.pop()!;
    if (o instanceof PDFRef) {
      if (seen.has(o.tag)) continue;
      seen.add(o.tag);
      const v = ctx.lookup(o);
      if (!v) continue;
      o = v;
    }
    if (o instanceof PDFStream) o = o.dict;
    if (o instanceof PDFDict) for (const [, v] of o.entries()) stack.push(v);
    else if (o instanceof PDFArray) for (const v of o.asArray()) stack.push(v);
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.tag)) ctx.delete(ref);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

function buildXmp(m: {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator: string;
  producer: string;
  createDate: Date;
  modDate: Date;
}): string {
  const alt = (tag: string, v?: string) =>
    v ? `<${tag}><rdf:Alt><rdf:li xml:lang="x-default">${esc(v)}</rdf:li></rdf:Alt></${tag}>` : "";
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
<pdfaid:part>2</pdfaid:part>
<pdfaid:conformance>B</pdfaid:conformance>
</rdf:Description>
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:format>application/pdf</dc:format>
${alt("dc:title", m.title)}
${m.author ? `<dc:creator><rdf:Seq><rdf:li>${esc(m.author)}</rdf:li></rdf:Seq></dc:creator>` : ""}
${alt("dc:description", m.subject)}
</rdf:Description>
<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
<xmp:CreateDate>${iso(m.createDate)}</xmp:CreateDate>
<xmp:ModifyDate>${iso(m.modDate)}</xmp:ModifyDate>
<xmp:MetadataDate>${iso(m.modDate)}</xmp:MetadataDate>
<xmp:CreatorTool>${esc(m.creator)}</xmp:CreatorTool>
</rdf:Description>
<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
<pdf:Producer>${esc(m.producer)}</pdf:Producer>
${m.keywords ? `<pdf:Keywords>${esc(m.keywords)}</pdf:Keywords>` : ""}
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

function glyphNameIndex(fk: any): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < fk.numGlyphs; i++) {
    const n = fk.getGlyph(i).name;
    if (n && !map.has(n)) map.set(n, i);
  }
  return map;
}

function glyphIdForName(fk: any, name: string): number | undefined {
  const m = /^uni([0-9A-F]{4})$/i.exec(name) ?? /^u([0-9A-F]{4,6})$/i.exec(name);
  const cp = m ? parseInt(m[1], 16) : AGL_EXTRA[name];
  if (cp === undefined || !fk.hasGlyphForCodePoint(cp)) return undefined;
  return fk.glyphForCodePoint(cp).id;
}

// Windows-1252 code points for 0x80-0x9F (others equal Latin-1).
const CP1252_HIGH = [
  0x20ac, 0, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017d, 0,
  0, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0, 0x017e, 0x0178,
];
const MAC_ROMAN_HIGH =
  "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";

// Unicode → glyph name is done through the font's cmap; these helpers return
// a pseudo-name "#<codepoint>" resolved by glyphIdForName below.
function winAnsiName(code: number): string | null {
  const cp = code >= 0x80 && code < 0xa0 ? CP1252_HIGH[code - 0x80] : code;
  return cp ? cpName(cp) : null;
}
function macRomanName(code: number): string | null {
  return code < 128 ? cpName(code) : cpName(MAC_ROMAN_HIGH.codePointAt(code - 128) ?? 0);
}
const cpName = (cp: number) => `uni${cp.toString(16).toUpperCase().padStart(4, "0")}`;

// Glyph names used by StandardEncoding where it differs from WinAnsi.
const STANDARD_DIFFS: [number, string][] = [
  [39, "quoteright"], [96, "quoteleft"], [161, "exclamdown"], [162, "cent"], [163, "sterling"],
  [164, "fraction"], [165, "yen"], [166, "florin"], [167, "section"], [168, "currency"],
  [169, "quotesingle"], [170, "quotedblleft"], [171, "guillemotleft"], [172, "guilsinglleft"],
  [173, "guilsinglright"], [174, "fi"], [175, "fl"], [177, "endash"], [178, "dagger"],
  [179, "daggerdbl"], [180, "periodcentered"], [182, "paragraph"], [183, "bullet"],
  [184, "quotesinglbase"], [185, "quotedblbase"], [186, "quotedblright"], [187, "guillemotright"],
  [188, "ellipsis"], [189, "perthousand"], [191, "questiondown"], [193, "grave"], [194, "acute"],
  [195, "circumflex"], [196, "tilde"], [197, "macron"], [198, "breve"], [199, "dotaccent"],
  [200, "dieresis"], [202, "ring"], [203, "cedilla"], [205, "hungarumlaut"], [206, "ogonek"],
  [207, "caron"], [208, "emdash"], [225, "AE"], [227, "ordfeminine"], [232, "Lslash"],
  [233, "Oslash"], [234, "OE"], [235, "ordmasculine"], [241, "ae"], [245, "dotlessi"],
  [248, "lslash"], [249, "oslash"], [250, "oe"], [251, "germandbls"],
];

// Code points for the AGL names above (when the font's post table lacks them).
const AGL_EXTRA: Record<string, number> = {
  quoteright: 0x2019, quoteleft: 0x2018, exclamdown: 0xa1, cent: 0xa2, sterling: 0xa3, fraction: 0x2044,
  yen: 0xa5, florin: 0x192, section: 0xa7, currency: 0xa4, quotesingle: 0x27, quotedblleft: 0x201c,
  guillemotleft: 0xab, guilsinglleft: 0x2039, guilsinglright: 0x203a, fi: 0xfb01, fl: 0xfb02,
  endash: 0x2013, dagger: 0x2020, daggerdbl: 0x2021, periodcentered: 0xb7, paragraph: 0xb6,
  bullet: 0x2022, quotesinglbase: 0x201a, quotedblbase: 0x201e, quotedblright: 0x201d,
  guillemotright: 0xbb, ellipsis: 0x2026, perthousand: 0x2030, questiondown: 0xbf, grave: 0x60,
  acute: 0xb4, circumflex: 0x2c6, tilde: 0x2dc, macron: 0xaf, breve: 0x2d8, dotaccent: 0x2d9,
  dieresis: 0xa8, ring: 0x2da, cedilla: 0xb8, hungarumlaut: 0x2dd, ogonek: 0x2db, caron: 0x2c7,
  emdash: 0x2014, AE: 0xc6, ordfeminine: 0xaa, Lslash: 0x141, Oslash: 0xd8, OE: 0x152,
  ordmasculine: 0xba, ae: 0xe6, dotlessi: 0x131, lslash: 0x142, oslash: 0xf8, oe: 0x153, germandbls: 0xdf,
};
