import { execCommand } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(homedir(), ".local", "bin", "dia-focus-tab");

export async function focusTab({ url }: { url: string }) {
  try {
    await execCommand(SCRIPT, [url], { timeout: 10_000 });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
