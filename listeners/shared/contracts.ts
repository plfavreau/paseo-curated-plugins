import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Built-in kinds: schedule, heartbeat, mail. Any other `kind` comes from a provider or a tool that registered itself. */
export const listenerSchema = z.object({
  /** `<source>:<id>`, unique across sources. */
  key: z.string(),
  kind: z.string(),
  title: z.string(),
  /** Short scope badge, e.g. "DM", "Thread", "Channel". */
  tag: z.string().nullable(),
  detail: z.string().nullable(),
  /** Picture of the person or sender it listens to. */
  avatar: z.string().nullable(),
  /** Inline SVG markup shown when there is no avatar (a provider's logo, for instance). */
  icon: z.string().nullish(),
  link: z.string().nullable(),
  /** Link for phones when `link` only works on the desktop (a local helper, for instance). */
  webLink: z.string().nullish(),
  paused: z.boolean(),
  agentId: z.string().nullable(),
  agentTitle: z.string().nullable(),
  /** The workspace of the agent it wakes, or whose directory matches `cwd`. Null: not tied to one. */
  workspaceId: z.string().nullable(),
  workspaceTitle: z.string().nullable(),
  /** Directory a new-agent schedule starts in. */
  cwd: z.string().nullable(),
  startedAt: z.string().nullable(),
  lastActivityAt: z.string().nullable(),
  /** Shown when the row is expanded: the full prompt of a schedule, for instance. */
  body: z.string().nullable(),
  facts: z.array(z.tuple([z.string(), z.string()])),
  nextAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  canStop: z.boolean(),
  canPause: z.boolean(),
  /** Pushes the end a week from now. */
  canExtend: z.boolean().default(false),
});
export type Listener = z.infer<typeof listenerSchema>;

export const listRpc = defineRpc({
  name: "listeners.list",
  input: z.object({}),
  output: z.object({ listeners: z.array(listenerSchema), errors: z.array(z.string()) }),
});

export const actRpc = defineRpc({
  name: "listeners.act",
  input: z.object({ key: z.string(), action: z.enum(["stop", "pause", "resume", "extend"]) }),
  output: z.object({}),
});
