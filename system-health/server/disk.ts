import { execFile, type ChildProcess } from "node:child_process";
import { access, readdir } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { isHomeOrAbove, isInside, unusedFolders, type Group, type WorkspaceDir } from "./attribute.ts";

const DU_TIMEOUT_MS = 5 * 60_000;
const FRESH_MS = 30 * 60_000;
const MAX_ITEMS = 8;

type Folder = { path: string; bytes: number };
type Measure = { bytes: number; folders: Folder[] };

export type DiskScan = { groups: Group[]; done: number; total: number; scanning: boolean; measuredAt: number };

/** Turns `du -k -d 2` output into the folder's total and the biggest folders inside it. */
export function parseDu(stdout: string, dir: string): Measure | null {
  const sizes = new Map<string, number>();
  for (const line of stdout.split("\n")) {
    const match = line.match(/^(\d+)\t(.+)$/);
    if (match) sizes.set(match[2], Number(match[1]) * 1024);
  }
  const bytes = sizes.get(dir);
  if (bytes === undefined) return null;

  const relative = [...sizes].filter(([path]) => path !== dir).map(([path, size]) => ({ path: path.slice(dir.length + 1), bytes: size }));
  const folders = relative
    .filter((f) => !f.path.includes("/"))
    .map((top) => {
      // "repos/webapp" says more than "repos" when it is most of it.
      const child = relative.filter((f) => f.path.startsWith(`${top.path}/`)).sort((a, b) => b.bytes - a.bytes)[0];
      return child && child.bytes > top.bytes * 0.6 ? child : top;
    })
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, MAX_ITEMS);
  return { bytes, folders };
}

async function subdirectories(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isDirectory()).map((e) => join(dir, e.name));
}

/** Folders under Paseo's worktrees directory that no open workspace uses. */
async function leftoverWorktrees(workspaces: WorkspaceDir[]): Promise<string[]> {
  const root = join(process.env.PASEO_HOME ?? join(os.homedir(), ".paseo"), "worktrees");
  const found: string[] = [];
  for (const project of await subdirectories(root)) {
    const isWorktree = await access(join(project, ".git")).then(() => true, () => false);
    found.push(...(isWorktree ? [project] : await subdirectories(project)));
  }
  return unusedFolders(found, workspaces, os.homedir());
}

/** Measures one folder at a time in the background, because a full pass can take minutes. */
export function createDiskScanner() {
  let current: DiskScan | null = null;
  let child: ChildProcess | null = null;
  let stopped = false;

  function measure(dir: string): Promise<Measure | null> {
    return new Promise((resolve) => {
      // du exits non-zero on one unreadable folder but still prints the total.
      child = execFile("nice", ["-n", "19", "du", "-kx", "-d", "2", dir], { timeout: DU_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 }, (_error, stdout) => {
        child = null;
        resolve(parseDu(stdout, dir));
      });
    });
  }

  async function scan(state: DiskScan, workspaces: WorkspaceDir[]) {
    const byDir = new Map<string, WorkspaceDir[]>();
    for (const w of workspaces) byDir.set(w.dir, [...(byDir.get(w.dir) ?? []), w]);

    const measurable = [...byDir.keys()].filter((dir) => !isHomeOrAbove(dir, os.homedir()));
    const leftovers = await leftoverWorktrees(workspaces);
    state.total = measurable.length + leftovers.length;

    const workspaceGroup = (dir: string, value: number, extra: Partial<Group>): Group => {
      const owners = byDir.get(dir)!;
      return {
        id: dir,
        kind: "workspace",
        title: owners.map((w) => w.title).join(", "),
        ...(owners.length === 1 ? { workspaceId: owners[0].id } : {}),
        value,
        items: [],
        ...extra,
      };
    };
    const publish = (group: Group) => {
      state.groups = [...state.groups.filter((g) => g.id !== group.id), group].sort((a, b) => b.value - a.value);
    };

    for (const dir of byDir.keys()) {
      if (!measurable.includes(dir)) publish(workspaceGroup(dir, 0, { note: "Runs in the home folder, so it has no size of its own" }));
    }

    const measured = new Map<string, number>();
    // Deepest first, so a workspace inside another one is not counted twice.
    for (const dir of measurable.sort((a, b) => b.length - a.length)) {
      if (stopped) return;
      const result = await measure(dir);
      const nested = [...measured].filter(([path]) => isInside(path, dir)).reduce((sum, [, bytes]) => sum + bytes, 0);
      const own = result ? Math.max(0, result.bytes - nested) : 0;
      measured.set(dir, own);
      publish(workspaceGroup(dir, own, result
        ? { items: result.folders.map((f) => ({ label: f.path, count: 1, value: f.bytes })) }
        : { note: "Could not be measured" }));
      state.done += 1;
    }

    const unused: Folder[] = [];
    for (const dir of leftovers) {
      if (stopped) return;
      const result = await measure(dir);
      if (result) {
        unused.push({ path: dir.split("/").pop()!, bytes: result.bytes });
        publish({
          id: "leftover",
          kind: "leftover",
          title: "Worktrees with no open workspace",
          note: `${unused.length} of ${leftovers.length} folders measured. Check for unsaved work before deleting any.`,
          value: unused.reduce((sum, f) => sum + f.bytes, 0),
          items: [...unused].sort((a, b) => b.bytes - a.bytes).slice(0, MAX_ITEMS).map((f) => ({ label: f.path, count: 1, value: f.bytes })),
        });
      }
      state.done += 1;
    }
  }

  return {
    read(workspaces: WorkspaceDir[], refresh: boolean): DiskScan {
      const stale = !current || Date.now() - current.measuredAt > FRESH_MS;
      if (!current?.scanning && (stale || refresh)) {
        const state: DiskScan = { groups: [], done: 0, total: 0, scanning: true, measuredAt: Date.now() };
        current = state;
        void scan(state, workspaces)
          .catch((error) => console.error("Disk scan failed", error))
          .finally(() => {
            state.scanning = false;
            state.measuredAt = Date.now();
          });
      }
      return current!;
    },
    stop() {
      stopped = true;
      child?.kill();
    },
  };
}
