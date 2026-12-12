// Overlay layer: shows the user's objects on top of each pdf.js page and
// handles creating, selecting, moving, resizing and editing them.
import {
  BASELINE,
  CSS_FONT,
  LINE_HEIGHT,
  assets,
  checkpoint,
  dropCheckpoint,
  newId,
  state,
  type FontName,
  type ImageObj,
  type InkObj,
  type Obj,
  type RectObj,
  type TextObj,
} from "./model";
import { eventBus, pageView, viewer, viewports } from "./viewer";
import { el, toast } from "./ui";
import { icon } from "./icons";

export type Tool =
  | "select"
  | "text"
  | "edittext"
  | "highlight"
  | "ink"
  | "rect"
  | "whiteout"
  | "check"
  | "cross"
  | "date"
  | "place";

export const opts = {
  font: "Helvetica" as FontName,
  size: 12,
  bold: false,
  italic: false,
  textColor: "#000000",
  inkColor: "#1a3fb0",
  inkWidth: 2,
  highlightColor: "#ffe14d",
  rectColor: "#c8102e",
  rectWidth: 1.5,
  markColor: "#1a3fb0",
  markSize: 14,
};

export const hooks = { changed: () => {} };

let tool: Tool = "select";
let selectedId: string | null = null;
let editingId: string | null = null;
let pendingAsset: { id: string; w: number; h: number } | null = null;

const MULTIPLY_PREVIEW_OPACITY = 0.4;

// ---------------------------------------------------------------- tools
export function getTool(): Tool {
  return tool;
}

export function setTool(t: Tool): void {
  if (editingId) finishEdit();
  tool = t;
  if (t !== "place") pendingAsset = null;
  if (t !== "select") select(null);
  document.body.classList.remove("mode-draw", "mode-place", "mode-text", "mode-edittext");
  const mode = {
    select: "",
    text: "mode-text",
    edittext: "mode-edittext",
    highlight: "mode-draw",
    ink: "mode-draw",
    rect: "mode-draw",
    whiteout: "mode-draw",
    check: "mode-place",
    cross: "mode-place",
    date: "mode-place",
    place: "mode-place",
  }[t];
  if (mode) document.body.classList.add(mode);
  document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) => b.classList.toggle("active", b.dataset.tool === t));
  if (t === "edittext") toast("Fai clic su un testo del PDF per modificarlo.");
  renderOptions();
}

/** Arms the "place" tool with an image (signature or picture). */
export function armPlacement(assetId: string, widthPt: number): void {
  const a = assets.get(assetId)!;
  pendingAsset = { id: assetId, w: widthPt, h: (widthPt * a.h) / a.w };
  setTool("place");
  toast("Fai clic sulla pagina dove vuoi inserirla.");
}

// ---------------------------------------------------------------- rendering
const find = (id: string | null) => state.objs.find((o) => o.id === id);

function scaleOf(page: number): number {
  return pageView(page)?.viewport?.scale ?? 1;
}

function layerOf(page: number): HTMLDivElement | null {
  const pv = pageView(page);
  if (!pv?.div) return null;
  let layer = pv.div.querySelector(":scope > .objLayer") as HTMLDivElement | null;
  if (!layer) {
    layer = el("div", { class: "objLayer" });
    layer.dataset.page = String(page);
    layer.addEventListener("pointerdown", onLayerDown);
    pv.div.append(layer);
  }
  return layer;
}

export function renderPage(page: number): void {
  const layer = layerOf(page);
  if (!layer) return;
  const s = scaleOf(page);
  const editing = editingId ? layer.querySelector(`[data-id="${editingId}"][contenteditable]`) : null;
  for (const child of [...layer.children]) if (child !== editing) child.remove();
  for (const o of state.objs) {
    if (o.page !== page || o.id === editingId) continue;
    layer.append(objEl(o, s));
  }
}

export function renderAll(): void {
  const n = viewer.pagesCount;
  for (let i = 0; i < n; i++) {
    const pv = pageView(i);
    if (pv?.div?.querySelector(".objLayer") || state.objs.some((o) => o.page === i)) renderPage(i);
  }
}

