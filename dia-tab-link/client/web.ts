import { Platform } from "react-native";

// Paseo opens only http(s) links. On web and desktop, a capture listener catches clicks on Dia tab
// links before Paseo does and hands them to the daemon, so no browser tab opens at all.
type Dom = any;
const web = globalThis as Dom;
const FLAG = "__diaTabLinkListener";

// diatab://focus?url=<enc> and the dia-tab-server fallback http://127.0.0.1:19990/focus?url=<enc>
export function targetOf(href: string): string | null {
  if (href.startsWith("diatab:")) return href;
  const match = /^http:\/\/(?:127\.0\.0\.1|localhost):19990\/focus\?/.exec(href);
  if (!match) return null;
  const encoded = /[?&]url=([^&#]*)/.exec(href)?.[1];
  const url = encoded ? decodeURIComponent(encoded) : null;
  return url ? `diatab://focus?url=${encodeURIComponent(url)}` : null;
}

export function listenForDiaLinks(focus: (url: string) => void): () => void {
  if (Platform.OS !== "web" || !web.document || web[FLAG]) return () => {};
  const onClick = (event: Dom) => {
    const anchor = event.target?.closest?.("a[href]");
    const target = anchor ? targetOf(anchor.getAttribute("href") ?? "") : null;
    if (!target) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    focus(target);
  };
  web.document.addEventListener("click", onClick, true);
  web[FLAG] = true;
  return () => {
    web.document.removeEventListener("click", onClick, true);
    web[FLAG] = false;
  };
}
