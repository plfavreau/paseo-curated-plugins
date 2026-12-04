import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { hostsRpc } from "../shared/contracts";
import { MENTION, mentionToken } from "../shared/token";
import { installComposerOverlay } from "./composer-overlay";

// Paseo has no plugin API for sidebar clicks or inline chat decorations, so this works on the app's
// own markup. Every selector it relies on is here. Checked against Paseo 0.19.
// The plugin typechecks without the DOM library; the web code works on loosely typed nodes.
type Dom = any;
const web = globalThis as Dom;

const ROW = '[data-testid^="sidebar-workspace-row-"]';
const COMPOSER = "textarea[data-composer-input]";
const MESSAGES = '[data-testid="user-message"], [data-testid="assistant-message"]';
const CHIP = "data-workspace-mention";
const ICON =
  '<svg width="11" height="11" style="opacity:0.7" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
const CHIP_STYLE = [
  "display:inline-flex", "align-items:center", "gap:3px", "padding:0 5px", "border-radius:5px",
  "background:rgba(99,102,241,0.09)", "color:rgb(99,102,241)", "font-weight:500", "cursor:pointer",
  "white-space:nowrap", "vertical-align:baseline", "line-height:1.4", "transition:background 120ms",
].join(";");
const HOST_STYLE = "opacity:0.55;font-weight:400;margin-left:1px";

function rowOf(workspaceId: string, serverId: string | null): Dom {
  const end = serverId ? `${serverId}:${workspaceId}` : `:${workspaceId}`;
  return web.document.querySelector(`[data-testid^="sidebar-workspace-row-"][data-testid$="${end}"]`);
}

/** The row key, `<serverId>:<workspaceId>`. */
function rowKeyOf(target: Dom): string | null {
  return target?.closest?.(ROW)?.getAttribute("data-testid")?.slice("sidebar-workspace-row-".length) ?? null;
}

const visible = (el: Dom) => !!el && el.isConnected && el.getClientRects().length > 0;

function insertInto(field: Dom, text: string): void {
  field.focus({ preventScroll: true });
  const before = field.value.slice(0, field.selectionStart ?? field.value.length);
  const spaced = (before && !/\s$/.test(before) ? " " : "") + text + " ";
  if (!web.document.execCommand?.("insertText", false, spaced)) {
    const start = field.selectionStart ?? field.value.length;
    field.setRangeText(spaced, start, field.selectionEnd ?? start, "end");
    field.dispatchEvent(new web.Event("input", { bubbles: true }));
  }
}

function chip(title: string, workspaceId: string, serverId: string | null): Dom {
  const span = web.document.createElement("span");
  span.setAttribute(CHIP, workspaceId);
  if (serverId) span.setAttribute("data-workspace-host", serverId);
  span.setAttribute("style", CHIP_STYLE);
  span.setAttribute("title", `${title} · ${workspaceId}${serverId ? ` on ${serverId}` : ""} · click to open`);
  span.innerHTML = ICON;
  const [name, host] = title.split(" · ");
  span.appendChild(web.document.createTextNode(name));
  if (host) {
    const tag = web.document.createElement("span");
    tag.setAttribute("style", HOST_STYLE);
    tag.textContent = `· ${host}`;
    span.appendChild(tag);
  }
  return span;
}

const LINKED = /(wks_[A-Za-z0-9]+)(?:@(srv_[A-Za-z0-9_-]+))?/;

/** A Markdown renderer turns the mention into "@" + a link; put a chip in place of both. */
function decorateLinks(message: Dom): void {
  for (const link of message.querySelectorAll("a")) {
    if (link.closest(`[${CHIP}]`)) continue;
    const m = LINKED.exec(`${link.getAttribute("href") ?? ""} ${link.textContent ?? ""}`);
    if (!m) continue;
    const title = (link.textContent ?? "").trim();
    const before = link.previousSibling;
    if (before?.nodeType === 3 && before.nodeValue.endsWith("@")) before.nodeValue = before.nodeValue.slice(0, -1);
    link.replaceWith(chip(title && !LINKED.test(title) ? title : m[1], m[1], m[2] ?? null));
  }
}

