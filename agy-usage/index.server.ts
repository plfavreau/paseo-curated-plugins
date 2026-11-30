import { z } from "zod";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { toneFromUsedPct, windowFromUsedPct, type UsageReport } from "@getpaseo/plugin/server/usage";
import { readQuota } from "./server/quota";

const input = z.object({}).strict();
const account = {
  key: "antigravity-local",
  label: "Antigravity",
  harness: "Antigravity",
  provider: "antigravity",
  input: {},
};

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export default function contribute(server: PluginServerContext) {
  server.registerUsageSource({
    id: "agy-usage",
    label: "Antigravity",
    icon: "icon.svg",
    providers: ["antigravity"],
    input,
    // Session scope: only an Antigravity agent gets a card, so other agents' popovers stay clean.
    discover: async (scope) => {
      if (scope.kind === "session" && scope.provider !== "antigravity") return [];
      return [account];
    },
    fetch: async (value): Promise<UsageReport> => {
      input.parse(value);
      try {
        const rows = (await readQuota()).filter((r) => r.model.startsWith("Gemini"));
        if (rows.length === 0) throw new Error("agy /usage returned no Gemini quota rows");
        return {
          status: "available",
          windows: rows.map((r) => {
            const used = 100 - r.remainingPct;
            const isWeekly = r.period === "Weekly";
            return windowFromUsedPct({
              id: `${slug(r.model)}-${slug(r.period)}`,
              label: isWeekly ? "Weekly" : "Session",
              shortLabel: isWeekly ? "wk" : "5h",
              summary: isWeekly,
              utilizationPct: used,
              durationSeconds: isWeekly ? 7 * 86_400 : 5 * 3_600,
              resetsAt: r.resetsAt,
              tone: toneFromUsedPct(used),
            });
          }),
        };
      } catch (error) {
        return { status: "error", error: error instanceof Error ? error.message : String(error) };
      }
    },
  });
  return () => {};
}
