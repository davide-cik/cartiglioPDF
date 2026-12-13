import "./styles.css";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { message, open, save } from "@tauri-apps/plugin-dialog";
import { PDFDocument, degrees } from "pdf-lib";
import { fillIcons, icon } from "./icons";
import { el, parseRange, promptText, toast } from "./ui";
import { assets, canRedo, canUndo, checkpoint, newId, redo, resetHistory, state, undo } from "./model";
import { flatten } from "./flatten";
import { webFontLoader } from "./fonts";
import { PdfaError, convertToPdfA, declaredPdfA } from "./pdfa";
import {
  bytesWithForms,
  currentView,
  eventBus,
  formsModified,
  openPdf,
  pdfDoc,
  pdfjs,
  showDocument,
  viewer,
  viewports,
} from "./viewer";
import {
  armPlacement,
  clearSelection,
  deleteSelected,
  finishEdit,
  getTool,
  hooks,
  isEditingText,
  renderAll,
  renderOptions,
  select,
  setTool,
  type Tool,
} from "./layer";
import { dataUrlToBytes, signatureDialog } from "./signature";

const inTauri = "__TAURI_INTERNALS__" in window;
const appWindow = inTauri ? getCurrentWindow() : null;
let password: string | undefined;
let busy = false;
let sourcePdfA: string | null = null; // conformance declared by the opened file
const loadFont = webFontLoader();

// ---------------------------------------------------------------- helpers
const fileName = (p: string | null) => (p ? p.split(/[\\/]/).pop()! : "Senza titolo.pdf");
const isDirty = () => state.dirty || formsModified;

function refreshUi() {
  const has = !!pdfDoc;
  document.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(".needs-doc").forEach((b) => (b.disabled = !has || busy));
  (document.querySelector('[data-cmd="undo"]') as HTMLButtonElement).disabled = !has || busy || !canUndo();
  (document.querySelector('[data-cmd="redo"]') as HTMLButtonElement).disabled = !has || busy || !canRedo();
  document.getElementById("empty")!.hidden = has;
  document.getElementById("pageCount")!.textContent = `/ ${pdfDoc?.numPages ?? 0}`;
  appWindow?.setTitle(has ? `${isDirty() ? "● " : ""}${fileName(state.path)} — CartiglioPDF` : "CartiglioPDF").catch(() => {});
}
hooks.changed = refreshUi;
eventBus.on("formsmodified", refreshUi);

async function withBusy<T>(fn: () => Promise<T>): Promise<T | undefined> {
  if (busy) return;
  busy = true;
  document.body.style.cursor = "progress";
  refreshUi();
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    toast(errText(e), true);
  } finally {
    busy = false;
    document.body.style.cursor = "";
    refreshUi();
  }
}

function errText(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e);
  if (/encrypted/i.test(s)) return "Il PDF è protetto da password o da restrizioni: le modifiche non sono supportate su questo file.";
  if (/Invalid PDF|InvalidPDF/i.test(s)) return "Il file non è un PDF valido o è danneggiato.";
  return s;
}

async function readFile(path: string): Promise<Uint8Array> {
  if (!inTauri) return new Uint8Array(await (await fetch(path)).arrayBuffer()); // dev in a browser
  return new Uint8Array(await invoke<ArrayBuffer>("read_file", { path }));
}

async function writeFile(path: string, bytes: Uint8Array): Promise<void> {
  if (!inTauri) {
    (window as any).__lastSaved = { path, bytes };
    return;
  }
  await invoke("write_file", bytes, { headers: { "x-path": encodeURIComponent(path) } });
}

/** Asks what to do with unsaved changes. Returns false to abort. */
async function confirmDiscard(): Promise<boolean> {
  if (!pdfDoc || !isDirty()) return true;
  const r = await message(`Vuoi salvare le modifiche a "${fileName(state.path)}"?`, {
    title: "CartiglioPDF",
    kind: "warning",
    buttons: { yes: "Salva", no: "Non salvare", cancel: "Annulla" },
  });
  if (r === "Salva" || r === "Yes") return await saveDoc(false);
  return r === "Non salvare" || r === "No";
}

