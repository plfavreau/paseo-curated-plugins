import { type ChildProcess, spawn } from "node:child_process";
import { type FSWatcher, watch as watchFs } from "node:fs";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import {
  avatarFor,
  describe,
  type Mail,
  type MailWatch,
  mailWatchSchema,
  messageFor,
  queryFor,
  rememberSeen,
  searchFor,
  searchLink,
  senderOfWatch,
} from "../shared/mail";
import { LISTEN_MAIL_CLI } from "./listen-mail-cli";
import { cli, cliEnv, readJsonDir, type Draft } from "./sources";

/** One entry per Google account this machine listens to. Without the file: the account `gws` is signed in to, polled. */
const configFile = () => process.env.LISTENERS_GMAIL_CONFIG || join(homedir(), ".config", "listeners", "gmail.json");
const watchDir = () => join(process.env.LISTENERS_DIR || join(homedir(), ".local", "state", "listeners"), "mail");

const accountSchema = z.object({
  email: z.string(),
  /** `gws` config directory signed in to this account (GOOGLE_WORKSPACE_CLI_CONFIG_DIR); default ~/.config/gws. */
  gwsConfigDir: z.string().nullish(),
  /** projects/<p>/topics/<t> that Gmail publishes to, and this machine's pull subscription on it. */
  topic: z.string().nullish(),
  subscription: z.string().nullish(),
});
type Account = z.infer<typeof accountSchema>;

const DAY = 86_400_000;
const MINUTE = 60_000;
/** With Pub/Sub the poll only catches what an event missed; without it, it is the only signal. */
const CATCH_UP = { events: 15 * MINUTE, poll: 3 * MINUTE };
const RENEW_EVERY = 24 * 60 * MINUTE;
export const GMAIL_LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="52 42 88 66"><path fill="#4285f4" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6"/><path fill="#34a853" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15"/><path fill="#fbbc04" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2"/><path fill="#ea4335" d="M72 74V48l24 18 24-18v26L96 92"/><path fill="#c5221f" d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2"/></svg>';

async function accounts(): Promise<Account[]> {
  const raw = await readFile(configFile(), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (raw) return z.object({ accounts: z.array(accountSchema) }).parse(JSON.parse(raw)).accounts;
  const profile = JSON.parse(await cli("gws", ["gmail", "users", "getProfile", "--params", '{"userId":"me"}'])) as { emailAddress: string };
  return [{ email: profile.emailAddress }];
}

const envFor = (account: Account): Record<string, string> =>
  account.gwsConfigDir ? { GOOGLE_WORKSPACE_CLI_CONFIG_DIR: account.gwsConfigDir } : {};
const gws = async (account: Account, args: string[]) => JSON.parse(await cli("gws", args, envFor(account))) as unknown;

const listSchema = z.object({ messages: z.array(z.object({ id: z.string(), threadId: z.string() })).optional() });
const messageSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  snippet: z.string().default(""),
  internalDate: z.string(),
  payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).default([]) }),
});

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
const unescape = (text: string) => text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e]);

async function search(account: Account, q: string): Promise<string[]> {
  const out = listSchema.parse(await gws(account, ["gmail", "users", "messages", "list", "--params", JSON.stringify({ userId: "me", q, maxResults: 20 })]));
  return (out.messages ?? []).map((m) => m.id);
}

async function fetchMail(account: Account, id: string): Promise<Mail> {
  const params = { userId: "me", id, format: "metadata", metadataHeaders: ["From", "Subject"] };
  const m = messageSchema.parse(await gws(account, ["gmail", "users", "messages", "get", "--params", JSON.stringify(params)]));
  const header = (name: string) => m.payload.headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
  return { id: m.id, threadId: m.threadId, from: header("From"), subject: header("Subject"), snippet: unescape(m.snippet), receivedAt: Number(m.internalDate) };
}

async function deliver(watch: MailWatch, mail: Mail): Promise<void> {
  const file = join(tmpdir(), `listeners-mail-${watch.id}-${mail.id}.txt`);
  await writeFile(file, messageFor(watch, mail));
  try {
    await cli("paseo", ["send", watch.agentId, "--prompt-file", file, "--behavior", "queue", "--no-wait"]);
  } finally {
    await unlink(file).catch(() => {});
  }
}

