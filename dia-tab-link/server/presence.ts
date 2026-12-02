import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// ~/.cache/pilou-presence.json: {"phone": <epoch s>, "desktop": <epoch s>} — last time each Paseo client was in front.
// Read by ~/.local/bin/where-is-pilou.
const FILE = join(homedir(), ".cache", "pilou-presence.json");

export async function recordPresence({ client }: { client: "phone" | "desktop" }) {
  let data: Record<string, number> = {};
  try {
    data = JSON.parse(await readFile(FILE, "utf8"));
  } catch {}
  data[client] = Math.floor(Date.now() / 1000);
  await mkdir(dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(data));
  await rename(tmp, FILE);
  return { ok: true };
}