// ---------------------------------------------------------------- open / reload
async function loadPath(path: string) {
  if (!(await confirmDiscard())) return;
  await withBusy(async () => {
    const bytes = await readFile(path);
    const res = await openPdf(bytes);
    if (!res) return;
    password = res.password;
    state.path = path;
    state.bytes = bytes;
    state.objs = [];
    state.encrypted = res.encrypted;
    state.dirty = false;
    resetHistory();
    clearSelection();
    setTool("select");
    await showDocument(res.doc);
    buildThumbs();
    sourcePdfA = await res.doc
      .getMetadata()
      .then((m) => declaredPdfA((m.metadata as any)?.getRaw?.()))
      .catch(() => null);
    if (state.encrypted) toast("PDF protetto da password: puoi leggerlo e stamparlo, ma non modificarlo.", false, 6000);
  });
}

async function cmdOpen() {
  const path = await open({ filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (path && !Array.isArray(path)) await loadPath(path);
}

/** Reopens state.bytes in the viewer (after page operations or undo). */
async function reload(keep = currentView()) {
  const res = await openPdf(state.bytes!, password);
  if (!res) return;
  clearSelection();
  await showDocument(res.doc, keep);
  buildThumbs();
  renderAll();
  renderOptions();
}

// ---------------------------------------------------------------- save
function ensureEditable(): boolean {
  if (state.encrypted) {
    toast("Questo PDF è protetto: le modifiche non possono essere salvate.", true);
    return false;
  }
  return true;
}

/** The current document with form values and overlay objects written in. */
async function buildOutput(): Promise<Uint8Array> {
  finishEdit();
  let bytes = await bytesWithForms(state.bytes!);
  if (state.objs.length) bytes = await flatten(bytes, state.objs, viewports, loadFont);
  return bytes;
}

async function saveDoc(as: boolean): Promise<boolean> {
  if (!pdfDoc) return false;
  if (state.encrypted && (state.objs.length || formsModified)) return ensureEditable();
  let path = state.path;
  if (as || !path) {
    const p = await save({
      defaultPath: path ?? "documento.pdf",
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (!p) return false;
    path = p.toLowerCase().endsWith(".pdf") ? p : p + ".pdf";
  }
  const ok = await withBusy(async () => {
    const out = await buildOutput();
    await writeFile(path!, out);
    const hadChanges = state.objs.length > 0 || formsModified;
    state.path = path;
    if (hadChanges) {
      checkpoint();
      state.bytes = out;
      state.objs = [];
      await reload();
    }
    state.dirty = false;
    if (sourcePdfA && hadChanges)
      toast(`Salvato: ${fileName(path)}. L'originale era ${sourcePdfA}: usa «PDF/A» per salvarne una copia conforme.`, false, 7000);
    else toast(`Salvato: ${fileName(path)}`);
    return true;
  });
  refreshUi();
  return !!ok;
}

// ---------------------------------------------------------------- PDF/A
let cmykProfile: Promise<Uint8Array> | null = null;
const getCmykProfile = () =>
  (cmykProfile ??= fetch("/pdfjs/iccs/CGATS001Compat-v2-micro.icc").then(async (r) => {
    if (!r.ok) throw new Error("Profilo colore CMYK mancante");
    return new Uint8Array(await r.arrayBuffer());
  }));

async function notify(text: string, kind: "info" | "warning" | "error") {
  if (inTauri) await message(text, { title: "CartiglioPDF — PDF/A", kind });
  else toast(text, kind === "error", 8000);
}

/** Saves a PDF/A-2b copy of the current document (with all edits). */
async function cmdPdfA() {
  if (!pdfDoc || !ensureEditable()) return;
  const base = fileName(state.path).replace(/(-PDFA)?\.pdf$/i, "");
  const dir = state.path ? state.path.slice(0, state.path.length - fileName(state.path).length) : "";
  const p = await (inTauri
    ? save({ title: "Salva come PDF/A", defaultPath: `${dir}${base}-PDFA.pdf`, filters: [{ name: "PDF/A", extensions: ["pdf"] }] })
    : Promise.resolve(`${base}-PDFA.pdf`));
  if (!p) return;
  const path = p.toLowerCase().endsWith(".pdf") ? p : p + ".pdf";
  let report: [string, "info" | "warning" | "error"] | null = null;
  await withBusy(async () => {
    try {
      const out = await buildOutput();
      const res = await convertToPdfA(out, { loadFont, cmykProfile: await getCmykProfile() });
      await writeFile(path, res.bytes);
      (window as any).__lastPdfA = res;
      const body = res.changes.length
        ? "\n\nPer renderlo conforme:\n- " + res.changes.join("\n- ")
        : "";
      report = [`Salvato come PDF/A-2b: ${fileName(path)}${body}`, res.changes.length ? "warning" : "info"];
    } catch (e) {
      if (!(e instanceof PdfaError)) throw e;
      report = [e.message, "error"];
    }
  });
  if (report) await notify(...(report as [string, "info" | "warning" | "error"]));
}

// ---------------------------------------------------------------- pages
async function pageOp(fn: (doc: PDFDocument) => Promise<number | void> | number | void) {
  if (!pdfDoc || !ensureEditable()) return;
  await withBusy(async () => {
    const view = currentView();
    const base = await buildOutput();
    const doc = await PDFDocument.load(base, { updateMetadata: false });
    const goTo = await fn(doc);
    const out = await doc.save();
    checkpoint();
    state.bytes = out;
    state.objs = [];
    await reload({ page: typeof goTo === "number" ? goTo + 1 : view.page, scale: view.scale });
  });
}

const rotatePage = (i: number, d: number) =>
  pageOp((doc) => {
    const p = doc.getPage(i);
    p.setRotation(degrees((((p.getRotation().angle + d) % 360) + 360) % 360));
    return i;
  });

const deletePage = (i: number) =>
  pageOp((doc) => {
    if (doc.getPageCount() <= 1) throw new Error("Un PDF deve avere almeno una pagina.");
    doc.removePage(i);
    return Math.min(i, doc.getPageCount() - 1);
  });

const movePage = (i: number, j: number) =>
  pageOp((doc) => {
    if (j < 0 || j >= doc.getPageCount()) return i;
    const p = doc.getPage(i);
    doc.removePage(i);
    doc.insertPage(j, p);
    return j;
  });

const insertBlank = () => {
  const i = viewer.currentPageNumber - 1;
  return pageOp((doc) => {
    const ref = doc.getPage(i);
    const { width, height } = ref.getSize();
    const rot = ref.getRotation().angle % 180 !== 0;
    doc.insertPage(i + 1, rot ? [height, width] : [width, height]);
    return i + 1;
  });
};

async function insertPdf() {
  const path = await open({ filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (!path || Array.isArray(path)) return;
  const n = pdfDoc!.numPages;
  const where = await promptText("Inserisci PDF", `Inserisci "${fileName(path)}" dopo la pagina (0 = all'inizio):`, {
    value: String(n),
    ok: "Inserisci",
  });
  if (where === null) return;
  const after = Math.max(0, Math.min(n, parseInt(where, 10) || 0));
  await pageOp(async (doc) => {
    const other = await PDFDocument.load(await readFile(path));
    const pages = await doc.copyPages(other, other.getPageIndices());
    pages.forEach((p, k) => doc.insertPage(after + k, p));
    toast(`Inserite ${pages.length} pagine.`);
    return after;
  });
}

async function extractPages() {
  if (!pdfDoc) return;
  const n = pdfDoc.numPages;
  const spec = await promptText("Estrai pagine", "Pagine da estrarre in un nuovo PDF:", {
    value: `${viewer.currentPageNumber}`,
    hint: `Esempi: 1-3, 5, 8-${n}`,
    ok: "Estrai",
  });
  if (spec === null) return;
  const idx = parseRange(spec, n);
  if (!idx) return toast("Intervallo di pagine non valido.", true);
  if (state.encrypted) return void ensureEditable();
  const base = fileName(state.path).replace(/\.pdf$/i, "");
  const p = await save({ defaultPath: `${base} (estratto).pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (!p) return;
  await withBusy(async () => {
    const src = await PDFDocument.load(await buildOutput(), { updateMetadata: false });
    const out = await PDFDocument.create();
    (await out.copyPages(src, idx)).forEach((pg) => out.addPage(pg));
    await writeFile(p, await out.save());
    toast(`Estratte ${idx.length} pagine in ${fileName(p)}`);
  });
}

// ---------------------------------------------------------------- thumbnails
const thumbs = document.getElementById("thumbs")!;
let thumbObserver: IntersectionObserver | null = null;

function buildThumbs() {
  thumbObserver?.disconnect();
  thumbs.replaceChildren();
  const doc = pdfDoc;
  if (!doc) return;
  thumbObserver = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        thumbObserver!.unobserve(e.target);
        renderThumb(doc, e.target as HTMLElement);
      }
    },
    { root: thumbs, rootMargin: "300px" },
  );
  for (let i = 0; i < doc.numPages; i++) {
    const vp = viewports[i];
    const box = el("div", { class: "img", style: `height:${Math.round((116 * vp.height) / vp.width)}px` });
    const opBtn = (ic: string, title: string, fn: () => void) => {
      const b = el("button", { title });
      b.innerHTML = icon(ic);
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        fn();
      });
      return b;
    };
    const t = el(
      "div",
      { class: "thumb" },
      box,
      el("div", { class: "num" }, String(i + 1)),
      el(
        "div",
        { class: "ops" },
        opBtn("rotL", "Ruota a sinistra", () => rotatePage(i, -90)),
        opBtn("rotR", "Ruota a destra", () => rotatePage(i, 90)),
        opBtn("up", "Sposta su", () => movePage(i, i - 1)),
        opBtn("down", "Sposta giù", () => movePage(i, i + 1)),
        opBtn("trash", "Elimina pagina", () => deletePage(i)),
      ),
    );
    t.dataset.index = String(i);
    t.addEventListener("click", () => (viewer.currentPageNumber = i + 1));
    thumbs.append(t);
    thumbObserver.observe(t);
  }
  markCurrentThumb(viewer.currentPageNumber);
}

async function renderThumb(doc: typeof pdfDoc, t: HTMLElement) {
  if (!doc || doc !== pdfDoc) return;
  const i = +t.dataset.index!;
  try {
    const page = await doc.getPage(i + 1);
    const base = page.getViewport({ scale: 1 });
    const dpr = window.devicePixelRatio || 1;
    const vp = page.getViewport({ scale: (116 / base.width) * dpr });
    const canvas = el("canvas", { width: Math.floor(vp.width), height: Math.floor(vp.height) });
    canvas.style.width = `${Math.floor(vp.width / dpr)}px`;
    await page.render({ canvas, canvasContext: canvas.getContext("2d")!, viewport: vp }).promise;
    t.querySelector(".img")!.replaceChildren(canvas);
  } catch {
    /* document replaced while rendering */
  }
}

function markCurrentThumb(n: number) {
  thumbs.querySelectorAll(".thumb.current").forEach((t) => t.classList.remove("current"));
  const t = thumbs.children[n - 1] as HTMLElement | undefined;
  if (t) {
    t.classList.add("current");
    const r = t.getBoundingClientRect(),
      R = thumbs.getBoundingClientRect();
    if (r.top < R.top || r.bottom > R.bottom) t.scrollIntoView({ block: "nearest" });
  }
}

// ---------------------------------------------------------------- images
async function addAsset(bytes: Uint8Array, ext: string): Promise<string> {
  let mime: "image/png" | "image/jpeg" = ext === "png" ? "image/png" : "image/jpeg";
  let data = bytes;
  const blobUrl = URL.createObjectURL(new Blob([bytes as BlobPart]));
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error("Formato immagine non supportato."));
    im.src = blobUrl;
  });
  if (!["png", "jpg", "jpeg"].includes(ext)) {
    // pdf-lib embeds only PNG/JPEG: convert other formats to PNG
    const c = el("canvas", { width: img.naturalWidth, height: img.naturalHeight });
    c.getContext("2d")!.drawImage(img, 0, 0);
    data = dataUrlToBytes(c.toDataURL("image/png"));
    mime = "image/png";
  }
  const id = newId();
  assets.set(id, { bytes: data, mime, url: blobUrl, w: img.naturalWidth, h: img.naturalHeight });
  return id;
}

async function cmdImage() {
  if (!ensureEditable()) return;
  const path = await open({ filters: [{ name: "Immagini", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }] });
  if (!path || Array.isArray(path)) return;
  try {
    const ext = path.split(".").pop()!.toLowerCase();
    const id = await addAsset(await readFile(path), ext);
    const a = assets.get(id)!;
    armPlacement(id, Math.min(220, a.w * 0.75));
  } catch (e) {
    toast(errText(e), true);
  }
}

async function cmdSign() {
  if (!ensureEditable()) return;
  const url = await signatureDialog();
  if (!url) return;
  const id = await addAsset(dataUrlToBytes(url), "png");
  armPlacement(id, 150);
}

// ---------------------------------------------------------------- print
async function cmdPrint() {
  if (!pdfDoc) return;
  const area = document.getElementById("printArea")!;
  await withBusy(async () => {
    toast("Preparazione della stampa…");
    const out = await buildOutput();
    const res = await openPdf(out, password);
    if (!res) return;
    const urls: string[] = [];
    for (let i = 1; i <= res.doc.numPages; i++) {
      const page = await res.doc.getPage(i);
      const vp = page.getViewport({ scale: 2 }); // 144 dpi
      const c = el("canvas", { width: Math.floor(vp.width), height: Math.floor(vp.height) });
      await page.render({ canvas: c, canvasContext: c.getContext("2d")!, viewport: vp, intent: "print" }).promise;
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/jpeg", 0.92));
      const u = URL.createObjectURL(blob);
      urls.push(u);
      area.append(el("img", { src: u }));
    }
    res.doc.loadingTask.destroy();
    await Promise.all([...area.querySelectorAll("img")].map((im) => im.decode().catch(() => {})));
    const cleanup = () => {
      area.replaceChildren();
      urls.forEach(URL.revokeObjectURL);
    };
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
  });
}

// ---------------------------------------------------------------- undo
async function cmdUndo(redoing = false) {
  if (isEditingText()) finishEdit();
  const r = redoing ? redo() : undo();
  if (r === null) return;
  clearSelection();
  if (r) await withBusy(() => reload());
  else {
    renderAll();
    renderOptions();
  }
  refreshUi();
}

// ---------------------------------------------------------------- toolbar wiring
const COMMANDS: Record<string, () => unknown> = {
  open: cmdOpen,
  save: () => saveDoc(false),
  saveAs: () => saveDoc(true),
  pdfa: cmdPdfA,
  print: cmdPrint,
  undo: () => cmdUndo(false),
  redo: () => cmdUndo(true),
  image: cmdImage,
  sign: cmdSign,
  zoomIn: () => viewer.increaseScale(),
  zoomOut: () => viewer.decreaseScale(),
  insertBlank,
  insertPdf,
  extract: extractPages,
};

document.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b || b.disabled) return;
  if (b.dataset.cmd) COMMANDS[b.dataset.cmd]?.();
  else if (b.dataset.tool) {
    const t = b.dataset.tool as Tool;
    if (t !== "select" && !ensureEditable()) return;
    setTool(t);
  }
});

const zoomSel = document.getElementById("zoom") as HTMLSelectElement;
zoomSel.addEventListener("change", () => {
  if (zoomSel.value !== "custom") viewer.currentScaleValue = zoomSel.value;
});
eventBus.on("scalechanging", (e: any) => {
  const preset = e.presetValue as string | undefined;
  const custom = zoomSel.querySelector('option[value="custom"]') as HTMLOptionElement;
  const match = [...zoomSel.options].find((o) => o.value === preset || (!preset && o.value !== "custom" && Math.abs(+o.value - e.scale) < 0.001));
  if (match) {
    zoomSel.value = match.value;
    custom.hidden = true;
  } else {
    custom.textContent = `${Math.round(e.scale * 100)}%`;
    custom.hidden = false;
    zoomSel.value = "custom";
  }
});

const pageNum = document.getElementById("pageNum") as HTMLInputElement;
pageNum.addEventListener("change", () => {
  const n = Math.max(1, Math.min(pdfDoc?.numPages ?? 1, +pageNum.value || 1));
  viewer.currentPageNumber = n;
  pageNum.value = String(n);
});
eventBus.on("pagechanging", (e: any) => {
  pageNum.value = String(e.pageNumber);
  markCurrentThumb(e.pageNumber);
});

document.getElementById("viewerContainer")!.addEventListener(
  "wheel",
  (e) => {
    if (!e.ctrlKey || !pdfDoc) return;
    e.preventDefault();
    if (e.deltaY < 0) viewer.increaseScale();
    else viewer.decreaseScale();
  },
  { passive: false },
);

// ---------------------------------------------------------------- search
const findInput = document.getElementById("find") as HTMLInputElement;
const findCount = document.getElementById("findCount")!;
const dispatchFind = (type: string, findPrevious = false) =>
  eventBus.dispatch("find", {
    source: null,
    type,
    query: findInput.value,
    caseSensitive: false,
    entireWord: false,
    highlightAll: true,
    findPrevious,
    matchDiacritics: false,
  });
let findTimer: number | undefined;
findInput.addEventListener("input", () => {
  clearTimeout(findTimer);
  if (!findInput.value) {
    findCount.textContent = "";
    eventBus.dispatch("findbarclose", { source: null });
    return;
  }
  findTimer = window.setTimeout(() => dispatchFind(""), 250);
});
findInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && findInput.value) dispatchFind("again", e.shiftKey);
  if (e.key === "Escape") {
    findInput.value = "";
    findCount.textContent = "";
    eventBus.dispatch("findbarclose", { source: null });
    findInput.blur();
  }
});
const showCount = (m?: { current: number; total: number }) => {
  if (!findInput.value) return;
  findCount.textContent = m && m.total ? `${m.current} di ${m.total}` : "nessun risultato";
};
eventBus.on("updatefindmatchescount", (e: any) => showCount(e.matchesCount));
eventBus.on("updatefindcontrolstate", (e: any) => showCount(e.matchesCount));

// ---------------------------------------------------------------- keyboard
const TOOL_KEYS: Record<string, Tool> = { t: "text", e: "edittext", h: "highlight", p: "ink", r: "rect", w: "whiteout" };

document.addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement;
  const typing = t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
  const k = e.key.toLowerCase();
  if (e.ctrlKey && !e.altKey) {
    const map: Record<string, () => unknown> = {
      o: cmdOpen,
      s: () => saveDoc(e.shiftKey),
      p: cmdPrint,
      f: () => {
        findInput.focus();
        findInput.select();
      },
      "+": COMMANDS.zoomIn,
      "=": COMMANDS.zoomIn,
      "-": COMMANDS.zoomOut,
      "0": () => (viewer.currentScaleValue = "auto"),
    };
    if (!typing) {
      map.z = () => cmdUndo(e.shiftKey);
      map.y = () => cmdUndo(true);
    }
    if (map[k]) {
      e.preventDefault();
      if (k === "o" || pdfDoc) map[k]();
    }
    return;
  }
  if (typing || !pdfDoc || e.altKey) return;
  if (e.key === "Delete" || e.key === "Backspace") {
    if (deleteSelected()) e.preventDefault();
  } else if (e.key === "Escape") {
    if (getTool() !== "select") setTool("select");
    else select(null);
  } else if (TOOL_KEYS[k] && !e.shiftKey && ensureEditable()) {
    setTool(TOOL_KEYS[k]);
  }
});

// ---------------------------------------------------------------- window
appWindow?.onCloseRequested(async (e) => {
  if (!(await confirmDiscard())) e.preventDefault();
});

if (inTauri) getCurrentWebview().onDragDropEvent((ev) => {
  const p = ev.payload;
  if (p.type === "enter" || p.type === "over") document.body.classList.add("dragover");
  else document.body.classList.remove("dragover");
  if (p.type === "drop") {
    const pdf = p.paths.find((x) => x.toLowerCase().endsWith(".pdf"));
    if (pdf) loadPath(pdf);
    else toast("Trascina un file PDF.", true);
  }
});

// block the browser's own context menu outside text fields
document.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement;
  if (!(t.isContentEditable || ["INPUT", "TEXTAREA"].includes(t.tagName))) e.preventDefault();
});

// ---------------------------------------------------------------- start
fillIcons();
refreshUi();
renderOptions();
void pdfjs;
if (inTauri) {
  invoke<string | null>("initial_file").then((p) => {
    if (p) loadPath(p);
  });
} else if (import.meta.env.DEV) {
  // browser preview for development: ?file=/some.pdf
  (window as any).__cartigliopdf = { cmdPdfA, state, buildOutput, loadPath, saveDoc, viewer };
  const f = new URLSearchParams(location.search).get("file");
  if (f) loadPath(f);
}
