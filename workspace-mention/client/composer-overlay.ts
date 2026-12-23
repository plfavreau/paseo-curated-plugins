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
// The Minitap theme lays its own mirror here to draw a pasted [Image #N] as a thumbnail. With a
// mention in the same message both mirrors are up: ours draws the text, the theme's only its thumbnails.
const IMAGE_MIRROR = "[data-mt-mirror]";
const IMAGE = /\[Image #(\d+)\]/g;
// Only the fill goes transparent: `color` keeps the real colour, for the caret and for the other mirror.
const PAGE_STYLE = `
textarea[${FLAG}] { -webkit-text-fill-color: transparent !important; }
div:has(textarea[${FLAG}]) > ${IMAGE_MIRROR} { color: transparent !important; }
textarea[${FLAG}]::selection { color: transparent; }
.wm-mirror { position: absolute; pointer-events: none; overflow: hidden; white-space: pre-wrap; overflow-wrap: break-word; border-style: solid; border-color: transparent; margin: 0; z-index: 1; }
.wm-pill { border-radius: 4px; background: rgba(99,102,241,0.08); }
.wm-name { color: rgb(99,102,241); }
.wm-dim { color: rgb(99,102,241); opacity: 0.22; }
.wm-image { visibility: hidden; }
`;

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Text outside the mentions, minus the image tokens a thumbnail already covers.
const plain = (text: string, thumbnails: Set<string>) =>
  escape(text).replace(IMAGE, (token, n) => (thumbnails.has(n) ? `<span class="wm-image">${token}</span>` : token));

function render(value: string, thumbnails: Set<string>): string {
  let html = "";
  let last = 0;
  for (const m of value.matchAll(MENTION)) {
    const at = m.index ?? 0;
    const [name, host] = m[1].split(" · ");
    html += plain(value.slice(last, at), thumbnails);
    html +=
      `<span class="wm-pill"><span class="wm-dim">@[</span><span class="wm-name">${escape(name)}</span>` +
      (host !== undefined ? `<span class="wm-dim"> · ${escape(host)}</span>` : "") +
      `<span class="wm-dim">](${escape(m[0].slice(m[0].indexOf("](") + 2))}</span></span>`;
    last = at + m[0].length;
  }
  // A trailing newline needs a character after it to take up a line in the mirror.
  return html + plain(value.slice(last), thumbnails) + "\u200b";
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

// The theme's mirror turns the field's own colour transparent and leaves the real one in --mt-caret.
function textColor(field: Dom): string {
  const themed = field.hasAttribute("data-mt-inline") ? field.style.getPropertyValue("--mt-caret") : "";
  return themed || web.getComputedStyle(field).color;
}

class Overlay {
  private mirror: Dom = null;
  private drawn = "";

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
      field.setAttribute(FLAG, "");
    }
    const parent = field.offsetParent;
    if (!parent) return this.clear();
    if (this.mirror.parentNode !== parent) parent.appendChild(this.mirror);
    const style = web.getComputedStyle(field);
    const s = this.mirror.style;
    for (const name of COPIED) s.setProperty(name, style.getPropertyValue(name));
    const color = textColor(field);
    s.color = color;
    setCaret(color);
    s.top = `${field.offsetTop}px`;
    s.left = `${field.offsetLeft}px`;
    s.width = `${field.offsetWidth}px`;
    s.height = `${field.offsetHeight}px`;
    const thumbnails = new Set<string>();
    for (const chip of parent.querySelectorAll(`:scope > ${IMAGE_MIRROR} .mt-chip`)) thumbnails.add(chip.dataset.n);
    const drawn = `${[...thumbnails]}|${value}`;
    if (drawn !== this.drawn) {
      this.mirror.innerHTML = render(value, thumbnails);
      this.drawn = drawn;
    }
    this.mirror.scrollTop = field.scrollTop;
    this.mirror.scrollLeft = field.scrollLeft;
  }

  clear(): void {
    this.field.removeAttribute?.(FLAG);
    this.mirror?.remove();
    this.mirror = null;
    this.drawn = "";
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
