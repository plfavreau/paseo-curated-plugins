import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// A Paseo client says it is in front: "phone" for the iOS/Android app, "desktop" for the Mac app.
export const presenceRpc = defineRpc({
  name: "dia-tab-link.presence",
  input: z.object({ client: z.enum(["phone", "desktop"]) }),
  output: z.object({ ok: z.boolean() }),
});
