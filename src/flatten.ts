// Writes the overlay objects into the PDF content with pdf-lib.
import {
  BlendMode,
  LineCapStyle,
  PDFDocument,
  PDFFont,
  PDFImage,
  PDFPage,
  StandardFonts,
  degrees,
  rgb,
} from "pdf-lib";
import type { PageViewport } from "pdfjs-dist";
import { BASELINE, LINE_HEIGHT, assets, type FontName, type Obj, type TextObj } from "./model";

const FONT_MAP: Record<FontName, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  Helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  Times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  Courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

export function hexToRgb(hex: string) {
  const n = parseInt(hex.replace("#", ""), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

export async function flatten(bytes: Uint8Array, objs: Obj[], viewports: PageViewport[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPages();
  const fonts = new Map<StandardFonts, PDFFont>();
  const images = new Map<string, PDFImage>();
  const wrapped = new Set<PDFPage>();

  const getFont = async (o: TextObj) => {
    const key = FONT_MAP[o.font][(o.bold ? 1 : 0) + (o.italic ? 2 : 0)];
    if (!fonts.has(key)) fonts.set(key, await doc.embedFont(key));
    return fonts.get(key)!;
  };

  for (const o of objs) {
    const page = pages[o.page];
    const vp = viewports[o.page];
    if (!page || !vp) continue;
    // Isolate the original content in q/Q so a leftover transform or color in
    // the page's own content stream cannot affect what we draw on top.
    if (!wrapped.has(page)) {
      wrapped.add(page);
      page.node.normalize();
      const q = doc.context.register(doc.context.stream("q\n"));
      const Q = doc.context.register(doc.context.stream("\nQ\n"));
      page.node.wrapContentStreams(q, Q);
    }
    const P = (x: number, y: number) => vp.convertToPdfPoint(x, y) as [number, number];
    const rotate = degrees(vp.rotation);

    switch (o.type) {
      case "text": {
        const font = await getFont(o);
        const charset = new Set(font.getCharacterSet());
        const lines = o.text.replace(/\t/g, "    ").split("\n");
        lines.forEach((raw, i) => {
          const line = [...raw].map((c) => (charset.has(c.codePointAt(0)!) ? c : "?")).join("");
          if (!line.trim()) return;
          const [x, y] = P(o.x, o.y + (BASELINE[o.font] + i * LINE_HEIGHT) * o.size);
          page.drawText(line, { x, y, size: o.size, font, color: hexToRgb(o.color), rotate });
        });
        break;
      }
      case "rect": {
        const [x, y] = P(o.x, o.y + o.h);
        page.drawRectangle({
          x,
          y,
          width: o.w,
          height: o.h,
          rotate,
          color: o.fill ? hexToRgb(o.fill) : undefined,
          opacity: o.opacity,
          borderColor: o.stroke ? hexToRgb(o.stroke) : undefined,
          borderWidth: o.stroke ? o.lineWidth : 0,
          borderOpacity: o.opacity,
          blendMode: o.multiply ? BlendMode.Multiply : undefined,
        });
        break;
      }
      case "ink": {
        // drawSvgPath flips the y axis, so feed it negated PDF y values.
        const d = o.strokes
          .filter((st) => st.length)
          .map((st) => {
            const pts = st.length === 1 ? [st[0], [st[0][0] + 0.01, st[0][1]]] : st;
            return pts
              .map(([px, py], i) => {
                const [X, Y] = P(o.x + px, o.y + py);
                return `${i ? "L" : "M"}${X.toFixed(2)} ${(-Y).toFixed(2)}`;
              })
              .join(" ");
          })
          .join(" ");
        if (!d) break;
        page.drawSvgPath(d, {
          x: 0,
          y: 0,
          borderColor: hexToRgb(o.color),
          borderWidth: o.lineWidth,
          borderOpacity: o.opacity,
          borderLineCap: LineCapStyle.Round,
        });
        break;
      }
      case "image": {
        const a = assets.get(o.asset);
        if (!a) break;
        let img = images.get(o.asset);
        if (!img) {
          img = a.mime === "image/png" ? await doc.embedPng(a.bytes) : await doc.embedJpg(a.bytes);
          images.set(o.asset, img);
        }
        const [x, y] = P(o.x, o.y + o.h);
        page.drawImage(img, { x, y, width: o.w, height: o.h, rotate });
        break;
      }
    }
  }
  return doc.save();
}
