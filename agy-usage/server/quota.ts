import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export type QuotaRow = {
  model: string;
  period: "Weekly" | "Five Hour";
  remainingPct: number;
  resetsAt: string;
};

// Piped (what the daemon sees), agy prints tab-separated rows with a UTC ISO reset:
//   Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-07T14:14:28Z
// On a terminal it prints an aligned table with a local time instead:
//   Gemini Models          Weekly Limit Remaining     100%  2026-12-07 15:14 CET
const TSV = /^(.+?)\t(Weekly|Five Hour) Limit Remaining\t(\d+)%\t(\S+)$/;
const TABLE = /^(.+?)\s{2,}(Weekly|Five Hour) Limit Remaining\s+(\d+)%\s+(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/;

export function parseQuota(output: string): QuotaRow[] {
  const rows: QuotaRow[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    const t = TSV.exec(line);
    if (t) {
      const when = new Date(t[4]);
      if (!Number.isNaN(when.getTime())) {
        rows.push({ model: t[1].trim(), period: t[2] as QuotaRow["period"], remainingPct: Number(t[3]), resetsAt: when.toISOString() });
        continue;
      }
    }
    const m = TABLE.exec(line);
    if (!m) continue;
    const resetsAt = new Date(Number(m[4]), Number(m[5]) - 1, Number(m[6]), Number(m[7]), Number(m[8])).toISOString();
    rows.push({ model: m[1].trim(), period: m[2] as QuotaRow["period"], remainingPct: Number(m[3]), resetsAt });
  }
  return rows;
}

const CACHE_MS = 60_000;
let cached: { at: number; rows: QuotaRow[] } | null = null;
let inflight: Promise<QuotaRow[]> | null = null;

/** `agy -p /usage`, cached for a minute and shared between concurrent callers. */
export function readQuota(): Promise<QuotaRow[]> {
  if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.rows);
  inflight ??= (async () => {
    const agy = process.env.AGY_BIN ?? path.join(os.homedir(), ".local", "bin", "agy");
    const { stdout } = await run(agy, ["-p", "/usage"], { timeout: 18_000, maxBuffer: 1024 * 1024 });
    const rows = parseQuota(stdout);
    if (rows.length === 0) throw new Error("agy /usage returned no quota rows");
    cached = { at: Date.now(), rows };
    return rows;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}
