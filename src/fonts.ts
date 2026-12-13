// Liberation fonts (SIL OFL 1.1), metric-compatible with Helvetica/Arial,
// Times/Times New Roman and Courier/Courier New. They live in public/fonts.

export type Family = "Sans" | "Serif" | "Mono";
export type FontLoader = (file: string) => Promise<Uint8Array>;

export function liberationFile(family: Family, bold: boolean, italic: boolean): string {
  const style = bold && italic ? "BoldItalic" : bold ? "Bold" : italic ? "Italic" : "Regular";
  return `Liberation${family}-${style}.ttf`;
}

/** Maps a PDF BaseFont name (standard 14 or common Windows names) to a
 *  metric-compatible Liberation font, or null if there is none. */
export function substituteFor(baseFont: string): { family: Family; bold: boolean; italic: boolean } | null {
  const name = baseFont.replace(/^[A-Z]{6}\+/, "").replace(/[\s_]/g, "");
  const lower = name.toLowerCase();
  let family: Family | null = null;
  if (/^(helvetica|arial|arialmt|liberationsans|nimbussans)/.test(lower)) family = "Sans";
  else if (/^(times|timesnewroman|timesnewromanps|liberationserif|nimbusroman)/.test(lower)) family = "Serif";
  else if (/^(courier|couriernew|couriernewps|liberationmono|nimbusmono)/.test(lower)) family = "Mono";
  if (!family) return null;
  const bold = /bold|black|heavy|,bd/.test(lower);
  const italic = /italic|oblique|,it/.test(lower);
  return { family, bold, italic };
}

/** Loader for the app (fonts are served next to index.html). */
export function webFontLoader(): FontLoader {
  const cache = new Map<string, Promise<Uint8Array>>();
  return (file) => {
    if (!cache.has(file)) {
      cache.set(
        file,
        fetch(`/fonts/${file}`).then(async (r) => {
          if (!r.ok) throw new Error(`Font mancante: ${file}`);
          return new Uint8Array(await r.arrayBuffer());
        }),
      );
    }
    return cache.get(file)!;
  };
}
