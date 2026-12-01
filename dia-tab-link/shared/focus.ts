import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const focusTabRpc = defineRpc({
  name: "dia-tab-link.focus",
  input: z.object({ url: z.string().min(1) }),
  output: z.object({ ok: z.boolean(), error: z.string().optional() }),
});
