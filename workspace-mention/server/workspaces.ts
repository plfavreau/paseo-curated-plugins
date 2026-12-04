import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Mention } from "../shared/contracts";

type Paseo = PluginHandlerContext["paseo"];
type Entry = Awaited<ReturnType<Paseo["workspaces"]["list"]>>["entries"][number];

export async function listWorkspaces(paseo: Paseo): Promise<Entry[]> {
  const out: Entry[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    out.push(...page.entries);
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return out;
}

export function mentionOf(w: Entry): Mention {
  const title = w.title || w.name;
  const project = w.projectDisplayName ?? null;
  const facts = [
    `id ${w.id}`,
    project && `project ${project}`,
    w.name && w.name !== title && `branch ${w.name}`,
    w.workspaceDirectory && `directory ${w.workspaceDirectory}`,
  ].filter(Boolean);
  return {
    id: w.id,
    identifier: project ?? "workspace",
    title,
    subtitle: project ?? undefined,
    url: `paseo://workspace/${w.id}`,
    resourceType: "paseo-workspace",
    text: `The user mentions the Paseo workspace "${title}" (${facts.join(", ")}).`,
  };
}

export function matches(w: Entry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [w.title, w.name, w.projectDisplayName, w.id].some((v) => typeof v === "string" && v.toLowerCase().includes(q));
}
