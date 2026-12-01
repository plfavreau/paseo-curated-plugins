import type { PluginServerContext } from "@getpaseo/plugin/server";
import { focusTab } from "./server/focus";
import { focusTabRpc } from "./shared/focus";

export default function contribute(server: PluginServerContext) {
  server.handle(focusTabRpc, async (input) => {
    const result = await focusTab(input);
    if (!result.ok) console.error(`[dia-tab-link] ${input.url}: ${result.error}`);
    return result;
  });
  return () => {};
}
