import { execFile } from "node:child_process";
import { readdir, readFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { Listener } from "../shared/contracts";

export type Draft = Omit<Listener, "agentTitle" | "workspaceId" | "workspaceTitle">;

const paseoHome = () => process.env.PASEO_HOME || join(homedir(), ".paseo");
/** Any tool can register a listener by dropping a JSON file here (see OVERVIEW.md). */
export const registryDir = () => process.env.LISTENERS_DIR || join(homedir(), ".local", "state", "listeners");

const run = promisify(execFile);
// The daemon's PATH often lacks ~/.local/bin and Homebrew, where paseo and gws usually live.
const PATH = [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH ?? "/usr/bin:/bin"].join(delimiter);

export const cliEnv = (extra: Record<string, string> = {}) => ({ ...process.env, PATH, ...extra });

export async function cli(command: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  try {
    const { stdout } = await run(command, args, { env: cliEnv(env), timeout: 30_000 });
    return stdout;
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
    throw new Error(`${command} ${args[0]}: ${stderr || (error as Error).message}`);
  }
}

export async function readJsonDir(dir: string): Promise<Array<{ file: string; value: unknown }>> {
  const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [] as string[];
    throw error;
  });
  const files = names.filter((name) => name.endsWith(".json")).map((name) => join(dir, name));
  const rows = await Promise.all(
    files.map(async (file) => {
      try {
        return { file, value: JSON.parse(await readFile(file, "utf8")) as unknown };
      } catch {
        return null; // half-written or removed between readdir and read
      }
    }),
  );
  return rows.filter((row) => row !== null);
}

// --- Paseo schedules and heartbeats (the CLI's `schedule ls` leaves heartbeats out, so read the store) ---

const scheduleSchema = z.object({
  id: z.string(),
  name: z.string().nullable().optional(),
  prompt: z.string(),
  status: z.enum(["active", "paused", "completed"]),
  cadence: z.union([
    z.object({ type: z.literal("every"), everyMs: z.number() }),
    z.object({ type: z.literal("cron"), expression: z.string(), timezone: z.string().optional() }),
  ]),
  target: z.object({
    type: z.string(),
    agentId: z.string().optional(),
    config: z
      .object({ cwd: z.string(), provider: z.string().optional(), model: z.string().optional(), modeId: z.string().optional(), archiveOnFinish: z.boolean().optional() })
      .optional(),
  }),
  lastRunAt: z.string().nullable().optional(),
  runs: z.array(z.object({ status: z.string(), startedAt: z.string(), error: z.string().nullable().optional() })).optional(),
  nextRunAt: z.string().nullable().optional(),
  expiresAt: z.string().nullable().optional(),
  createdAt: z.string().optional(),
});

function scheduleFacts(s: z.infer<typeof scheduleSchema>): Array<[string, string]> {
  const c = s.target.config;
  const runs = s.runs ?? [];
  const last = runs.at(-1);
  const failed = runs.filter((r) => r.status === "failed").length;
  const facts: Array<[string, string]> = [
    ["Cadence", s.cadence.type === "cron" ? `${s.cadence.expression}${s.cadence.timezone ? ` (${s.cadence.timezone})` : ""}` : cadenceLabel(s.cadence)],
    ["Runs as", c ? `new agent · ${[c.provider, c.model].filter(Boolean).join("/")}${c.modeId ? ` · ${c.modeId}` : ""}${c.archiveOnFinish ? " · archived after" : ""}` : "prompt to the agent below"],
  ];
  if (c) facts.push(["Directory", c.cwd]);
  facts.push(["Runs", `${runs.length}${failed ? ` · ${failed} failed` : ""}`]);
  if (last) facts.push(["Last run", `${last.status} · ${last.startedAt.replace("T", " ").slice(0, 16)} UTC${last.error ? ` · ${last.error.slice(0, 120)}` : ""}`]);
  if (s.expiresAt) facts.push(["Expires", s.expiresAt.replace("T", " ").slice(0, 16) + " UTC"]);
  facts.push(["Id", s.id]);
  return facts;
}

function cadenceLabel(cadence: z.infer<typeof scheduleSchema>["cadence"]): string {
  if (cadence.type === "cron") return `cron ${cadence.expression}`;
  const minutes = Math.round(cadence.everyMs / 60_000);
  return minutes >= 60 && minutes % 60 === 0 ? `every ${minutes / 60} h` : `every ${minutes} min`;
}

export async function schedules(): Promise<Draft[]> {
  const rows = await readJsonDir(join(paseoHome(), "schedules"));
  return rows.flatMap(({ value }) => {
    const parsed = scheduleSchema.safeParse(value);
    if (!parsed.success || parsed.data.status === "completed") return [];
    const s = parsed.data;
    const heartbeat = s.target.type === "agent";
    return [
      {
        key: `schedule:${s.id}`,
        kind: heartbeat ? "heartbeat" : "schedule",
        title: s.name || s.prompt.split("\n")[0].slice(0, 80),
        tag: null,
        detail: cadenceLabel(s.cadence),
        avatar: null,
        icon: null,
        link: null,
        paused: s.status === "paused",
        agentId: heartbeat ? (s.target.agentId ?? null) : null,
        cwd: s.target.config?.cwd ?? null,
        startedAt: s.createdAt ?? null,
        lastActivityAt: s.lastRunAt ?? null,
        body: s.prompt,
        facts: scheduleFacts(s),
        nextAt: s.status === "active" ? (s.nextRunAt ?? null) : null,
        expiresAt: s.expiresAt ?? null,
        canStop: false,
        canPause: true,
        canExtend: Boolean(s.expiresAt),
      },
    ];
  });
}

// --- Providers: executables that list their own listeners (see OVERVIEW.md) ---