eventBus.on("pagerender", (e: any) => renderPage(e.pageNumber - 1));
eventBus.on("pagerendered", (e: any) => renderPage(e.pageNumber - 1));
eventBus.on("scalechanging", () => requestAnimationFrame(renderAll));

function place(e: HTMLElement, x: number, y: number, w: number | null, h: number | null, s: number) {
  e.style.left = `${x * s}px`;
  e.style.top = `${y * s}px`;
  if (w !== null) e.style.width = `${w * s}px`;
  if (h !== null) e.style.height = `${h * s}px`;
}

function objEl(o: Obj, s: number): HTMLElement {
  const e = el("div", { class: `obj ${o.type}` });
  e.dataset.id = o.id;
  switch (o.type) {
    case "text":
      place(e, o.x, o.y, null, null, s);
      Object.assign(e.style, {
        fontFamily: CSS_FONT[o.font],
        fontSize: `${o.size * s}px`,
        fontWeight: o.bold ? "bold" : "normal",
        fontStyle: o.italic ? "italic" : "normal",
        color: o.color,
        lineHeight: String(LINE_HEIGHT),
      });
      e.textContent = o.text;
      e.addEventListener("dblclick", () => startEdit(o.id));
      break;
    case "rect":
      place(e, o.x, o.y, o.w, o.h, s);
      Object.assign(e.style, {
        background: o.fill ?? "transparent",
        border: o.stroke ? `${Math.max(1, o.lineWidth * s)}px solid ${o.stroke}` : "none",
        opacity: String(o.multiply ? MULTIPLY_PREVIEW_OPACITY : o.opacity),
      });
      break;
    case "ink": {
      place(e, o.x, o.y, o.w, o.h, s);
      const paths = o.strokes
        .map((st) => `<path d="${st.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join(" ")}${st.length === 1 ? " l0.01 0" : ""}"/>`)
        .join("");
      e.innerHTML = `<svg viewBox="0 0 ${Math.max(o.w, 0.01)} ${Math.max(o.h, 0.01)}" preserveAspectRatio="none"><g fill="none" stroke="${o.color}" stroke-width="${o.lineWidth}" stroke-linecap="round" stroke-linejoin="round" opacity="${o.opacity}">${paths}</g></svg>`;
      break;
    }
    case "image": {
      place(e, o.x, o.y, o.w, o.h, s);
      const a = assets.get(o.asset);
      if (a) e.append(el("img", { src: a.url, draggable: false }));
      break;
    }
  }
  if (o.id === selectedId) decorate(e, o);
  e.addEventListener("pointerdown", (ev) => onObjDown(ev, o.id));
  return e;
}

function decorate(e: HTMLElement, o: Obj) {
  e.classList.add("sel");
  if (o.type !== "text") {
    const h = el("div", { class: "handle" });
    h.addEventListener("pointerdown", (ev) => onResizeDown(ev, o.id));
    e.append(h);
  }
  const del = el("button", { class: "del", title: "Elimina (Canc)" });
  del.innerHTML = icon("cross");
  del.addEventListener("pointerdown", (ev) => ev.stopPropagation());
  del.addEventListener("click", (ev) => {
    ev.stopPropagation();
    deleteSelected();
  });
  e.append(del);
}

// ---------------------------------------------------------------- selection
export function select(id: string | null): void {
  if (selectedId === id) return;
  const prev = find(selectedId);
  selectedId = id;
  if (prev) renderPage(prev.page);
  const cur = find(id);
  if (cur) renderPage(cur.page);
  renderOptions();
}

export function deleteSelected(): boolean {
  const o = find(selectedId);
  if (!o) return false;
  checkpoint();
  state.objs = state.objs.filter((x) => x !== o);
  selectedId = null;
  renderPage(o.page);
  renderOptions();
  hooks.changed();
  return true;
}

export function clearSelection(): void {
  selectedId = null;
  editingId = null;
}

export function isEditingText(): boolean {
  return editingId !== null;
}

