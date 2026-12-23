import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { groupProcesses, type WorkspaceDir } from "./server/attribute.ts";
import { createDiskScanner } from "./server/disk.ts";
import { processesByCpu, processesByMemory } from "./server/processes.ts";
import { readMetric, readStats } from "./server/stats";
import { breakdownRpc, cleanRpc, DEFAULT_PROMPT, metricRpc, preferences, sessionsRpc, statsRpc, type Session } from "./shared/contracts";

type PaseoApi = PluginHandlerContext["paseo"];

type Group = Session["group"];
const GROUP_ORDER: Group[] = ["Pinned", "Working", "Needs input", "Failed", "Done"];

function groupFor(status: string, pinnedAt: string | null | undefined): Group {
  if (pinnedAt) return "Pinned";
  if (status === "running") return "Working";
  if (status === "needs_input" || status === "attention") return "Needs input";
  if (status === "failed") return "Failed";
  return "Done";
}

async function listWorkspaces(paseo: PaseoApi) {
  const entries = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    entries.push(...result.entries);
    if (!result.pageInfo.hasMore || !result.pageInfo.nextCursor) break;
    cursor = result.pageInfo.nextCursor;
  }
  return entries;
}

/** Workspaces as the sidebar lists them: pinned first, then by status, newest status change first. */
async function listSessions(paseo: PaseoApi): Promise<Session[]> {
  const rows = (await listWorkspaces(paseo))
    .filter((w) => !w.background && !w.internal && !w.archivingAt)
    .map((w) => ({
      id: w.id,
      title: w.title || w.name,
      group: groupFor(w.status, w.pinnedAt),
      sortKey: w.pinnedAt ? w.pinnedAt : (w.statusEnteredAt ?? w.activityAt ?? ""),
    }));
  rows.sort((a, b) => {
    const g = GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group);
    if (g !== 0) return g;
    // Pinned keep pin order; other groups show the most recent first.
    return a.group === "Pinned" ? a.sortKey.localeCompare(b.sortKey) : b.sortKey.localeCompare(a.sortKey);
  });
  return rows.map(({ id, title, group }) => ({ id, title, group }));
}

type AgentRow = { id: string; workspaceId?: string | null; updatedAt?: string; archivedAt?: string | null; status?: string };

/**
 * The agent of a workspace that a message should go to: its most recently active one.
 * `agents.list` returns one page, so walk the pages (most recent first) until the workspace shows up.
 */
async function latestAgent(paseo: PaseoApi, workspaceId: string): Promise<string> {
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await paseo.agents.list({
      sort: [{ key: "updated_at", direction: "desc" }],
      page: { limit: 100, ...(cursor ? { cursor } : {}) },
    });
    // A closed agent is only unloaded, not gone: it is what the sidebar opens and it resumes on send.
    // Prefer one that is loaded, else take the most recent closed one.
    const inWorkspace = result.entries
      .map(({ agent }) => agent as AgentRow)
      .filter((a) => a.workspaceId === workspaceId && !a.archivedAt);
    const match = inWorkspace.find((a) => a.status !== "closed") ?? inWorkspace[0];
    if (match) return match.id;
    if (!result.pageInfo.hasMore || !result.pageInfo.nextCursor) break;
    cursor = result.pageInfo.nextCursor;
  }
  throw new Error("That session has no agent anymore (all archived). Pick another one.");
}

async function workspaceDirs(paseo: PaseoApi): Promise<WorkspaceDir[]> {
  return (await listWorkspaces(paseo)).map((w) => ({ id: w.id, title: w.title || w.name, dir: w.workspaceDirectory }));
}

async function workspacesOfAgents(paseo: PaseoApi, agentIds: Set<string>): Promise<Map<string, string>> {
  const found = await Promise.all([...agentIds].map(async (id) => {
    const result = await paseo.agents.ref(id).refresh().catch(() => null);
    return result?.agent.workspaceId ? [[id, result.agent.workspaceId] as const] : [];
  }));
  return new Map(found.flat());
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);

  server.handle(statsRpc, () => readStats());

  server.handle(metricRpc, ({ metric }) => readMetric(metric));

  const disk = createDiskScanner();

  server.handle(breakdownRpc, async ({ metric, refresh }, { paseo }) => {
    const workspaces = await workspaceDirs(paseo);
    if (metric === "disk") {
      const { groups, scanning, done, total } = disk.read(workspaces, refresh);
      return { groups, scanning, done, total };
    }
    const procs = await (metric === "cpu" ? processesByCpu() : processesByMemory());
    const unknownAgents = new Set(procs.flatMap((p) => (p.agentId && !p.workspaceId ? [p.agentId] : [])));
    const groups = groupProcesses(procs, {
      workspaces,
      agentWorkspaces: await workspacesOfAgents(paseo, unknownAgents),
      daemonPid: process.ppid,
      home: homedir(),
    });
    return { groups, scanning: false, done: 0, total: 0 };
  });

  server.handle(sessionsRpc, async (_input, { paseo }) => ({ sessions: await listSessions(paseo) }));

  server.handle(cleanRpc, async ({ stats }, { paseo }) => {
    const current = await settings.read();
    if (current.status !== "ready" || !current.values.targetWorkspaceId) {
      throw new Error("Pick a session to send the cleanup to first.");
    }
    const agentId = await latestAgent(paseo, current.values.targetWorkspaceId);
    const template = current.values.prompt.trim() || DEFAULT_PROMPT;
    const text = template.includes("{stats}") ? template.replaceAll("{stats}", stats) : `${template}\n\nCurrent state: ${stats}`;
    await paseo.agents.ref(agentId).send(text);
    return { agentId };
  });

  return () => disk.stop();
}
