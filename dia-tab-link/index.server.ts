import type { PluginServerContext } from "@getpaseo/plugin/server";
import { focusTab } from "./server/focus";
import { recordPresence } from "./server/presence";
import { focusTabRpc } from "./shared/focus";
import { presenceRpc } from "./shared/presence";

export default function contribute(server: PluginServerContext) {
  server.handle(focusTabRpc, async (input) => {
    const result = await focusTab(input);
    if (!result.ok) console.error(`[dia-tab-link] ${input.url}: ${result.error}`);
    return result;
  });
  server.handle(presenceRpc, recordPresence);
  return () => {};
}
