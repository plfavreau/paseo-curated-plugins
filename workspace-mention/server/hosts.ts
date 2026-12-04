import { execFile } from "node:child_process";
import { homedir } from "node:os";

const PATH = [`${homedir()}/.local/bin`, "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH].join(":");
const TTL = 5 * 60_000;
let cached: { at: number; value: { self: string | null; labels: Record<string, string> } } | null = null;

function paseoJson(args: string[]): Promise<any> {
  return new Promise((resolve) => {
    execFile("paseo", [...args, "--json"], { env: { ...process.env, PATH }, timeout: 10_000 }, (error, stdout) => {
      try {
        resolve(error ? null : JSON.parse(stdout));
      } catch {
        resolve(null);
      }
    });
  });
}

/** This daemon's server id and the labels of the hosts it knows. */
export async function hosts() {
  if (cached && Date.now() - cached.at < TTL) return cached.value;
  const [status, list] = await Promise.all([paseoJson(["daemon", "status"]), paseoJson(["host", "ls"])]);
  const labels: Record<string, string> = {};
  for (const h of Array.isArray(list) ? list : []) if (h?.serverId && h.label) labels[h.serverId] = h.label;
  const value = { self: typeof status?.serverId === "string" ? status.serverId : null, labels };
  cached = { at: Date.now(), value };
  return value;
}
