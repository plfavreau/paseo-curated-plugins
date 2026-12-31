import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const secretRequest = z.object({
  id: z.string(),
  name: z.string(),
  why: z.string(),
  url: z.string().nullable(),
  multiline: z.boolean(),
  /** a value is already stored under this name */
  replaces: z.boolean(),
});
export type SecretRequest = z.infer<typeof secretRequest>;

/** The open requests of one agent, sent at once and after each change. */
export const pendingSecrets = defineSubscription({
  name: "secrets.pending",
  permissions: ["workspace.read"],
  input: z.object({ agentId: z.string() }),
  event: z.object({ requests: z.array(secretRequest) }),
});

/** `value: null` declines. The value goes one way: nothing sends it back. */
export const answerSecret = defineRpc({
  name: "secrets.answer",
  permissions: ["workspace.write"],
  input: z.object({ agentId: z.string(), id: z.string().regex(/^[0-9a-f]{12}$/), value: z.string().max(200_000).nullable() }),
  output: z.object({ error: z.string().nullable() }),
});
