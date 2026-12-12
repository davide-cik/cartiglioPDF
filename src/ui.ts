let toastTimer: number | undefined;

export function toast(msg: string, error = false, ms = 3500): void {
  const el = document.getElementById("toast")!;
  el.textContent = msg;
  el.classList.toggle("error", error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), error ? Math.max(ms, 6000) : ms);
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = String(v);
    else if (k === "style") e.setAttribute("style", String(v));
    else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v as EventListener);
    else if (v !== undefined && v !== null && v !== false) (e as any)[k] = v;
  }
  for (const c of children) e.append(c);
  return e;
}

export interface ModalHandle {
  root: HTMLDivElement;
  box: HTMLDivElement;
  close: () => void;
}

/** Opens a modal dialog; Escape or clicking outside calls onCancel. */
export function openModal(title: string, onCancel: () => void): ModalHandle {
  const box = el("div", { class: "modal" }, el("h2", {}, title));
  const root = el("div", { class: "modal-back" }, box);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      cancel();
    }
  };
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    root.remove();
  };
  const cancel = () => {
    close();
    onCancel();
  };
  root.addEventListener("mousedown", (e) => {
    if (e.target === root) cancel();
  });
  document.addEventListener("keydown", onKey, true);
  document.getElementById("modalRoot")!.append(root);
  return { root, box, close };
}

/** Simple text prompt. Resolves to null when cancelled. */
export function promptText(
  title: string,
  label: string,
  opts: { value?: string; password?: boolean; hint?: string; ok?: string } = {},
): Promise<string | null> {
  return new Promise((resolve) => {
    const m = openModal(title, () => resolve(null));
    const input = el("input", { type: opts.password ? "password" : "text", value: opts.value ?? "" });
    const ok = () => {
      m.close();
      resolve(input.value);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") ok();
    });
    m.box.append(
      el("div", { class: "muted" }, label),
      el("div", { class: "row" }, input),
      opts.hint ? el("div", { class: "muted" }, opts.hint) : "",
      el(
        "div",
        { class: "buttons" },
        el("button", { class: "secondary", onclick: () => { m.close(); resolve(null); } }, "Annulla"),
        el("button", { class: "primary", onclick: ok }, opts.ok ?? "OK"),
      ),
    );
    setTimeout(() => {
      input.focus();
      input.select();
    });
  });
}

/** Parses "1-3, 5, 8-" into zero-based page indices (sorted, unique). */
export function parseRange(spec: string, count: number): number[] | null {
  const out = new Set<number>();
  for (const part of spec.split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d*)\s*-\s*(\d*)$/.exec(part);
    let a: number, b: number;
    if (m) {
      a = m[1] ? +m[1] : 1;
      b = m[2] ? +m[2] : count;
    } else if (/^\d+$/.test(part)) {
      a = b = +part;
    } else return null;
    if (a < 1 || b > count || a > b) return null;
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  return out.size ? [...out].sort((x, y) => x - y) : null;
}