export const providersDir = () => process.env.LISTENERS_PROVIDERS_DIR || join(homedir(), ".config", "listeners", "providers");

const providedSchema = z.array(
  z.object({
    id: z.string(),
    kind: z.string(),
    title: z.string(),
    tag: z.string().nullish(),
    detail: z.string().nullish(),
    avatar: z.string().nullish(),
    icon: z.string().nullish(),
    link: z.string().nullish(),
    webLink: z.string().nullish(),
    paused: z.boolean().nullish(),
    agentId: z.string().nullish(),
    startedAt: z.string().nullish(),
    lastActivityAt: z.string().nullish(),
    expiresAt: z.string().nullish(),
    body: z.string().nullish(),
    facts: z.array(z.tuple([z.string(), z.string()])).nullish(),
    canStop: z.boolean().nullish(),
    canPause: z.boolean().nullish(),
    canExtend: z.boolean().nullish(),
  }),
);

async function providerFiles(): Promise<Array<{ name: string; file: string }>> {
  const names = await readdir(providersDir()).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [] as string[];
    throw error;
  });
  return names.filter((name) => /^[\w-]+$/.test(name)).map((name) => ({ name, file: join(providersDir(), name) }));
}

export async function provided(): Promise<Draft[]> {
  const lists = await Promise.all(
    (await providerFiles()).map(async ({ name, file }) => {
      const rows = providedSchema.parse(JSON.parse(await cli(file, ["list"])));
      return rows.map(
        (r): Draft => ({
          key: `provider:${name}:${r.id}`,
          kind: r.kind,
          title: r.title,
          tag: r.tag ?? null,
          detail: r.detail ?? null,
          avatar: r.avatar ?? null,
          icon: r.icon ?? null,
          link: r.link ?? null,
          webLink: r.webLink ?? null,
          paused: r.paused ?? false,
          agentId: r.agentId ?? null,
          cwd: null,
          startedAt: r.startedAt ?? null,
          lastActivityAt: r.lastActivityAt ?? null,
          body: r.body ?? null,
          facts: r.facts ?? [],
          nextAt: null,
          expiresAt: r.expiresAt ?? null,
          canStop: r.canStop ?? false,
          canPause: r.canPause ?? false,
          canExtend: r.canExtend ?? false,
        }),
      );
    }),
  );
  return lists.flat();
}

export async function actOnProvided(key: string, action: string): Promise<void> {
  const rest = key.slice("provider:".length);
  const name = rest.slice(0, rest.indexOf(":"));
  const provider = (await providerFiles()).find((p) => p.name === name);
  if (!provider) throw new Error(`no listener provider named ${name}`);
  await cli(provider.file, [action, rest.slice(name.length + 1)]);
}

// --- Self-registered listeners (browse-await, ...) ---

const registeredSchema = z.object({
  kind: z.string(),
  title: z.string(),
  tag: z.string().nullish(),
  detail: z.string().nullish(),
  avatar: z.string().nullish(),
  icon: z.string().nullish(),
  link: z.string().nullish(),
  agentId: z.string().nullish(),
  pid: z.number().int().positive().nullish(),
  startedAt: z.string().nullish(),
  expiresAt: z.string().nullish(),
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function fileFor(key: string): string {
  const id = key.slice("registry:".length);
  if (!/^[\w.-]+$/.test(id) || id.startsWith(".")) throw new Error(`invalid listener id: ${id}`);
  return join(registryDir(), `${id}.json`);
}

export async function registered(): Promise<Draft[]> {
  const rows = await readJsonDir(registryDir());
  const now = Date.now();
  const out: Draft[] = [];
  for (const { file, value } of rows) {
    const parsed = registeredSchema.safeParse(value);
    if (!parsed.success) continue;
    const r = parsed.data;
    const gone = (r.pid && !alive(r.pid)) || (r.expiresAt && Date.parse(r.expiresAt) < now);
    if (gone) {
      await unlink(file).catch(() => {}); // its process ended without cleaning up
      continue;
    }
    const id = file.slice(registryDir().length + 1, -".json".length);
    out.push({
      key: `registry:${id}`,
      kind: r.kind,
      title: r.title,
      tag: r.tag ?? null,
      detail: r.detail ?? null,
      avatar: r.avatar ?? null,
      icon: r.icon ?? null,
      link: r.link ?? null,
      paused: false,
      agentId: r.agentId ?? null,
      cwd: null,
      startedAt: r.startedAt ?? null,
      lastActivityAt: null,
      body: null,
      facts: [],
      nextAt: null,
      expiresAt: r.expiresAt ?? null,
      canStop: Boolean(r.pid),
      canPause: false,
      canExtend: false,
    });
  }
  return out;
}

export async function stopRegistered(key: string): Promise<void> {
  const file = fileFor(key);
  const r = registeredSchema.parse(JSON.parse(await readFile(file, "utf8")));
  if (r.pid && alive(r.pid)) process.kill(r.pid, "SIGTERM");
  await unlink(file).catch(() => {});
}

/** A week more than the schedule's current end (`--expires-in` counts from now). */
export async function extendSchedule(id: string): Promise<void> {
  const rows = await readJsonDir(join(paseoHome(), "schedules"));
  const s = rows.map(({ value }) => scheduleSchema.safeParse(value)).find((p) => p.success && p.data.id === id);
  const end = s?.success && s.data.expiresAt ? Date.parse(s.data.expiresAt) : NaN;
  if (Number.isNaN(end)) throw new Error(`no expiring schedule ${id}`);
  const hours = Math.ceil((Math.max(end, Date.now()) + 7 * 86_400_000 - Date.now()) / 3_600_000);
  await cli("paseo", ["schedule", "update", id, "--expires-in", `${hours}h`]);
}
