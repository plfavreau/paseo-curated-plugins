import assert from "node:assert/strict";
import { afterAll, beforeEach, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Server modules freeze these paths on import; a real dir here would let tests rewrite the user's accounts.
const scratch = await mkdtemp(join(tmpdir(), "ai-accounts-signed-out-"));
process.env.XDG_DATA_HOME = scratch;
process.env.XDG_CONFIG_HOME = join(scratch, "config");
process.env.PASEO_AGENT_ID = "agent_1";
const storePath = join(scratch, "ai-accounts", "accounts.json");
await mkdir(join(scratch, "ai-accounts"), { recursive: true });
const { default: plugin } = await import("../opencode-plugin.ts");
const { ensureFreshAccount } = await import("../server/account-store.ts");

const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
const account = (id, { utilization = 10, expires = Date.now() + 3_600_000, ...extra } = {}) => ({
  id,
  provider: "anthropic",
  email: `${id}@test`,
  access: `access-${id}`,
  refresh: `refresh-${id}`,
  expires,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  usage: { five_hour: { utilization, resets_at: inAnHour }, seven_day: { utilization, resets_at: inAnHour } },
  usageFetchedAt: new Date().toISOString(),
  ...extra,
});

async function writeStore(accounts, extra = {}) {
  await writeFile(storePath, JSON.stringify({ version: 2, accounts, assignments: { "anthropic:agent_1": "dead" }, defaultAccountIds: {}, ...extra }));
}

const readStoreFile = async () => JSON.parse(await readFile(storePath, "utf8"));

/** Claude refuses every renewal of `dead` and every request made with its token; the rest work. */
const oldFetch = globalThis.fetch;
const seen = [];
beforeEach(() => {
  seen.length = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname === "/v1/oauth/token") {
      const { refresh_token } = JSON.parse(init.body);
      seen.push(`renew ${refresh_token}`);
      if (refresh_token.endsWith("dead")) return new Response("{}", { status: 400 });
      return Response.json({ access_token: refresh_token.replace("refresh", "access"), refresh_token, expires_in: 28_800 });
    }
    const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "");
    seen.push(`send ${token}`);
    return new Response("{}", { status: token === "access-dead" ? 401 : 200 });
  };
});
afterAll(async () => {
  globalThis.fetch = oldFetch;
  await rm(scratch, { recursive: true, force: true });
});

async function send() {
  const hooks = await plugin({ client: {}, directory: scratch });
  const loaded = await hooks.auth.loader(() => {
    throw new Error("managed login fell back to native auth");
  }, { models: {} });
  return loaded.fetch("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}" });
}

test("an expired login Claude refuses to renew moves the conversation to the account with the most room", async () => {
  await writeStore([account("dead", { expires: Date.now() - 60_000 }), account("busy", { utilization: 60 }), account("roomy")]);
  const response = await send();
  assert.equal(response.status, 200);
  assert.deepEqual(seen, ["renew refresh-dead", "send access-roomy"]);
  const store = await readStoreFile();
  assert.equal(store.assignments["anthropic:agent_1"], "roomy");
  assert.ok(store.accounts.find((a) => a.id === "dead").needsReauth);
  assert.deepEqual(
    store.failovers.map(({ owner, fromAccountId, toAccountId, reason, limitedUntil }) => ({ owner, fromAccountId, toAccountId, reason, limitedUntil })),
    [{ owner: "agent_1", fromAccountId: "dead", toAccountId: "roomy", reason: "signed-out", limitedUntil: null }],
  );
});

test("a token Claude revokes before its expiry moves the conversation once the renewal is refused too", async () => {
  await writeStore([account("dead"), account("roomy")]);
  const response = await send();
  assert.equal(response.status, 200);
  assert.deepEqual(seen, ["send access-dead", "renew refresh-dead", "send access-roomy"]);
  assert.equal((await readStoreFile()).assignments["anthropic:agent_1"], "roomy");
});

test("a replacement that is signed out as well is skipped for the next one", async () => {
  await writeStore([
    account("dead", { expires: Date.now() - 60_000 }),
    account("alsodead", { expires: Date.now() - 60_000, refresh: "refresh-alsodead" }),
    account("last", { utilization: 70 }),
  ]);
  const fresh = await ensureFreshAccount("anthropic", "agent_1");
  assert.equal(fresh.id, "last");
  assert.equal((await readStoreFile()).assignments["anthropic:agent_1"], "last");
});

test("with no other usable account the session still fails with the sign-in message", async () => {
  await writeStore([account("dead", { expires: Date.now() - 60_000 }), account("other", { needsReauth: "2026-01-01T00:00:00Z" })]);
  await assert.rejects(ensureFreshAccount("anthropic", "agent_1"), /refused the login of dead@test: sign in again/);
  assert.equal((await readStoreFile()).assignments["anthropic:agent_1"], "dead");
});

test("with automatic switching off the pin stays on the signed-out account", async () => {
  await writeStore([account("dead", { expires: Date.now() - 60_000 }), account("roomy")], { autoSwitch: { onLimit: false, continueAfter: true } });
  await assert.rejects(ensureFreshAccount("anthropic", "agent_1"), /sign in again/);
  assert.equal((await readStoreFile()).assignments["anthropic:agent_1"], "dead");
});
