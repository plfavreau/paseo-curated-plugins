import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export type Level = "green" | "orange" | "red";

/** Green below 80%, orange from 80%, red above 95%. */
export function levelFor(percent: number): Level {
  if (percent > 95) return "red";
  if (percent >= 80) return "orange";
  return "green";
}

export const DEFAULT_PROMPT =
  "New cleanup round from the System health sidebar item. Current state: {stats}. " +
  "Measure what takes space and memory on this machine, show me what we can free now ranked by risk, " +
  "and wait for my go before deleting anything.";

export const preferences = defineSettings({
  id: "cleanup",
  scope: "host",
  version: 2,
  schema: z.object({
    /** Workspace (sidebar session) whose latest agent receives the Clean message. Empty until picked. */
    targetWorkspaceId: z.string().default(""),
    /** Message sent on Clean. `{stats}` is replaced with the current readings. */
    prompt: z.string().default(DEFAULT_PROMPT),
  }),
  migrate: (values) => {
    const old = (values ?? {}) as { prompt?: string };
    return { targetWorkspaceId: "", prompt: old.prompt ?? DEFAULT_PROMPT };
  },
});

const metric = z.object({
  percent: z.number(),
  detail: z.string(),
});

const stats = z.object({ cpu: metric, ram: metric, disk: metric });
export type Stats = z.infer<typeof stats>;

export const statsRpc = defineRpc({
  name: "system.stats",
  input: z.object({}),
  output: stats,
});

export const metricKey = z.enum(["cpu", "ram", "disk"]);
export type MetricKey = z.infer<typeof metricKey>;

/** Re-reads one metric on demand (the refresh button of a row). */
export const metricRpc = defineRpc({
  name: "system.metric",
  input: z.object({ metric: metricKey }),
  output: metric,
});

/** A sidebar entry: one workspace, titled and grouped like the Paseo sidebar. */
export const session = z.object({
  id: z.string(),
  title: z.string(),
  group: z.enum(["Pinned", "Working", "Needs input", "Failed", "Done"]),
});
export type Session = z.infer<typeof session>;

export const sessionsRpc = defineRpc({
  name: "system.sessions",
  input: z.object({}),
  output: z.object({ sessions: z.array(session) }),
});

export const cleanRpc = defineRpc({
  name: "system.clean",
  input: z.object({ stats: z.string() }),
  output: z.object({ agentId: z.string() }),
});

const breakdownGroup = z.object({
  id: z.string(),
  kind: z.enum(["workspace", "closed", "paseo", "outside", "leftover"]),
  title: z.string(),
  workspaceId: z.string().optional(),
  value: z.number(),
  note: z.string().optional(),
  items: z.array(z.object({ label: z.string(), count: z.number(), value: z.number() })),
});
export type BreakdownGroup = z.infer<typeof breakdownGroup>;

/** Values are percent of the machine for CPU, bytes for RAM and disk. */
const breakdown = z.object({
  groups: z.array(breakdownGroup),
  /** Disk is measured in the background: poll until this is false. */
  scanning: z.boolean(),
  done: z.number(),
  total: z.number(),
});
export type Breakdown = z.infer<typeof breakdown>;

/** Who uses a metric, workspace by workspace. */
export const breakdownRpc = defineRpc({
  name: "system.breakdown",
  input: z.object({ metric: metricKey, refresh: z.boolean() }),
  output: breakdown,
});