/** Turns `@[title](wks_…)` in rendered messages into chips; React never re-renders a sent message's text. */
function decorate(root: Dom): void {
  for (const message of root.querySelectorAll(MESSAGES)) {
    decorateLinks(message);
    const walker = web.document.createTreeWalker(message, 4);
    const hits: Dom[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (MENTION.test(node.nodeValue ?? "") && !node.parentElement?.closest(`[${CHIP}], code, pre, textarea`)) hits.push(node);
      MENTION.lastIndex = 0;
    }
    for (const node of hits) {
      const text: string = node.nodeValue;
      const parts = web.document.createDocumentFragment();
      let last = 0;
      for (const m of text.matchAll(MENTION)) {
        parts.appendChild(web.document.createTextNode(text.slice(last, m.index)));
        parts.appendChild(chip(m[1], m[2], m[3] ?? null));
        last = (m.index ?? 0) + m[0].length;
      }
      parts.appendChild(web.document.createTextNode(text.slice(last)));
      node.replaceWith(parts);
    }
  }
}

/** Cmd+click (Ctrl+click elsewhere) on a sidebar workspace writes a mention where you type, instead of opening it. */
export function installWeb(client: PluginClientContext): () => void {
  if (Platform.OS !== "web" || !web.document) return () => {};
  let field: Dom = null;
  const isMention = (event: Dom) => (event.metaKey || event.ctrlKey) && event.button === 0 && rowKeyOf(event.target);
  const swallow = (event: Dom) => {
    if (!isMention(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onDown = (event: Dom) => {
    if (!isMention(event)) return;
    const active = web.document.activeElement;
    field = active?.matches?.("textarea, input:not([type])") ? active : null;
    swallow(event);
  };
  const onClick = (event: Dom) => {
    const openChip = event.target?.closest?.(`[${CHIP}]`);
    if (openChip && !event.metaKey && !event.ctrlKey) {
      rowOf(openChip.getAttribute(CHIP), openChip.getAttribute("data-workspace-host"))?.click();
      return;
    }
    const key = isMention(event);
    if (!key) return;
    swallow(event);
    const serverId = key.slice(0, key.indexOf(":"));
    const workspaceId = key.slice(key.indexOf(":") + 1);
    const title = (web.document.querySelector(`[data-testid="sidebar-workspace-title-${key}"]`)?.textContent ?? workspaceId).trim();
    const into = visible(field) ? field : [...web.document.querySelectorAll(COMPOSER)].find(visible);
    if (!into) return console.warn("[workspace-mention] no text field to write the mention in");
    void client
      .rpc(hostsRpc, {})
      .then(({ self, labels }) => {
        const remote = serverId && serverId !== self;
        const label = remote ? `${title} · ${labels[serverId] ?? serverId}` : title;
        insertInto(into, mentionToken(label, workspaceId, remote ? serverId : null));
      })
      .catch((error: unknown) => console.error("[workspace-mention]", error));
  };
  const events: [string, (e: Dom) => void][] = [
    ["pointerdown", onDown],
    ["mousedown", swallow],
    ["pointerup", swallow],
    ["mouseup", swallow],
    ["click", onClick],
  ];
  for (const [name, fn] of events) web.addEventListener(name, fn, true);

  let queued = false;
  const observer = new web.MutationObserver(() => {
    if (queued) return;
    queued = true;
    web.requestAnimationFrame(() => {
      queued = false;
      decorate(web.document);
    });
  });
  observer.observe(web.document.body, { childList: true, subtree: true, characterData: true });
  decorate(web.document);

  const removeOverlay = installComposerOverlay();
  return () => {
    removeOverlay();
    observer.disconnect();
    for (const [name, fn] of events) web.removeEventListener(name, fn, true);
  };
}
