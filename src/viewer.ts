// pdf.js viewer setup and document loading.
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, PageViewport } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { EventBus, PDFFindController, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import "pdfjs-dist/web/pdf_viewer.css";
import { promptText } from "./ui";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export const eventBus = new EventBus();
const container = document.getElementById("viewerContainer") as HTMLDivElement;
export const linkService = new PDFLinkService({ eventBus });
export const findController = new PDFFindController({ eventBus, linkService });
export const viewer = new PDFViewer({
  container,
  viewer: document.getElementById("viewer") as HTMLDivElement,
  eventBus,
  linkService,
  findController,
  annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
  annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
});
linkService.setViewer(viewer);

export let pdfDoc: PDFDocumentProxy | null = null;
/** Scale-1 viewports (page rotation applied), one per page. */
export let viewports: PageViewport[] = [];
export let formsModified = false;

const ASSETS = "/pdfjs/";

/** Opens bytes in pdf.js. Throws on invalid PDF; returns null if the user
 *  cancelled the password prompt. `encrypted` tells whether a password was used. */
export async function openPdf(
  bytes: Uint8Array,
  password?: string,
): Promise<{ doc: PDFDocumentProxy; encrypted: boolean; password?: string } | null> {
  let used = password;
  let cancelled = false;
  const task = pdfjs.getDocument({
    data: bytes.slice(), // pdf.js transfers the buffer to the worker
    password,
    cMapUrl: ASSETS + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: ASSETS + "standard_fonts/",
    wasmUrl: ASSETS + "wasm/",
    iccUrl: ASSETS + "iccs/",
  });
  task.onPassword = async (update: (pw: string) => void, reason: number) => {
    const pw = await promptText(
      "Documento protetto",
      reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? "Password errata, riprova:" : "Questo PDF richiede una password:",
      { password: true },
    );
    if (pw === null) {
      cancelled = true;
      task.destroy();
    } else {
      used = pw;
      update(pw);
    }
  };
  try {
    const doc = await task.promise;
    return { doc, encrypted: used !== undefined, password: used };
  } catch (e) {
    if (cancelled) return null;
    throw e;
  }
}

/** Shows a loaded document in the viewer, keeping page and zoom if asked. */
export async function showDocument(doc: PDFDocumentProxy, keep?: { page: number; scale: string }): Promise<void> {
  const old = pdfDoc;
  pdfDoc = doc;
  viewports = [];
  for (let i = 1; i <= doc.numPages; i++) {
    viewports.push((await doc.getPage(i)).getViewport({ scale: 1 }));
  }
  formsModified = false;
  (doc.annotationStorage as any).onSetModified = () => {
    formsModified = true;
    eventBus.dispatch("formsmodified", { source: null });
  };
  const ready = new Promise<void>((res) => eventBus.on("pagesinit", () => res(), { once: true }));
  viewer.setDocument(doc);
  linkService.setDocument(doc);
  await ready;
  if (keep) {
    viewer.currentScaleValue = keep.scale;
    viewer.currentPageNumber = Math.min(keep.page, doc.numPages);
  } else {
    viewer.currentScaleValue = "auto";
  }
  if (old && old !== doc) old.loadingTask.destroy();
}

export function closeDocument(): void {
  viewer.setDocument(null as unknown as PDFDocumentProxy);
  linkService.setDocument(null);
  pdfDoc?.loadingTask.destroy();
  pdfDoc = null;
  viewports = [];
}

/** Bytes including the values typed into form fields (if any). */
export async function bytesWithForms(base: Uint8Array): Promise<Uint8Array> {
  if (pdfDoc && formsModified) return new Uint8Array(await pdfDoc.saveDocument());
  return base;
}

export function currentView() {
  return { page: viewer.currentPageNumber, scale: viewer.currentScaleValue || "auto" };
}

export function pageView(index: number): any {
  return viewer.getPageView(index);
}

export { pdfjs };