function add(o: Obj, doSelect = true): void {
  checkpoint();
  state.objs.push(o);
  if (doSelect) selectedId = o.id;
  renderPage(o.page);
  renderOptions();
  hooks.changed();
}

// ---------------------------------------------------------------- pointer helpers
function ptIn(layer: HTMLElement, page: number, ev: { clientX: number; clientY: number }): [number, number] {
  const r = layer.getBoundingClientRect();
  const s = scaleOf(page);
  return [(ev.clientX - r.left) / s, (ev.clientY - r.top) / s];
}

function drag(ev: PointerEvent, move: (e: PointerEvent) => void, up: (e: PointerEvent) => void) {
  const target = ev.currentTarget as HTMLElement;
  target.setPointerCapture(ev.pointerId);
  const onMove = (e: PointerEvent) => move(e);
  const onUp = (e: PointerEvent) => {
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", onUp);
    target.removeEventListener("pointercancel", onUp);
    up(e);
  };
  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", onUp);
  target.addEventListener("pointercancel", onUp);
}

// ---------------------------------------------------------------- object move / resize
function onObjDown(ev: PointerEvent, id: string) {
  if (tool !== "select" && tool !== "text" && tool !== "edittext") return;
  if (ev.button !== 0 || id === editingId) return;
  ev.stopPropagation();
  ev.preventDefault();
  if (editingId) finishEdit();
  const o = find(id);
  if (!o) return;
  if (selectedId !== id) select(id);
  const s = scaleOf(o.page);
  const sx = ev.clientX,
    sy = ev.clientY;
  const ox = o.x,
    oy = o.y;
  let moved = false;
  const elem = ev.currentTarget as HTMLElement;
  drag(
    ev,
    (e) => {
      const dx = (e.clientX - sx) / s,
        dy = (e.clientY - sy) / s;
      if (!moved && Math.hypot(dx, dy) * s < 3) return;
      if (!moved) checkpoint();
      moved = true;
      o.x = ox + dx;
      o.y = oy + dy;
      elem.style.left = `${o.x * s}px`;
      elem.style.top = `${o.y * s}px`;
    },
    () => {
      if (moved) hooks.changed();
    },
  );
}

function onResizeDown(ev: PointerEvent, id: string) {
  ev.stopPropagation();
  ev.preventDefault();
  const o = find(id) as RectObj | ImageObj | InkObj | undefined;
  if (!o) return;
  const s = scaleOf(o.page);
  const sx = ev.clientX,
    sy = ev.clientY;
  const w0 = o.w,
    h0 = o.h;
  const strokes0 = o.type === "ink" ? o.strokes.map((st) => st.map((p) => [...p] as [number, number])) : null;
  const keepAspect = o.type !== "rect";
  const elem = (ev.currentTarget as HTMLElement).parentElement!;
  let started = false;
  drag(
    ev,
    (e) => {
      if (!started) checkpoint();
      started = true;
      let w = Math.max(4, w0 + (e.clientX - sx) / s);
      let h = Math.max(4, h0 + (e.clientY - sy) / s);
      if (keepAspect && w0 > 0 && h0 > 0) {
        const k = Math.max(w / w0, h / h0);
        w = w0 * k;
        h = h0 * k;
      }
      o.w = w;
      o.h = h;
      if (o.type === "ink" && strokes0) {
        const kx = w0 ? w / w0 : 1,
          ky = h0 ? h / h0 : 1;
        o.strokes = strokes0.map((st) => st.map(([x, y]) => [x * kx, y * ky] as [number, number]));
        o.lineWidth = Math.max(0.5, o.lineWidth); // keep pen width
      }
      elem.style.width = `${w * s}px`;
      elem.style.height = `${h * s}px`;
      if (o.type === "ink") renderPage(o.page);
    },
    () => {
      if (started) {
        renderPage(o.page);
        hooks.changed();
      }
    },
  );
}

