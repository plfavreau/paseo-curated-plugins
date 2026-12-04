import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { WorkspaceListeners } from "./client/listeners";
import { listRpc } from "./shared/contracts";

const POLL_MS = 20_000;

/** A header button on every workspace something listens for, labelled with how many. */
function workspaceButtons(client: PluginClientContext) {
  const buttons = new Map<string, PluginButtonRegistration>();
  let stopped = false;

  const refresh = async () => {
    const { listeners } = await client.rpc(listRpc, {});
    if (stopped) return;
    const counts = new Map<string, number>();
    for (const l of listeners) if (l.workspaceId && !l.paused) counts.set(l.workspaceId, (counts.get(l.workspaceId) ?? 0) + 1);
    for (const [id, button] of buttons) {
      if (!counts.has(id)) {
        button.remove();
        buttons.delete(id);
      }
    }
    for (const [workspaceId, count] of counts) {
      const label = String(count);
      const existing = buttons.get(workspaceId);
      if (existing) existing.update({ label });
      else
        buttons.set(
          workspaceId,
          client.addHeaderButton({
            id: "listeners",
            workspaceId,
            button: { title: "Listeners", icon: "Radio", label, behavior: { kind: "popover", Content: WorkspaceListeners } },
          }),
        );
    }
  };

  const tick = () => refresh().catch((error: unknown) => console.error("[listeners] refresh failed:", error));
  tick();
  const timer = setInterval(tick, POLL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
    for (const button of buttons.values()) button.remove();
  };
}

export default function contribute(client: PluginClientContext) {
  return workspaceButtons(client);
}
