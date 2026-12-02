import { AppState, Platform } from "react-native";

type Dom = any;
const web = globalThis as Dom;
const EVERY_MS = 60_000;

// Reports "phone" (iOS/Android app) or "desktop" (Mac app) whenever Paseo comes to the front,
// and every minute while it stays there. Only these two signals: no content, no location.
export function reportPresence(send: (client: "phone" | "desktop") => void): () => void {
  const client = Platform.OS === "ios" || Platform.OS === "android" ? "phone" : "desktop";
  const inFront = () =>
    Platform.OS === "web" ? web.document?.visibilityState === "visible" && web.document?.hasFocus?.() !== false : AppState.currentState === "active";
  const ping = () => {
    if (inFront()) send(client);
  };

  ping();
  const timer = setInterval(ping, EVERY_MS);
  const sub = AppState.addEventListener("change", (state) => {
    if (state === "active") send(client);
  });
  let removeFocus = () => {};
  if (Platform.OS === "web" && web.addEventListener) {
    const onFocus = () => send(client);
    web.addEventListener("focus", onFocus);
    removeFocus = () => web.removeEventListener("focus", onFocus);
  }
  return () => {
    clearInterval(timer);
    sub.remove();
    removeFocus();
  };
}