// ---------------------------------------------------------------- creation
function onLayerDown(ev: PointerEvent) {
  if (ev.button !== 0) return;
  const layer = ev.currentTarget as HTMLDivElement;
  const page = +layer.dataset.page!;
  const [x, y] = ptIn(layer, page, ev);
  switch (tool) {
    case "text": {
      ev.preventDefault();
      if (editingId) {
        finishEdit();
        return;
      }
      const o: TextObj = {
        id: newId(),
        type: "text",
        page,
        x,
        y: y - opts.size * 0.6,
        text: "",
        size: opts.size,
        font: opts.font,
        bold: opts.bold,
        italic: opts.italic,
        color: opts.textColor,
      };
      add(o);
      startEdit(o.id, true);
      return;
    }
    case "date": {
      const d = new Date();
      const p2 = (n: number) => String(n).padStart(2, "0");
      add({
        id: newId(),
        type: "text",
        page,
        x,
        y: y - opts.size * 0.6,
        text: `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`,
        size: opts.size,
        font: opts.font,
        bold: opts.bold,
        italic: opts.italic,
        color: opts.textColor,
      });
      setTool("select");
      return;
    }
    case "check":
    case "cross": {
      const z = opts.markSize;
      const strokes: [number, number][][] =
        tool === "check"
          ? [[[0.08 * z, 0.55 * z], [0.38 * z, 0.85 * z], [0.92 * z, 0.15 * z]]]
          : [
              [[0.12 * z, 0.12 * z], [0.88 * z, 0.88 * z]],
              [[0.88 * z, 0.12 * z], [0.12 * z, 0.88 * z]],
            ];
      add({
        id: newId(),
        type: "ink",
        page,
        x: x - z / 2,
        y: y - z / 2,
        w: z,
        h: z,
        strokes,
        color: opts.markColor,
        lineWidth: Math.max(1, z / 8),
        opacity: 1,
      });
      return;
    }
    case "place": {
      if (!pendingAsset) return;
      const { id, w, h } = pendingAsset;
      add({ id: newId(), type: "image", page, x: x - w / 2, y: y - h / 2, w, h, asset: id });
      const keep = selectedId;
      setTool("select");
      select(keep);
      return;
    }
    case "highlight":
    case "rect":
    case "whiteout":
      ev.preventDefault();
      dragRect(ev, layer, page, x, y);
      return;
    case "ink":
      ev.preventDefault();
      dragInk(ev, layer, page, x, y);
      return;
  }
}

function dragRect(ev: PointerEvent, layer: HTMLDivElement, page: number, x0: number, y0: number) {
  const s = scaleOf(page);
  const kind = tool;
  const prev = el("div", { class: "drawPreview" });
  const color = kind === "highlight" ? opts.highlightColor : kind === "rect" ? opts.rectColor : "#ffffff";
  Object.assign(prev.style, {
    background: kind === "rect" ? "transparent" : color,
    border: kind === "rect" ? `${Math.max(1, opts.rectWidth * s)}px solid ${color}` : kind === "whiteout" ? "1px dashed #999" : "none",
    opacity: kind === "highlight" ? String(MULTIPLY_PREVIEW_OPACITY) : "1",
  });
  layer.append(prev);
  let rect = { x: x0, y: y0, w: 0, h: 0 };
  drag(
    ev,
    (e) => {
      const [x, y] = ptIn(layer, page, e);
      rect = { x: Math.min(x, x0), y: Math.min(y, y0), w: Math.abs(x - x0), h: Math.abs(y - y0) };
      place(prev, rect.x, rect.y, rect.w, rect.h, s);
    },
    () => {
      prev.remove();
      if (rect.w < 2 || rect.h < 2) return;
      const o: RectObj = {
        id: newId(),
        type: "rect",
        page,
        ...rect,
        fill: kind === "rect" ? null : color,
        stroke: kind === "rect" ? color : null,
        lineWidth: opts.rectWidth,
        opacity: 1,
        multiply: kind === "highlight",
      };
      add(o, false);
    },
  );
}

