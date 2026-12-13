// Signature dialog: draw, type or import an image; saved signatures are kept
// in local storage. Resolves to a transparent PNG (bytes) or null.
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { el, openModal, toast } from "./ui";

const STORE = "cartigliopdf.signatures";
const MAX_SAVED = 8;

function loadSaved(): string[] {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "[]");
  } catch {
    return [];
  }
}
function storeSaved(list: string[]) {
  localStorage.setItem(STORE, JSON.stringify(list.slice(0, MAX_SAVED)));
}

/** Crops transparent margins; returns null if the canvas is empty. */
function trim(src: HTMLCanvasElement): HTMLCanvasElement | null {
  const ctx = src.getContext("2d")!;
  const { width: w, height: h } = src;
  const d = ctx.getImageData(0, 0, w, h).data;
  let x0 = w,
    y0 = h,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (d[(y * w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const pad = 4;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad);
  y1 = Math.min(h - 1, y1 + pad);
  const out = el("canvas", { width: x1 - x0 + 1, height: y1 - y0 + 1 });
  out.getContext("2d")!.drawImage(src, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

const toDataUrl = (c: HTMLCanvasElement) => c.toDataURL("image/png");

export function dataUrlToBytes(url: string): Uint8Array {
  const bin = atob(url.split(",")[1]);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Keeps the fonts that are installed: their text width differs from the
 *  generic fallback (document.fonts.check is unreliable for local fonts). */
function installedFonts(names: string[]): string[] {
  const ctx = document.createElement("canvas").getContext("2d")!;
  const sample = "Mario Rossi firma 0123";
  const width = (font: string) => {
    ctx.font = `40px ${font}`;
    return ctx.measureText(sample).width;
  };
  const bases = ["monospace", "serif", "sans-serif"].map((b) => [b, width(b)] as const);
  return names.filter((n) => bases.some(([b, w]) => Math.abs(width(`"${n}", ${b}`) - w) > 0.5));
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("Immagine non valida"));
    img.src = src;
  });
}

export function signatureDialog(): Promise<string | null> {
  return new Promise((resolve) => {
    const m = openModal("Firma", () => resolve(null));
    const finish = (url: string | null, save: boolean) => {
      if (url && save) storeSaved([url, ...loadSaved().filter((s) => s !== url)]);
      m.close();
      resolve(url);
    };

    // ---- saved signatures
    const savedBox = el("div", { class: "saved-sigs" });
    const renderSaved = () => {
      const list = loadSaved();
      savedBox.replaceChildren(
        ...list.map((url) => {
          const x = el("button", { class: "x", title: "Elimina firma salvata" }, "✕");
          x.addEventListener("click", (e) => {
            e.stopPropagation();
            storeSaved(loadSaved().filter((s) => s !== url));
            renderSaved();
          });
          const item = el("div", { class: "saved-sig", title: "Usa questa firma" }, el("img", { src: url }), x);
          item.addEventListener("click", () => finish(url, false));
          return item;
        }),
      );
      savedSection.hidden = list.length === 0;
    };
    const savedSection = el("div", {}, el("div", { class: "muted" }, "Firme salvate: fai clic per usarne una"), savedBox);

    // ---- tabs
    const tabs = el("div", { class: "tabs" });
    const body = el("div");
    const saveChk = el("input", { type: "checkbox", checked: true });
    let current: () => Promise<string | null> = async () => null;

    // draw
    const pad = el("canvas", { class: "sigpad", width: 1200, height: 400 });
    pad.style.width = "600px";
    pad.style.height = "200px";
    const pctx = pad.getContext("2d")!;
    let penColor = "#0b2a8a";
    let penWidth = 5;
    let drawing = false;
    let last: [number, number] | null = null;
    let mid: [number, number] | null = null;
    const pos = (e: PointerEvent): [number, number] => {
      const r = pad.getBoundingClientRect();
      return [((e.clientX - r.left) * pad.width) / r.width, ((e.clientY - r.top) * pad.height) / r.height];
    };
    pad.addEventListener("pointerdown", (e) => {
      drawing = true;
      pad.setPointerCapture(e.pointerId);
      last = pos(e);
      mid = last;
      pctx.fillStyle = penColor;
      pctx.beginPath();
      pctx.arc(last[0], last[1], penWidth / 2, 0, Math.PI * 2);
      pctx.fill();
    });
    pad.addEventListener("pointermove", (e) => {
      if (!drawing || !last || !mid) return;
      for (const ce of e.getCoalescedEvents?.() ?? [e]) {
        const p = pos(ce);
        const nm: [number, number] = [(last[0] + p[0]) / 2, (last[1] + p[1]) / 2];
        pctx.strokeStyle = penColor;
        pctx.lineWidth = penWidth;
        pctx.lineCap = "round";
        pctx.lineJoin = "round";
        pctx.beginPath();
        pctx.moveTo(mid[0], mid[1]);
        pctx.quadraticCurveTo(last[0], last[1], nm[0], nm[1]);
        pctx.stroke();
        last = p;
        mid = nm;
      }
    });
    const stop = () => (drawing = false);
    pad.addEventListener("pointerup", stop);
    pad.addEventListener("pointercancel", stop);
    const penColorIn = el("input", { type: "color", value: penColor });
    penColorIn.addEventListener("input", () => (penColor = penColorIn.value));
    const penWidthIn = el("input", { type: "range", min: "2", max: "12", value: String(penWidth) });
    penWidthIn.addEventListener("input", () => (penWidth = +penWidthIn.value));
    const drawTab = el(
      "div",
      {},
      pad,
      el(
        "div",
        { class: "row" },
        el("label", {}, "Colore ", penColorIn),
        el("label", {}, "Spessore ", penWidthIn),
        el("button", { class: "secondary", onclick: () => pctx.clearRect(0, 0, pad.width, pad.height) }, "Cancella"),
      ),
    );
    const drawGet = async () => {
      const t = trim(pad);
      return t ? toDataUrl(t) : null;
    };

    // type
    const FONTS = installedFonts([
      // Windows
      "Segoe Script", "Ink Free", "Lucida Handwriting", "Brush Script MT", "Segoe Print",
      // macOS
      "Snell Roundhand", "Apple Chancery", "Bradley Hand", "Savoye LET", "Noteworthy",
      // Linux
      "URW Chancery L", "Z003", "TeX Gyre Chorus", "Comic Neue",
    ]);
    const nameIn = el("input", { type: "text", placeholder: "Nome e cognome" });
    const fontSel = el(
      "select",
      {},
      ...FONTS.map((f) => el("option", { value: `"${f}"` }, f)),
      el("option", { value: "cursive" }, FONTS.length ? "Corsivo di sistema" : "Corsivo"),
    );
    const typeColor = el("input", { type: "color", value: "#0b2a8a" });
    const preview = el("div", { class: "sig-preview" });
    const typeCanvas = () => {
      const c = el("canvas", { width: 1400, height: 300 });
      const ctx = c.getContext("2d")!;
      ctx.font = `110px ${fontSel.value}, cursive`;
      ctx.fillStyle = typeColor.value;
      ctx.textBaseline = "middle";
      ctx.fillText(nameIn.value, 30, 150, 1340);
      return trim(c);
    };
    const updPreview = () => {
      const t = nameIn.value.trim() ? typeCanvas() : null;
      preview.replaceChildren(t ? el("img", { src: toDataUrl(t) }) : el("span", { class: "muted" }, "Anteprima"));
    };
    nameIn.addEventListener("input", updPreview);
    fontSel.addEventListener("change", updPreview);
    typeColor.addEventListener("input", updPreview);
    const typeTab = el(
      "div",
      {},
      el("div", { class: "row" }, nameIn),
      el("div", { class: "row" }, el("label", {}, "Stile ", fontSel), el("label", {}, "Colore ", typeColor)),
      preview,
    );
    const typeGet = async () => {
      if (!nameIn.value.trim()) return null;
      const t = typeCanvas();
      return t ? toDataUrl(t) : null;
    };

    // image
    let imgUrl: string | null = null;
    const imgPreview = el("div", { class: "sig-preview" }, el("span", { class: "muted" }, "Nessuna immagine"));
    const removeWhite = el("input", { type: "checkbox", checked: true });
    const processImage = async (): Promise<string | null> => {
      if (!imgUrl) return null;
      const img = await loadImage(imgUrl);
      const k = Math.min(1, 1600 / img.width);
      const c = el("canvas", { width: Math.round(img.width * k), height: Math.round(img.height * k) });
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0, c.width, c.height);
      if (removeWhite.checked) {
        const id = ctx.getImageData(0, 0, c.width, c.height);
        const d = id.data;
        for (let i = 0; i < d.length; i += 4) {
          const lum = (d[i] + d[i + 1] + d[i + 2]) / 3;
          // fade near-white pixels to transparent (soft edge between 200 and 240)
          if (lum > 240) d[i + 3] = 0;
          else if (lum > 200) d[i + 3] = Math.round(d[i + 3] * ((240 - lum) / 40));
        }
        ctx.putImageData(id, 0, 0);
      }
      const t = trim(c);
      return t ? toDataUrl(t) : null;
    };
    const refreshImg = async () => {
      const u = await processImage();
      imgPreview.replaceChildren(u ? el("img", { src: u }) : el("span", { class: "muted" }, "Nessuna immagine"));
    };
    removeWhite.addEventListener("change", refreshImg);
    const pick = el("button", {
      class: "secondary",
      onclick: async () => {
        const path = await open({ filters: [{ name: "Immagini", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"] }] });
        if (!path || Array.isArray(path)) return;
        try {
          const bytes = new Uint8Array(await invoke<ArrayBuffer>("read_file", { path }));
          if (imgUrl) URL.revokeObjectURL(imgUrl);
          imgUrl = URL.createObjectURL(new Blob([bytes]));
          await refreshImg();
        } catch (e) {
          toast(String(e), true);
        }
      },
    }, "Scegli immagine…");
    const imageTab = el(
      "div",
      {},
      el("div", { class: "row" }, pick, el("label", {}, removeWhite, " Rendi trasparente lo sfondo bianco")),
      imgPreview,
      el("div", { class: "muted" }, "Suggerimento: una foto della firma su carta bianca funziona bene."),
    );

    const TABS: [string, HTMLElement, () => Promise<string | null>][] = [
      ["Disegna", drawTab, drawGet],
      ["Digita", typeTab, typeGet],
      ["Immagine", imageTab, processImage],
    ];
    const show = (i: number) => {
      tabs.querySelectorAll("button").forEach((b, j) => b.classList.toggle("active", i === j));
      body.replaceChildren(TABS[i][1]);
      current = TABS[i][2];
      if (i === 1) setTimeout(() => nameIn.focus());
    };
    TABS.forEach(([name], i) => tabs.append(el("button", { onclick: () => show(i) }, name)));

    const ok = async () => {
      const url = await current();
      if (!url) {
        toast("La firma è vuota.", true);
        return;
      }
      finish(url, saveChk.checked);
    };
    m.box.append(
      savedSection,
      el("div", { style: "height:10px" }),
      tabs,
      body,
      el(
        "div",
        { class: "buttons" },
        el("label", { style: "margin-right:auto" }, saveChk, " Salva questa firma per riutilizzarla"),
        el("button", { class: "secondary", onclick: () => finish(null, false) }, "Annulla"),
        el("button", { class: "primary", onclick: ok }, "Inserisci firma"),
      ),
    );
    renderSaved();
    show(0);
    updPreview();
  });
}
