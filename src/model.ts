// Document state: base PDF bytes plus the overlay objects the user adds.
// Object coordinates are PDF points in the page's *displayed* frame
// (top-left origin, page /Rotate applied, i.e. pdf.js viewport at scale 1).

export type FontName = "Helvetica" | "Times" | "Courier";

interface Base {
  id: string;
  page: number; // zero-based
}
export interface TextObj extends Base {
  type: "text";
  x: number;
  y: number;
  text: string;
  size: number;
  font: FontName;
  bold: boolean;
  italic: boolean;
  color: string;
}
export interface RectObj extends Base {
  type: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string | null;
  stroke: string | null;
  lineWidth: number;
  opacity: number;
  multiply?: boolean;
}
export interface InkObj extends Base {
  type: "ink";
  x: number; // bounding box (stroke points are relative to x/y)
  y: number;
  w: number;
  h: number;
  strokes: [number, number][][];
  color: string;
  lineWidth: number;
  opacity: number;
}
export interface ImageObj extends Base {
  type: "image";
  x: number;
  y: number;
  w: number;
  h: number;
  asset: string;
}
export type Obj = TextObj | RectObj | InkObj | ImageObj;

export interface Asset {
  bytes: Uint8Array;
  mime: "image/png" | "image/jpeg";
  url: string;
  w: number;
  h: number;
}

export const state = {
  path: null as string | null,
  bytes: null as Uint8Array | null,
  objs: [] as Obj[],
  encrypted: false,
  dirty: false,
};

export const assets = new Map<string, Asset>();

let idSeq = 0;
export const newId = () => `o${Date.now().toString(36)}${(idSeq++).toString(36)}`;

// ---------- history (undo / redo) ----------
interface Snap {
  bytes: Uint8Array | null;
  objs: string;
}
const undoStack: Snap[] = [];
const redoStack: Snap[] = [];
const LIMIT = 60;

const snap = (): Snap => ({ bytes: state.bytes, objs: JSON.stringify(state.objs) });

/** Call before every change. */
export function checkpoint(): void {
  undoStack.push(snap());
  if (undoStack.length > LIMIT) undoStack.shift();
  redoStack.length = 0;
  state.dirty = true;
}

/** Drops the last checkpoint (the change turned out to be a no-op). */
export function dropCheckpoint(): void {
  undoStack.pop();
}

export function resetHistory(): void {
  undoStack.length = 0;
  redoStack.length = 0;
}

/** Returns true if the base bytes changed (the viewer must reload). */
export function undo(): boolean | null {
  const s = undoStack.pop();
  if (!s) return null;
  redoStack.push(snap());
  return restore(s);
}

export function redo(): boolean | null {
  const s = redoStack.pop();
  if (!s) return null;
  undoStack.push(snap());
  return restore(s);
}

function restore(s: Snap): boolean {
  const changed = s.bytes !== state.bytes;
  state.bytes = s.bytes;
  state.objs = JSON.parse(s.objs);
  state.dirty = true;
  return changed;
}

export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

// ---------- fonts ----------
export const CSS_FONT: Record<FontName, string> = {
  Helvetica: "Helvetica, Arial, sans-serif",
  Times: '"Times New Roman", Times, serif',
  Courier: '"Courier New", Courier, monospace',
};
/** Distance from the top of a 1.2 line box to the first baseline, in em,
 *  for the CSS fonts above (Arial / Times New Roman / Courier New metrics). */
export const BASELINE: Record<FontName, number> = { Helvetica: 0.9465, Times: 0.9375, Courier: 0.866 };
export const LINE_HEIGHT = 1.2;
