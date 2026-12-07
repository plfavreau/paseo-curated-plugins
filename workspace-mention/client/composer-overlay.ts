import { MENTION } from "../shared/token";

// A textarea shows plain text only. While the composer holds a mention, its own text turns
// transparent and a mirror laid exactly over it draws the same characters, with each mention as a
// pill. The mirror keeps every character and the same font, so lines and the caret never move.
type Dom = any;
const web = globalThis as Dom;

const COMPOSER = "textarea[data-composer-input]";
const FLAG = "data-workspace-mention-overlay";
const COPIED = [
  "font-family", "font-size", "font-weight", "font-style", "letter-spacing", "line-height", "text-transform",
  "word-spacing", "text-indent", "tab-size", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width", "box-sizing", "text-align",
];
const PAGE_STYLE = `
textarea[${FLAG}] { color: transparent !important; -webkit-text-fill-color: transparent !important; }
textarea[${FLAG}]::selection { color: transparent; }
.wm-mirror { position: absolute; pointer-events: none; overflow: hidden; white-space: pre-wrap; overflow-wrap: break-word; border-style: solid; border-color: transparent; margin: 0; z-index: 1; }
.wm-pill { border-radius: 4px; background: rgba(99,102,241,0.08); }
.wm-name { color: rgb(99,102,241); }
.wm-dim { color: rgb(99,102,241); opacity: 0.22; }
`;

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function render(value: string): string {
  let html = "";
  let last = 0;
  for (const m of value.matchAll(MENTION)) {
    const at = m.index ?? 0;
    const [name, host] = m[1].split(" · ");
    html += escape(value.slice(last, at));
    html +=
      `<span class="wm-pill"><span class="wm-dim">@[</span><span class="wm-name">${escape(name)}</span>` +
      (host !== undefined ? `<span class="wm-dim"> · ${escape(host)}</span>` : "") +
      `<span class="wm-dim">](${escape(m[0].slice(m[0].indexOf("](") + 2))}</span></span>`;
    last = at + m[0].length;
  }
  // A trailing newline needs a character after it to take up a line in the mirror.
  return html + escape(value.slice(last)) + "\u200b";
}

// Paseo's own styles win over an inline caret colour, so the caret rule lives in a stylesheet.
let caretSheet: Dom = null;
function setCaret(color: string): void {
  if (!caretSheet) {
    caretSheet = web.document.createElement("style");
    web.document.head.appendChild(caretSheet);
  }
  const rule = `textarea[${FLAG}], textarea[${FLAG}]:focus { caret-color: ${color} !important; }`;
  if (caretSheet.textContent !== rule) caretSheet.textContent = rule;
}

// Read with the flag off: a flagged field's own colour is transparent, and a caret of that colour is invisible.
function textColor(field: Dom): string {
  const flagged = field.hasAttribute(FLAG);
  if (flagged) field.removeAttribute(FLAG);
  const color = web.getComputedStyle(field).color;
  if (flagged) field.setAttribute(FLAG, "");
  return color;
}

class Overlay {
  private mirror: Dom = null;
  private lastValue = "";
  private color = "";

  constructor(private readonly field: Dom) {}

  sync(): void {
    const { field } = this;
    const value: string = field.value ?? "";
    MENTION.lastIndex = 0;
    const active = field.isConnected && MENTION.test(value);
    MENTION.lastIndex = 0;
    if (!active) return this.clear();
    if (!this.mirror) {
      this.mirror = web.document.createElement("div");
      this.mirror.className = "wm-mirror";
      this.color = textColor(field);
      setCaret(this.color);
      field.setAttribute(FLAG, "");
    }
    const parent = field.offsetParent;
    if (!parent) return this.clear();
    if (this.mirror.parentNode !== parent) parent.appendChild(this.mirror);
    const style = web.getComputedStyle(field);
    const s = this.mirror.style;
    for (const name of COPIED) s.setProperty(name, style.getPropertyValue(name));
    s.color = this.color;
    s.top = `${field.offsetTop}px`;
    s.left = `${field.offsetLeft}px`;
    s.width = `${field.offsetWidth}px`;
    s.height = `${field.offsetHeight}px`;
    if (value !== this.lastValue || !this.mirror.innerHTML) {
      this.mirror.innerHTML = render(value);
      this.lastValue = value;
    }
    this.mirror.scrollTop = field.scrollTop;
    this.mirror.scrollLeft = field.scrollLeft;
  }

  clear(): void {
    this.field.removeAttribute?.(FLAG);
    this.mirror?.remove();
    this.mirror = null;
    this.lastValue = "";
  }
}

// Paseo runs this client once per connected host that has the plugin; only one of them may draw.
const OWNER = "__workspaceMentionOverlayOwner";

export function installComposerOverlay(): () => void {
  const token = {};
  const style = web.document.createElement("style");
  style.textContent = PAGE_STYLE;
  web.document.head.appendChild(style);
  const overlays = new Map<Dom, Overlay>();
  let frame = 0;
  const tick = () => {
    frame = web.requestAnimationFrame(tick);
    if (web[OWNER] && web[OWNER] !== token) return;
    web[OWNER] = token;
    for (const field of web.document.querySelectorAll(COMPOSER)) {
      if (!overlays.has(field)) overlays.set(field, new Overlay(field));
    }
    for (const [field, overlay] of overlays) {
      if (!field.isConnected) {
        overlay.clear();
        overlays.delete(field);
      } else overlay.sync();
    }
  };
  frame = web.requestAnimationFrame(tick);
  return () => {
    web.cancelAnimationFrame(frame);
    if (web[OWNER] === token) delete web[OWNER];
    for (const overlay of overlays.values()) overlay.clear();
    style.remove();
    caretSheet?.remove();
    caretSheet = null;
  };
}
