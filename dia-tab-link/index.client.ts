import type { PluginClientContext } from "@getpaseo/plugin/client";
import { reportPresence } from "./client/presence";
import { listenForDiaLinks } from "./client/web";
import { focusTabRpc } from "./shared/focus";
import { presenceRpc } from "./shared/presence";

export default function contribute(client: PluginClientContext) {
  const stopLinks = listenForDiaLinks((url) => {
    client.rpc(focusTabRpc, { url }).catch((error: unknown) => console.error("[dia-tab-link]", error));
  });
  const stopPresence = reportPresence((who) => {
    client.rpc(presenceRpc, { client: who }).catch(() => {});
  });
  return () => {
    stopLinks();
    stopPresence();
  };
}