function dragInk(ev: PointerEvent, layer: HTMLDivElement, page: number, x0: number, y0: number) {
  const s = scaleOf(page);
  const pts: [number, number][] = [[x0, y0]];
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("class", "drawPreview");
  Object.assign(svg.style, { left: "0", top: "0", width: "100%", height: "100%", overflow: "visible" });
  const path = document.createElementNS(svgNS, "polyline");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", opts.inkColor);
  path.setAttribute("stroke-width", String(opts.inkWidth * s));
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  layer.append(svg);
  const redraw = () => path.setAttribute("points", pts.map(([x, y]) => `${x * s},${y * s}`).join(" "));
  redraw();
  drag(
    ev,
    (e) => {
      const evs = e.getCoalescedEvents?.() ?? [e];
      for (const ce of evs) {
        const p = ptIn(layer, page, ce);
        const last = pts[pts.length - 1];
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.6) pts.push(p);
      }
      redraw();
    },
    () => {
      svg.remove();
      const pad = opts.inkWidth / 2;
      const xs = pts.map((p) => p[0]),
        ys = pts.map((p) => p[1]);
      const minX = Math.min(...xs) - pad,
        minY = Math.min(...ys) - pad;
      const o: InkObj = {
        id: newId(),
        type: "ink",
        page,
        x: minX,
        y: minY,
        w: Math.max(...xs) + pad - minX,
        h: Math.max(...ys) + pad - minY,
        strokes: [pts.map(([x, y]) => [+(x - minX).toFixed(2), +(y - minY).toFixed(2)] as [number, number])],
        color: opts.inkColor,
        lineWidth: opts.inkWidth,
        opacity: 1,
      };
      add(o, false);
    },
  );
}

// ---------------------------------------------------------------- text editing
let editIsNew = false;

export function startEdit(id: string, isNew = false): void {
  const o = find(id);
  if (!o || o.type !== "text") return;
  if (editingId && editingId !== id) finishEdit();
  editingId = id;
  editIsNew = isNew;
  selectedId = id;
  const layer = layerOf(o.page);
  if (!layer) return;
  renderPage(o.page);
  layer.querySelectorAll(`[data-id="${id}"]`).forEach((n) => n.remove());
  const e = objEl(o, scaleOf(o.page));
  e.classList.remove("sel");
  e.querySelectorAll(".handle,.del").forEach((n) => n.remove());
  e.contentEditable = "plaintext-only";
  e.spellcheck = false;
  layer.append(e);
  e.addEventListener("blur", () => finishEdit());
  e.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Escape") e.blur();
  });
  e.addEventListener("pointerdown", (ev) => ev.stopPropagation());
  setTimeout(() => {
    e.focus();
    const r = document.createRange();
    r.selectNodeContents(e);
    if (!isNew) {
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(r);
    }
  });
  renderOptions();
}

export function finishEdit(): void {
  const id = editingId;
  if (!id) return;
  editingId = null;
  const o = find(id) as TextObj | undefined;
  if (!o) return;
  const layer = layerOf(o.page);
  const e = layer?.querySelector(`[data-id="${id}"][contenteditable]`) as HTMLElement | null;
  const text = (e?.innerText ?? o.text).replace(/ /g, " ").replace(/\n$/, "");
  if (!text.trim()) {
    if (editIsNew) {
      // created and left empty: as if nothing happened
      state.objs = state.objs.filter((x) => x !== o);
      dropCheckpoint();
    } else {
      checkpoint();
      state.objs = state.objs.filter((x) => x !== o);
    }
    selectedId = null;
  } else if (text !== o.text) {
    if (!editIsNew) checkpoint();
    o.text = text;
  }
  renderPage(o.page);
  renderOptions();
  hooks.changed();
  if (tool === "text") setTool("select");
}

