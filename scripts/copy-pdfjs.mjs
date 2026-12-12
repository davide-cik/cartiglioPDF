// Copies pdf.js runtime assets (CMaps, standard fonts, wasm decoders, ICC
// profiles) into public/ so they are bundled into the executable.
import { cpSync, existsSync, mkdirSync } from "node:fs";
const src = "node_modules/pdfjs-dist";
const dst = "public/pdfjs";
mkdirSync(dst, { recursive: true });
for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  if (existsSync(`${src}/${dir}`)) cpSync(`${src}/${dir}`, `${dst}/${dir}`, { recursive: true });
}
