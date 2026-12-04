import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { listenMailInstructions, mailTools } from "./server/mail-tools";
import { MailListeners, mailDrafts } from "./server/mail";
import { actOnProvided, cli, type Draft, extendSchedule, provided, registered, schedules, stopRegistered } from "./server/sources";
import { actRpc, type Listener, listRpc } from "./shared/contracts";

const mail = new MailListeners();
const SOURCES = { schedules, mail: () => mailDrafts(mail), providers: provided, registered };

type Paseo = PluginHandlerContext["paseo"];
type Workspace = { id: string; title: string; directory: string | null };

async function workspaces(paseo: Paseo): Promise<Workspace[]> {
  const out: Workspace[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const w of page.entries) out.push({ id: w.id, title: w.title || w.name, directory: w.workspaceDirectory ?? null });
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return out;
}

async function withPlaces(paseo: Paseo, drafts: Draft[]): Promise<Listener[]> {
  const ids = [...new Set(drafts.flatMap((d) => (d.agentId ? [d.agentId] : [])))];
  const [agents, spaces] = await Promise.all([
    Promise.all(ids.map(async (id) => [id, (await paseo.agents.ref(id).refresh().catch(() => null))?.agent ?? null] as const)).then((e) => new Map(e)),
    workspaces(paseo).catch(() => [] as Workspace[]),
  ]);
  const byId = new Map(spaces.map((w) => [w.id, w]));
  return drafts.map((d) => {
    const agent = d.agentId ? agents.get(d.agentId) : null;
    const space = agent?.workspaceId ? byId.get(agent.workspaceId) : d.cwd ? spaces.find((w) => w.directory === d.cwd) : undefined;
    return {
      ...d,
      agentTitle: agent?.title ?? null,
      workspaceId: space?.id ?? agent?.workspaceId ?? null,
      workspaceTitle: space?.title ?? null,
    };
  });
}

export default function contribute(server: PluginServerContext) {
  server.handle(listRpc, async (_input, { paseo }) => {
    const settled = await Promise.all(
      Object.entries(SOURCES).map(([name, read]) =>
        read().then(
          (rows) => ({ rows, error: null }),
          (error: unknown) => ({ rows: [] as Draft[], error: `${name}: ${(error as Error).message}` }),
        ),
      ),
    );
    return {
      listeners: await withPlaces(paseo, settled.flatMap((s) => s.rows)),
      errors: settled.flatMap((s) => (s.error ? [s.error] : [])),
    };
  });

  server.handle(actRpc, async ({ key, action }) => {
    const [source, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    if (source === "schedule" && action === "extend") await extendSchedule(id);
    else if (source === "schedule" && action !== "stop") await cli("paseo", ["schedule", action, id]);
    else if (source === "mail" && action === "stop") await mail.remove(id);
    else if (source === "mail" && action === "extend") await mail.extend(id);
    else if (source === "provider") await actOnProvided(key, action);
    else if (source === "registry" && action === "stop") await stopRegistered(key);
    else throw new Error(`cannot ${action} ${key}`);
    return {};
  });

  mail.start();
  // OpenCode's native Paseo tools leave out plugin tools, so its agents get the same thing as a command.
  server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    tools: [...(request.tools ?? []), ...mailTools(mail)],
    ...(request.provider === "opencode"
      ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), listenMailInstructions()] }
      : {}),
  }));

  return () => mail.stop();
}
