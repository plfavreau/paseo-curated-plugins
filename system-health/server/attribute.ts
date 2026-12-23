export type Proc = {
  pid: number;
  ppid: number;
  label: string;
  /** Bytes of memory, or percent of the whole machine's CPU. */
  value: number;
  workspaceId?: string;
  agentId?: string;
  cwd?: string;
};

export type WorkspaceDir = { id: string; title: string; dir: string };

export type Item = { label: string; count: number; value: number };
export type GroupKind = "workspace" | "closed" | "paseo" | "outside" | "leftover";
export type Group = {
  id: string;
  kind: GroupKind;
  title: string;
  /** Set when the row can open exactly one workspace. */
  workspaceId?: string;
  value: number;
  note?: string;
  items: Item[];
};

const MAX_ITEMS = 8;

export function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
}

/** The home folder (or a parent of it) holds everything, so being inside it says nothing about a workspace. */
export function isHomeOrAbove(dir: string, home: string): boolean {
  return isInside(home, dir);
}

/** Folders that hold no open workspace. One in the home folder does not claim everything below it. */
export function unusedFolders(folders: string[], workspaces: WorkspaceDir[], home: string): string[] {
  const used = workspaces.map((w) => w.dir).filter((dir) => !isHomeOrAbove(dir, home));
  return folders.filter((folder) => !used.some((dir) => isInside(dir, folder) || isInside(folder, dir)));
}

const INTERPRETERS = /^(node|nodejs|bun|deno|python[\d.]*|ruby|sh|bash|zsh|npm|npx|uv|java)$/i;
const base = (path: string) => path.split("/").pop() || path;

/** A short name that never shows arguments, since those can hold secrets. */
export function processLabel(executable: string, args: string[]): string {
  const app = executable.match(/\/([^/]+)\.app\//);
  if (app) return app[1];
  // Some programs rewrite their name to include their arguments ("/opt/chrome --type=renderer /path").
  const name = base(executable.split(/\s+-/)[0]).split(/\s+[^\w(]/)[0].replace(/^-/, "").slice(0, 40);
  if (!INTERPRETERS.test(name)) return name;
  const module = args[0] === "-m" ? args[1] : undefined;
  const script = module ?? (args[0] && !args[0].startsWith("-") ? base(args[0]) : undefined);
  return script && /^[\w.@-]{1,40}$/.test(script) ? `${name} ${script}` : name;
}

export function mergeItems(items: { label: string; value: number }[]): Item[] {
  const byLabel = new Map<string, Item>();
  for (const { label, value } of items) {
    const item = byLabel.get(label) ?? { label, count: 0, value: 0 };
    item.count += 1;
    item.value += value;
    byLabel.set(label, item);
  }
  return [...byLabel.values()]
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, MAX_ITEMS);
}

type Context = {
  workspaces: WorkspaceDir[];
  /** Workspace of each agent, for daemons that only pass the agent id to processes. */
  agentWorkspaces: Map<string, string>;
  daemonPid: number;
  home: string;
};

/**
 * Workspace id per pid. The id Paseo puts in the environment wins, then the nearest parent's,
 * then the working directory. A process that matches nothing is absent from the map.
 */
export function attribute(procs: Proc[], { workspaces, agentWorkspaces, daemonPid, home }: Context): Map<number, string> {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const daemon = byPid.get(daemonPid);

  const dirOwners = new Map<string, string[]>();
  for (const w of workspaces) {
    if (!isHomeOrAbove(w.dir, home)) dirOwners.set(w.dir, [...(dirOwners.get(w.dir) ?? []), w.id]);
  }
  const dirs = [...dirOwners.keys()].sort((a, b) => b.length - a.length);

  const byId = (p: Proc) => {
    // A daemon started from an agent's shell passes that agent's ids on to everything it spawns.
    if (daemon?.agentId && p.agentId === daemon.agentId && p.workspaceId === daemon.workspaceId) return undefined;
    return p.workspaceId ?? (p.agentId ? agentWorkspaces.get(p.agentId) : undefined);
  };
  const byCwd = (p: Proc) => {
    const dir = p.cwd && dirs.find((d) => isInside(p.cwd!, d));
    const owners = dir ? dirOwners.get(dir)! : [];
    return owners.length === 1 ? owners[0] : undefined;
  };
  const nearest = (start: Proc, match: (p: Proc) => string | undefined) => {
    const seen = new Set<number>();
    for (let p: Proc | undefined = start; p && p.pid !== daemonPid && !seen.has(p.pid); p = byPid.get(p.ppid)) {
      seen.add(p.pid);
      const id = match(p);
      if (id) return id;
    }
    return undefined;
  };

  const result = new Map<number, string>();
  for (const p of procs) {
    const id = nearest(p, byId) ?? nearest(p, byCwd);
    if (id) result.set(p.pid, id);
  }
  return result;
}

export function groupProcesses(procs: Proc[], context: Context): Group[] {
  const owner = attribute(procs, context);
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const titles = new Map(context.workspaces.map((w) => [w.id, w.title]));

  const underDaemon = (start: Proc) => {
    const seen = new Set<number>();
    for (let p: Proc | undefined = start; p && !seen.has(p.pid); p = byPid.get(p.ppid)) {
      if (p.pid === context.daemonPid) return true;
      seen.add(p.pid);
    }
    return false;
  };

  const members = new Map<string, Proc[]>();
  for (const p of procs) {
    const id = owner.get(p.pid);
    const key = id ? (titles.has(id) ? id : "closed") : underDaemon(p) || /^paseo/i.test(p.label) ? "paseo" : "outside";
    members.set(key, [...(members.get(key) ?? []), p]);
  }

  const groups = [...members].map(([key, list]): Group => {
    const common = { id: key, value: list.reduce((sum, p) => sum + p.value, 0), items: mergeItems(list) };
    if (key === "closed") return { ...common, kind: "closed", title: "Archived workspaces", note: "Still running after their workspace was archived" };
    if (key === "outside") return { ...common, kind: "outside", title: "Outside Paseo" };
    if (key === "paseo") return { ...common, kind: "paseo", title: "Paseo, shared", note: "Daemon, plugins and agent servers used by several workspaces" };
    return { ...common, kind: "workspace", title: titles.get(key)!, workspaceId: key };
  });
  return groups.filter((g) => g.value > 0).sort((a, b) => b.value - a.value);
}
