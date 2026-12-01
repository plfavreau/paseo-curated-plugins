import type { PluginClientContext } from "@getpaseo/plugin/client";
import { listenForDiaLinks } from "./client/web";
import { focusTabRpc } from "./shared/focus";

export default function contribute(client: PluginClientContext) {
  return listenForDiaLinks((url) => {
    client.rpc(focusTabRpc, { url }).catch((error: unknown) => console.error("[dia-tab-link]", error));
  });
}