async function readWatches(): Promise<MailWatch[]> {
  return (await readJsonDir(watchDir())).flatMap(({ value }) => {
    const parsed = mailWatchSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
}

async function saveWatch(watch: MailWatch): Promise<void> {
  await mkdir(watchDir(), { recursive: true });
  const file = join(watchDir(), `${watch.id}.json`);
  await writeFile(`${file}.tmp`, JSON.stringify(watch, null, 2));
  await rename(`${file}.tmp`, file);
}

const removeWatch = (id: string) => unlink(join(watchDir(), `${id}.json`)).catch(() => {});

const requestDir = () => join(watchDir(), "requests");
export const listenMailCli = () => join(watchDir(), "..", "bin", "listen-mail");

const requestSchema = z.object({
  agentId: z.string(),
  from: z.string().nullish(),
  query: z.string().nullish(),
  account: z.string().nullish(),
  label: z.string().nullish(),
  once: z.boolean().default(false),
  hours: z.number().min(0).max(24 * 30).default(24 * 7),
});

/** Runs one Pub/Sub listener per account that has watches, and stops it when the last watch goes. */
export class MailListeners {
  private events = new Map<string, ChildProcess>();
  private lastCheck = new Map<string, number>();
  private lastRenew = new Map<string, number>();
  private checking = new Map<string, Promise<void>>();
  private pending = new Map<string, NodeJS.Timeout>();
  private timer: NodeJS.Timeout | null = null;
  private requests: FSWatcher | null = null;
  private stopped = false;

  start() {
    void this.serveCli().catch((e: Error) => console.error(`[mail] listen-mail: ${e.message}`));
    this.timer = setInterval(() => void this.tick().catch((e: Error) => console.error(`[mail] ${e.message}`)), MINUTE);
    void this.tick().catch((e: Error) => console.error(`[mail] ${e.message}`));
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.requests?.close();
    for (const t of this.pending.values()) clearTimeout(t);
    for (const p of this.events.values()) p.kill("SIGTERM");
    this.events.clear();
  }

  async add(input: { agentId: string; from?: string | null; query?: string | null; account?: string | null; label?: string | null; once: boolean; hours: number }) {
    const known = await accounts();
    const account = input.account ? known.find((a) => a.email.toLowerCase() === input.account!.toLowerCase()) : known[0];
    if (!account) throw new Error(`no Gmail account ${input.account ?? ""} on this machine; known: ${known.map((a) => a.email).join(", ") || "none"}`);
    const now = new Date();
    const watch: MailWatch = {
      id: `mail-${randomBytes(4).toString("hex")}`,
      agentId: input.agentId,
      account: account.email,
      ...queryFor(input),
      label: input.label ?? null,
      once: input.once,
      createdAt: now.toISOString(),
      expiresAt: input.hours ? new Date(now.getTime() + input.hours * 60 * MINUTE).toISOString() : null,
      seen: [],
      matches: 0,
      lastMatch: null,
    };
    watch.seen = await search(account, searchFor(watch)); // already there: never delivered
    await saveWatch(watch);
    void this.tick().catch((e: Error) => console.error(`[mail] ${e.message}`));
    return watch;
  }

  async remove(id: string) {
    await removeWatch(id);
    void this.tick().catch((e: Error) => console.error(`[mail] ${e.message}`));
  }

  /** A week more, at most the 30 days a new listener can ask for. */
  async extend(id: string) {
    const watch = (await readWatches()).find((w) => w.id === id);
    if (!watch?.expiresAt) throw new Error(`no expiring mail listener ${id}`);
    const now = Date.now();
    const end = Math.min(Math.max(Date.parse(watch.expiresAt), now) + 7 * DAY, now + 30 * DAY);
    await saveWatch({ ...watch, expiresAt: new Date(end).toISOString() });
  }

  list = readWatches;

  /** Installs the listen-mail command and answers the requests it drops in the requests folder. */
  private async serveCli() {
    await mkdir(join(listenMailCli(), ".."), { recursive: true });
    await writeFile(listenMailCli(), LISTEN_MAIL_CLI);
    await chmod(listenMailCli(), 0o755);
    await mkdir(requestDir(), { recursive: true });
    this.requests = watchFs(requestDir(), () => void this.answerRequests());
    await this.answerRequests();
  }

  private answering = Promise.resolve();

  private answerRequests() {
    this.answering = this.answering.then(() => this.answerPending()).catch((e: Error) => console.error(`[mail] listen-mail: ${e.message}`));
    return this.answering;
  }

  private async answerPending() {
    for (const name of await readdir(requestDir()).catch(() => [] as string[])) {
      if (!/^\w+\.json$/.test(name) || name.endsWith(".result.json")) continue;
      const file = join(requestDir(), name);
      const claimed = `${file}.claimed`;
      if (!(await rename(file, claimed).then(() => true, () => false))) continue;
      const raw = await readFile(claimed, "utf8");
      await unlink(claimed);
      let result: { ok: boolean; text: string };
      try {
        const w = await this.add(requestSchema.parse(JSON.parse(raw)));
        result = { ok: true, text: `Listening on ${w.account} for ${describe(w)} (search: ${w.query}) until ${w.expiresAt ?? "stopped"}${w.once ? ", first match only" : ""}. Listener id: ${w.id}.` };
      } catch (e) {
        result = { ok: false, text: (e as Error).message };
      }
      await writeFile(file.replace(/\.json$/, ".result.json"), JSON.stringify(result));
    }
  }

  accounts = accounts;

  private async tick() {
    if (this.stopped) return;
    const now = Date.now();
    const watches = [];
    for (const w of await readWatches()) {
      if (w.expiresAt && Date.parse(w.expiresAt) < now) await removeWatch(w.id);
      else watches.push(w);
    }
    const wanted = new Set(watches.map((w) => w.account));
    for (const [email, process] of this.events) {
      if (!wanted.has(email)) {
        process.kill("SIGTERM");
        this.events.delete(email);
      }
    }
    for (const account of (await accounts()).filter((a) => wanted.has(a.email))) {
      if (account.subscription) {
        this.listen(account);
        if (account.topic && now - (this.lastRenew.get(account.email) ?? 0) > RENEW_EVERY) await this.renew(account);
      }
      const every = account.subscription ? CATCH_UP.events : CATCH_UP.poll;
      if (now - (this.lastCheck.get(account.email) ?? 0) >= every) await this.check(account);
    }
  }

  /** Gmail stops publishing after 7 days unless the watch is renewed. */
  private async renew(account: Account) {
    await gws(account, ["gmail", "users", "watch", "--params", '{"userId":"me"}', "--json", JSON.stringify({ topicName: account.topic })]);
    this.lastRenew.set(account.email, Date.now());
  }

  private listen(account: Account) {
    if (this.events.has(account.email)) return;
    const child = spawn("gws", ["gmail", "+watch", "--subscription", account.subscription!, "--msg-format", "minimal", "--poll-interval", "10"], {
      env: cliEnv(envFor(account)),
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.events.set(account.email, child);
    createInterface({ input: child.stdout! }).on("line", () => this.soon(account));
    createInterface({ input: child.stderr! }).on("line", (line) => {
      if (!line.startsWith("Using keyring")) console.error(`[mail ${account.email}] ${line}`);
    });
    child.on("exit", (code) => {
      if (this.events.get(account.email) !== child) return;
      this.events.delete(account.email);
      if (!this.stopped) console.error(`[mail ${account.email}] event stream exited (${code}); the next tick restarts it`);
    });
  }

  /** Several notifications arrive for one mail: check once they settle, and again later since Gmail search can lag the notification. */
  private soon(account: Account) {
    clearTimeout(this.pending.get(account.email));
    const check = () => void this.check(account).catch((e: Error) => console.error(`[mail ${account.email}] ${e.message}`));
    this.pending.set(
      account.email,
      setTimeout(() => {
        check();
        this.pending.set(account.email, setTimeout(check, 30_000));
      }, 3_000),
    );
  }

  private check(account: Account): Promise<void> {
    const running = this.checking.get(account.email);
    if (running) return running.then(() => this.check(account));
    const run = this.checkNow(account).finally(() => this.checking.delete(account.email));
    this.checking.set(account.email, run);
    return run;
  }

  private async checkNow(account: Account) {
    this.lastCheck.set(account.email, Date.now());
    for (const watch of (await readWatches()).filter((w) => w.account === account.email)) {
      const fresh = (await search(account, searchFor(watch))).filter((id) => !watch.seen.includes(id));
      if (!fresh.length) continue;
      const mails = (await Promise.all(fresh.map((id) => fetchMail(account, id)))).sort((a, b) => a.receivedAt - b.receivedAt);
      for (const mail of mails) {
        try {
          await deliver(watch, mail);
        } catch (error) {
          if (/not found|no agent/i.test((error as Error).message)) return void (await removeWatch(watch.id));
          throw error;
        }
        watch.matches += 1;
        watch.lastMatch = { at: new Date(mail.receivedAt).toISOString(), from: mail.from, subject: mail.subject };
        if (watch.once) break;
      }
      watch.seen = rememberSeen(watch.seen, fresh);
      if (watch.once) await removeWatch(watch.id);
      else if ((await readWatches()).some((w) => w.id === watch.id)) await saveWatch(watch); // not stopped meanwhile
    }
  }
}

export async function mailDrafts(listeners: MailListeners): Promise<Draft[]> {
  return (await listeners.list()).map((w) => {
    const sender = senderOfWatch(w);
    return {
      key: `mail:${w.id}`,
      kind: "mail",
      title: describe(w),
      tag: { sender: "Sender", inbox: "Inbox", filter: "Filter" }[w.scope],
      detail: w.lastMatch ? `last: ${w.lastMatch.subject || "(no subject)"} · ${w.lastMatch.from}` : w.account,
      avatar: avatarFor(sender),
      icon: GMAIL_LOGO,
      link: searchLink(w),
      paused: false,
      agentId: w.agentId,
      cwd: null,
      startedAt: w.createdAt,
      lastActivityAt: w.lastMatch?.at ?? null,
      body: null,
      facts: [
        ["Account", w.account],
        ["Search", w.query],
        ["Delivers", w.once ? "the first matching mail, then stops" : "every matching mail"],
        ["Matches", String(w.matches)],
        ...(w.lastMatch ? [["Last", `${w.lastMatch.subject} · ${w.lastMatch.from}`] as [string, string]] : []),
        ["Id", w.id],
      ],
      nextAt: null,
      expiresAt: w.expiresAt,
      canStop: true,
      canPause: false,
      canExtend: Boolean(w.expiresAt),
    };
  });
}
