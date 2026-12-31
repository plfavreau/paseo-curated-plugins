import { spawn } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { type FSWatcher, mkdirSync, watch } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SecretRequest } from "../shared/contracts";
import { ASK_SECRET_CLI } from "./ask-secret-cli";

const requestsDir = () => join(process.env.ASK_SECRET_DIR || join(homedir(), ".local/state/ask-secret"), "requests");
export const cliPath = () => join(homedir(), ".local/bin/ask-secret");

export async function installCli() {
  const path = cliPath();
  if ((await readFile(path, "utf8").catch(() => "")) === ASK_SECRET_CLI) return;
  await mkdir(join(homedir(), ".local/bin"), { recursive: true });
  await writeFile(`${path}.tmp`, ASK_SECRET_CLI);
  await chmod(`${path}.tmp`, 0o755);
  await rename(`${path}.tmp`, path);
}

export type PendingRequest = SecretRequest & { agentId: string };

/** Open requests made by Paseo agents (Hermes agents use the same folder, their own app answers them). */
export async function pending(): Promise<PendingRequest[]> {
  const names = await readdir(requestsDir()).catch(() => [] as string[]);
  const all = await Promise.all(
    names
      .filter((n) => n.endsWith(".json"))
      .map((n) => readFile(join(requestsDir(), n), "utf8").then((t) => JSON.parse(t), () => null)),
  );
  return all
    .filter((r) => r?.state === "pending" && r.origin?.kind === "paseo")
    .sort((a, b) => a.at - b.at)
    .map((r) => ({ id: r.id, name: r.name, why: r.why, url: r.url ?? null, multiline: !!r.multiline, replaces: !!r.replaces, agentId: r.origin.agentId }));
}

export type Answer = { ok: boolean; error?: string; message?: string | null };

/** The value reaches the command on its standard input: never in arguments, logs or errors. */
export function answer(id: string, value: string | null): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", [cliPath(), "_answer", id, ...(value === null ? ["--decline"] : [])], { stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", () => {
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error("The secret could not be saved on this machine."));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(value ?? "");
  });
}

/** Calls back after each change of the folder, once per burst. */
export function onChange(callback: () => void): () => void {
  mkdirSync(requestsDir(), { recursive: true, mode: 0o700 });
  let timer: NodeJS.Timeout | null = null;
  const watcher: FSWatcher = watch(requestsDir(), () => {
    timer ??= setTimeout(() => {
      timer = null;
      callback();
    }, 100);
  });
  watcher.on("error", (e) => console.error("[secret-input] watch failed:", e.message));
  return () => {
    if (timer) clearTimeout(timer);
    watcher.close();
  };
}