// ---------------------------------------------------------------- edit existing text
document.getElementById("viewerContainer")!.addEventListener("click", (ev) => {
  if (tool !== "edittext") return;
  const span = (ev.target as HTMLElement).closest(".textLayer span") as HTMLElement | null;
  if (!span || span.querySelector("span") || !span.textContent?.trim()) return;
  const pageDiv = span.closest(".page") as HTMLElement | null;
  if (!pageDiv) return;
  const page = +pageDiv.dataset.pageNumber! - 1;
  const layer = layerOf(page);
  if (!layer) return;
  getSelection()?.removeAllRanges();
  const s = scaleOf(page);
  const L = layer.getBoundingClientRect();
  const r = span.getBoundingClientRect();
  const x = (r.left - L.left) / s,
    y = (r.top - L.top) / s,
    w = r.width / s,
    h = r.height / s;
  if (w <= 0 || h <= 0 || h > 200) return;
  const ff = getComputedStyle(span).fontFamily.toLowerCase();
  const font: FontName = ff.includes("monospace") ? "Courier" : /(^|[ ,"])serif/.test(ff) && !ff.includes("sans") ? "Times" : "Helvetica";
  const size = Math.round(h * 0.92 * 10) / 10;
  // pdf.js places the span top at baseline - ascent; approximate ascent 0.8
  const baseline = y + h * 0.8;
  checkpoint();
  const white: RectObj = {
    id: newId(),
    type: "rect",
    page,
    x: x - 0.6,
    y: y - 0.4,
    w: w + 1.2,
    h: h + 0.8,
    fill: "#ffffff",
    stroke: null,
    lineWidth: 0,
    opacity: 1,
  };
  const t: TextObj = {
    id: newId(),
    type: "text",
    page,
    x,
    y: baseline - BASELINE[font] * size,
    text: span.textContent!,
    size,
    font,
    bold: false,
    italic: false,
    color: opts.textColor,
  };
  state.objs.push(white, t);
  hooks.changed();
  setTool("select");
  startEdit(t.id, false);
});

// ---------------------------------------------------------------- text selection menu
const selMenu = document.getElementById("selMenu")!;

document.getElementById("viewerContainer")!.addEventListener("pointerup", () => {
  if (tool !== "select") return;
  setTimeout(() => {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
    const node = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
    if (!node?.closest(".textLayer")) return;
    const rects = [...sel.getRangeAt(0).getClientRects()];
    const last = rects[rects.length - 1];
    if (!last) return;
    selMenu.style.left = `${Math.min(last.right, innerWidth - 300)}px`;
    selMenu.style.top = `${last.bottom + 6}px`;
    selMenu.hidden = false;
  });
});
document.addEventListener("pointerdown", (e) => {
  if (!selMenu.contains(e.target as Node)) selMenu.hidden = true;
});
document.getElementById("viewerContainer")!.addEventListener("scroll", () => (selMenu.hidden = true));

selMenu.addEventListener("click", async (ev) => {
  const kind = (ev.target as HTMLElement).closest("button")?.dataset.sel;
  const sel = getSelection();
  selMenu.hidden = true;
  if (!kind || !sel || sel.isCollapsed) return;
  if (kind === "copy") {
    try {
      await navigator.clipboard.writeText(sel.toString());
      toast("Testo copiato.");
    } catch {
      document.execCommand("copy");
    }
    return;
  }
  const layers = [...document.querySelectorAll<HTMLDivElement>(".objLayer")].map((l) => ({ l, r: l.getBoundingClientRect() }));
  const made: RectObj[] = [];
  for (const cr of sel.getRangeAt(0).getClientRects()) {
    if (cr.width < 1 || cr.height < 1) continue;
    const cx = cr.left + cr.width / 2,
      cy = cr.top + cr.height / 2;
    const hit = layers.find(({ r }) => cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom);
    if (!hit) continue;
    const page = +hit.l.dataset.page!;
    const s = scaleOf(page);
    if (cr.height > hit.r.height * 0.1) continue; // whole-element boxes
    const x = (cr.left - hit.r.left) / s,
      y = (cr.top - hit.r.top) / s,
      w = cr.width / s,
      h = cr.height / s;
    if (made.some((m) => m.page === page && Math.abs(m.x - x) < 0.5 && Math.abs(m.y - y) < 0.5)) continue;
    const thick = Math.max(0.7, h * 0.07);
    const base = { id: newId(), type: "rect" as const, page, stroke: null, lineWidth: 0, opacity: 1 };
    if (kind === "highlight") made.push({ ...base, x, y, w, h, fill: opts.highlightColor, multiply: true });
    else if (kind === "underline") made.push({ ...base, x, y: y + h * 0.92, w, h: thick, fill: opts.markColor });
    else made.push({ ...base, x, y: y + h * 0.55, w, h: thick, fill: opts.markColor });
  }
  sel.removeAllRanges();
  if (!made.length) return;
  checkpoint();
  state.objs.push(...made);
  new Set(made.map((m) => m.page)).forEach(renderPage);
  hooks.changed();
});

// ---------------------------------------------------------------- options bar
const bar = document.getElementById("optionsBar")!;

function colorInput(value: string, on: (v: string) => void) {
  const i = el("input", { type: "color", value });
  i.addEventListener("input", () => on(i.value));
  return i;
}
function numInput(value: number, min: number, max: number, step: number, on: (v: number) => void) {
  const i = el("input", { type: "number", value: String(value), min: String(min), max: String(max), step: String(step) });
  i.addEventListener("change", () => {
    const v = Math.min(max, Math.max(min, +i.value || value));
    on(v);
  });
  return i;
}
function lbl(text: string, ...c: Node[]) {
  return el("label", {}, text, ...c);
}

/** Applies a property change to the selected object (undoable). */
function editSel<T extends Obj>(fn: (o: T) => void) {
  const o = find(selectedId) as T | undefined;
  if (!o) return;
  checkpoint();
  fn(o);
  if (editingId === o.id) {
    // restyle the live editor without losing focus
    const e = layerOf(o.page)?.querySelector(`[data-id="${o.id}"][contenteditable]`) as HTMLElement | null;
    const t = o as unknown as TextObj;
    if (e) {
      const s = scaleOf(o.page);
      Object.assign(e.style, {
        fontFamily: CSS_FONT[t.font],
        fontSize: `${t.size * s}px`,
        fontWeight: t.bold ? "bold" : "normal",
        fontStyle: t.italic ? "italic" : "normal",
        color: t.color,
      });
    }
  } else renderPage(o.page);
  hooks.changed();
}

function textControls(get: () => { font: FontName; size: number; bold: boolean; italic: boolean; color: string }, set: (k: string, v: unknown) => void) {
  const v = get();
  const font = el("select", {}, ...(["Helvetica", "Times", "Courier"] as FontName[]).map((f) => el("option", { value: f, selected: f === v.font }, f === "Times" ? "Times" : f)));
  font.addEventListener("change", () => set("font", font.value));
  const bold = el("button", { class: `toggle ${v.bold ? "on" : ""}`, title: "Grassetto" });
  bold.innerHTML = icon("bold");
  bold.addEventListener("mousedown", (e) => e.preventDefault());
  bold.addEventListener("click", () => {
    bold.classList.toggle("on");
    set("bold", bold.classList.contains("on"));
  });
  const ital = el("button", { class: `toggle ${v.italic ? "on" : ""}`, title: "Corsivo" });
  ital.innerHTML = icon("italic");
  ital.addEventListener("mousedown", (e) => e.preventDefault());
  ital.addEventListener("click", () => {
    ital.classList.toggle("on");
    set("italic", ital.classList.contains("on"));
  });
  return [
    lbl("Carattere", font),
    lbl("Dimensione", numInput(v.size, 4, 144, 0.5, (n) => set("size", n))),
    bold,
    ital,
    lbl("Colore", colorInput(v.color, (c) => set("color", c))),
  ];
}

export function renderOptions(): void {
  bar.replaceChildren();
  const o = find(selectedId);
  if (o) {
    if (o.type === "text") {
      bar.append(
        el("span", {}, "Testo selezionato:"),
        ...textControls(
          () => o,
          (k, v) => editSel<TextObj>((t) => ((t as any)[k] = v)),
        ),
        el("span", { class: "hint" }, "Doppio clic per modificare il testo"),
      );
    } else if (o.type === "rect") {
      const isOutline = !!o.stroke;
      bar.append(
        el("span", {}, o.multiply ? "Evidenziazione:" : isOutline ? "Rettangolo:" : "Riquadro:"),
        lbl(
          "Colore",
          colorInput((o.stroke ?? o.fill)!, (c) =>
            editSel<RectObj>((r) => {
              if (r.stroke) r.stroke = c;
              else r.fill = c;
            }),
          ),
        ),
        isOutline ? lbl("Spessore", numInput(o.lineWidth, 0.25, 20, 0.25, (n) => editSel<RectObj>((r) => (r.lineWidth = n)))) : "",
      );
    } else if (o.type === "ink") {
      bar.append(
        el("span", {}, "Disegno:"),
        lbl("Colore", colorInput(o.color, (c) => editSel<InkObj>((r) => (r.color = c)))),
        lbl("Spessore", numInput(o.lineWidth, 0.25, 30, 0.25, (n) => editSel<InkObj>((r) => (r.lineWidth = n)))),
      );
    } else {
      bar.append(el("span", {}, "Immagine: trascina per spostare, usa il quadratino per ridimensionare."));
    }
    bar.append(el("span", { class: "hint" }, "Canc per eliminare"));
    return;
  }
  const setOpt = (k: string, v: unknown) => ((opts as any)[k] = v);
  switch (tool) {
    case "select":
      bar.append(el("span", { class: "hint" }, "Seleziona il testo del PDF per evidenziarlo o copiarlo, compila i moduli, clicca un oggetto per modificarlo."));
      break;
    case "text":
    case "date":
      bar.append(
        ...textControls(
          () => ({ font: opts.font, size: opts.size, bold: opts.bold, italic: opts.italic, color: opts.textColor }),
          (k, v) => setOpt(k === "color" ? "textColor" : k, v),
        ),
        el("span", { class: "hint" }, tool === "text" ? "Fai clic sulla pagina per scrivere" : "Fai clic per inserire la data di oggi"),
      );
      break;
    case "edittext":
      bar.append(
        lbl("Colore testo", colorInput(opts.textColor, (c) => (opts.textColor = c))),
        el("span", { class: "hint" }, "Clic su un testo: viene coperto e riscritto con il nuovo contenuto."),
      );
      break;
    case "highlight":
      bar.append(lbl("Colore", colorInput(opts.highlightColor, (c) => (opts.highlightColor = c))), el("span", { class: "hint" }, "Trascina per evidenziare un'area"));
      break;
    case "ink":
      bar.append(
        lbl("Colore", colorInput(opts.inkColor, (c) => (opts.inkColor = c))),
        lbl("Spessore", numInput(opts.inkWidth, 0.25, 30, 0.25, (n) => (opts.inkWidth = n))),
        el("span", { class: "hint" }, "Disegna a mano libera"),
      );
      break;
    case "rect":
      bar.append(
        lbl("Colore", colorInput(opts.rectColor, (c) => (opts.rectColor = c))),
        lbl("Spessore", numInput(opts.rectWidth, 0.25, 20, 0.25, (n) => (opts.rectWidth = n))),
        el("span", { class: "hint" }, "Trascina per disegnare un rettangolo"),
      );
      break;
    case "whiteout":
      bar.append(el("span", { class: "hint" }, "Trascina per coprire con il bianco una parte della pagina"));
      break;
    case "check":
    case "cross":
      bar.append(
        lbl("Colore", colorInput(opts.markColor, (c) => (opts.markColor = c))),
        lbl("Dimensione", numInput(opts.markSize, 4, 72, 1, (n) => (opts.markSize = n))),
        el("span", { class: "hint" }, "Fai clic dove inserire il segno (es. caselle dei moduli)"),
      );
      break;
    case "place":
      bar.append(el("span", { class: "hint" }, "Fai clic sulla pagina per posizionare. Esc per annullare."));
      break;
  }
}

export function pageSizeOf(page: number): { w: number; h: number } {
  const vp = viewports[page];
  return vp ? { w: vp.width, h: vp.height } : { w: 595, h: 842 };
}
