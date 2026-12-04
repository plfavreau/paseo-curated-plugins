import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listWorkspaces, matches, mentionOf } from "./server/workspaces";
import { hosts } from "./server/hosts";
import { getRpc, hostsRpc, searchRpc } from "./shared/contracts";

export default function contribute(server: PluginServerContext) {
  server.handle(searchRpc, async ({ query }, { paseo }) => {
    const all = await listWorkspaces(paseo);
    return { items: all.filter((w) => !w.internal && matches(w, query)).slice(0, 30).map(mentionOf) };
  });
  server.handle(getRpc, async ({ workspaceId }, { paseo }) => {
    const found = (await listWorkspaces(paseo)).find((w) => w.id === workspaceId);
    return { item: found ? mentionOf(found) : null };
  });
  server.handle(hostsRpc, hosts);
  server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    appendSystemPrompt: [
      ...(request.appendSystemPrompt ?? []),
      "In the user's messages, `@[name](wks_…)` mentions the Paseo workspace with that id on this host, and `@[name · host](wks_…@srv_…)` one on the Paseo host srv_… (pass it as serverId / --host). Paseo's tools give its directory and agents.",
    ],
  }));
  return () => {};
}
