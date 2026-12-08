import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hasNamespace, readClaudeCredentials, writeClaudeCredentials } from "./claude-keychain";
import { DATA_DIR, OPENCODE_AUTH_PATH, claudeCodeUserAgent } from "./environment";
import { bindingWindow, nextRecovery, recommendAccount, toRecommendationAccount } from "./recommendation";
import { requireManagedProvider } from "./native-openai";

const STORE_PATH = join(DATA_DIR, "accounts.json");
const LOCK_PATH = join(DATA_DIR, "accounts.lock");
const ANTHROPIC_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const ANTHROPIC_TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
function anthropicHeaders() {
  return { "anthropic-beta": "oauth-2025-04-20", Accept: "application/json", "User-Agent": claudeCodeUserAgent() };
}

export type AccountProvider = "anthropic" | "openai";

export interface StoredAccount {
  id: string;
  provider: AccountProvider;
  email: string;
  access: string;
  refresh: string;
  expires: number;
  externalAccountId?: string;
  plan?: string;
  createdAt: string;
  updatedAt: string;
  usage?: unknown;
  usageFetchedAt?: string;
  usageError?: string;
  needsReauth?: string;
  /** The vendor refused this account for hitting its plan limit, until this time. */
  limitedUntil?: string;
  /** No process renews this login before this time, after the vendor throttled or refused a renewal. */
  refreshRetryAt?: string;
  refreshFailures?: number;
}

export interface AutoSwitchSettings {
  /** Move a conversation to the best other account when its account hits its plan limit or its login is refused. */
  onLimit: boolean;
  /** After moving a Claude Code conversation, tell it to carry on with the interrupted task. */
  continueAfter: boolean;
}

export const DEFAULT_AUTO_SWITCH: AutoSwitchSettings = { onLimit: true, continueAfter: true };

export interface Failover {
  owner: string;
  fromAccountId: string;
  toAccountId: string;
  /** Absent on records written before signed-out logins could move a conversation. */
  reason?: "limit" | "signed-out";
  limitedUntil: string | null;
  at: string;
  announced?: boolean;
}

export interface Store {
  version: 2;
  accounts: StoredAccount[];
  assignments: Record<string, string>;
  defaultAccountIds: Partial<Record<AccountProvider, string>>;
  preferredAccountIds?: Partial<Record<AccountProvider, string>>;
  preferredModelIds?: Partial<Record<AccountProvider, string>>;
  /** Manual overrides of a conversation's tier; absent means it is classified automatically. */
  sessionTiers?: Record<string, "careful" | "housekeeping">;
  balanceSettings?: BalanceSettings;
  claudeLaunches?: Record<string, string>;
  /** When ai-accounts took a provider's login over from OpenCode by removing its original auth plugin. */
  openCodeHandovers?: Partial<Record<AccountProvider, { plugin: string; config: string; at: string }>>;
  /** User removed the final broker account; do not reimport its independent native login. */
  dismissedNativeProviders?: AccountProvider[];
  autoSwitch?: AutoSwitchSettings;
  /** Recent automatic moves, kept so the Paseo side can note them in each conversation. */
  failovers?: Failover[];
}

export interface BalanceSettings {
  housekeepingToCodex: boolean;
  aiSort: boolean;
}

export const DEFAULT_BALANCE_SETTINGS: BalanceSettings = { housekeepingToCodex: false, aiSort: false };

const EMPTY_STORE: Store = { version: 2, accounts: [], assignments: {}, defaultAccountIds: {}, preferredAccountIds: {} };
const USAGE_TTL_MS = 120_000;
const REFRESH_MARGIN_MS = 5 * 60_000;
const USABLE_MARGIN_MS = 30_000;
const REFRESH_TIMEOUT_MS = 10_000;
const REFRESH_BACKOFF_MS = 30_000;
const MAX_REFRESH_BACKOFF_MS = 15 * 60_000;
const REJECTED_REFRESH_RETRY_MS = 60 * 60_000;
// Longer than a renewal can hold the lock, so concurrent OpenCode starts wait for it instead of failing.
const LOCK_WAIT_MS = 20_000;

let usageRefresh: Promise<void> | undefined;

async function acquireLock(): Promise<() => Promise<void>> {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  for (const deadline = Date.now() + LOCK_WAIT_MS; Date.now() < deadline; ) {
    try {
      await mkdir(LOCK_PATH, { mode: 0o700 });
      return () => rm(LOCK_PATH, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let age = 0;
      try {
        age = Date.now() - (await stat(LOCK_PATH)).mtimeMs;
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw statError;
      }
      if (age > 30_000) await rm(LOCK_PATH, { recursive: true, force: true });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error("AI account store is busy");
}

function migrateStore(value: unknown): Store {
  if (!value || typeof value !== "object") return structuredClone(EMPTY_STORE);
  const source = value as Record<string, unknown>;
  const accounts = Array.isArray(source.accounts)
    ? source.accounts.map((account) => ({ provider: "anthropic" as const, ...(account as Omit<StoredAccount, "provider">) }))
    : [];
  if (source.version === 2) return source as unknown as Store;
  const defaultAccountId = typeof source.defaultAccountId === "string" ? source.defaultAccountId : undefined;
  return {
    version: 2,
    accounts,
    assignments: (source.assignments as Record<string, string> | undefined) ?? {},
    defaultAccountIds: defaultAccountId ? { anthropic: defaultAccountId } : {},
  };
}

async function readStoreFile(): Promise<Store> {
  try {
    return migrateStore(JSON.parse(await readFile(STORE_PATH, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(EMPTY_STORE);
    throw error;
  }
}

async function writeStoreFile(store: Store): Promise<void> {
  const tempPath = `${STORE_PATH}.${process.pid}.${randomUUID()}.tmp`;
  const file = await open(tempPath, "wx", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(store, null, 2)}\n`);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(tempPath, STORE_PATH);
}

export async function withStore<T>(mutate: (store: Store) => Promise<T> | T): Promise<T> {
  const release = await acquireLock();
  try {
    const store = await readStoreFile();
    const result = await mutate(store);
    await writeStoreFile(store);
    return result;
  } finally {
    await release();
  }
}

export async function readStore(): Promise<Store> {
  await mkdir(dirname(STORE_PATH), { recursive: true, mode: 0o700 });
  return readStoreFile();
}

async function anthropicEmail(access: string): Promise<string> {
  const response = await fetch("https://api.anthropic.com/api/oauth/profile", {
    headers: { ...anthropicHeaders(), Authorization: `Bearer ${access}` },
  });
  if (!response.ok) throw new Error(`Claude profile request failed (${response.status})`);
  const body = (await response.json()) as { account?: { email?: string; email_address?: string } };
  const email = body.account?.email ?? body.account?.email_address;
  if (!email) throw new Error("Claude did not return an account email");
  return email;
}

type OpenCodeLogin = { type?: string; access?: string; refresh?: string; expires?: number; accountId?: string };

async function readOpenCodeAuth(): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(OPENCODE_AUTH_PATH, "utf8")) as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Could not read OpenCode accounts");
  }
}

async function openCodeLogin(provider: AccountProvider): Promise<(OpenCodeLogin & { access: string; refresh: string }) | undefined> {
  const credential = (await readOpenCodeAuth())?.[provider] as OpenCodeLogin | undefined;
  if (credential?.type !== "oauth" || !credential.access || !credential.refresh) return undefined;
  return credential as OpenCodeLogin & { access: string; refresh: string };
}

async function writeOpenCodeAuth(auth: Record<string, unknown>): Promise<void> {
  const tempPath = `${OPENCODE_AUTH_PATH}.${process.pid}.${randomUUID()}.tmp`;
  const file = await open(tempPath, "wx", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(auth, null, 2)}\n`);
  } finally {
    await file.close();
  }
  await rename(tempPath, OPENCODE_AUTH_PATH);
}

async function writeOpenCodeLogin(provider: AccountProvider, tokens: { access: string; refresh: string; expires: number; accountId?: string }): Promise<void> {
  const auth = (await readOpenCodeAuth()) ?? {};
  auth[provider] = { ...(auth[provider] as OpenCodeLogin | undefined), type: "oauth", ...tokens };
  await writeOpenCodeAuth(auth);
}

/** Imports OpenCode's existing logins so nobody signs in twice. Returns the providers it imported. */
export async function migrateOpenCodeAccounts(): Promise<AccountProvider[]> {
  const store = await readStore();
  const imported: AccountProvider[] = [];
  for (const provider of ["anthropic"] as const) {
    if (store.accounts.some((account) => account.provider === provider)) {
      continue;
    }
    const credential = await openCodeLogin(provider);
    if (!credential) continue;
    try {
      await saveAccount(provider, {
        access: credential.access,
        refresh: credential.refresh,
        expires: credential.expires ?? 0,
        externalAccountId: credential.accountId,
      });
      imported.push(provider);
    } catch (error) {
      console.error(`Could not import the current ${provider} account:`, error);
    }
  }
  return imported;
}

export async function saveAccount(
  provider: AccountProvider,
  credentials: { access: string; refresh: string; expires: number; email?: string; externalAccountId?: string; plan?: string },
): Promise<StoredAccount> {
  requireManagedProvider(provider);
  const email = credentials.email ?? await anthropicEmail(credentials.access);
  if (!email) throw new Error("The account login did not include an email address");
  const externalAccountId = credentials.externalAccountId;
  const plan = credentials.plan;
  return withStore(async (store) => {
    const account = await saveAccountInStore(store, provider, { ...credentials, email, externalAccountId, plan });
    if (store.dismissedNativeProviders) {
      store.dismissedNativeProviders = store.dismissedNativeProviders.filter((dismissed) => dismissed !== provider);
      if (store.dismissedNativeProviders.length === 0) delete store.dismissedNativeProviders;
    }
    return account;
  });
}

async function saveAccountInStore(store: Store, provider: AccountProvider, credentials: Parameters<typeof saveAccount>[1] & { email: string }): Promise<StoredAccount> {
  const { email, externalAccountId, plan } = credentials;
  const now = new Date().toISOString();
  const existing = store.accounts.find(
    (account) => account.provider === provider && account.email.toLowerCase() === email.toLowerCase() && (!externalAccountId || account.externalAccountId === externalAccountId),
  );
  const account: StoredAccount = existing ?? {
    id: randomUUID(),
    provider,
    email,
    access: credentials.access,
    refresh: credentials.refresh,
    expires: credentials.expires,
    createdAt: now,
    updatedAt: now,
  };
  Object.assign(account, credentials, { provider, email, externalAccountId, plan, updatedAt: now });
  clearRefreshFailure(account);
  if (!existing) store.accounts.push(account);
  store.defaultAccountIds[provider] ??= account.id;
  if (provider === "anthropic" && (await hasNamespace(account.id))) await writeClaudeCredentials(account);
  return account;
}

export type OwnerKeys = string | string[] | undefined;

export function assignmentKey(provider: AccountProvider, owner: string): string {
  return `${provider}:${owner}`;
}

function ownerChain(keys: OwnerKeys): string[] {
  const chain = typeof keys === "string" ? [keys] : (keys ?? []);
  return chain.filter((key) => key.length > 0);
}

function assignedAccount(store: Store, provider: AccountProvider, keys: OwnerKeys): StoredAccount | undefined {
  const matching = (id: string | undefined) => store.accounts.find((account) => account.id === id && account.provider === provider);
  for (const owner of ownerChain(keys)) {
    const scoped = matching(store.assignments[assignmentKey(provider, owner)]);
    if (scoped) return scoped;
    const legacy = matching(store.assignments[owner]);
    if (legacy) return legacy;
  }
  return undefined;
}

export function resolveAccount(store: Store, provider: AccountProvider, keys?: OwnerKeys): StoredAccount | undefined {
  if (provider === "openai") return undefined;
  const explicit = assignedAccount(store, provider, keys);
  if (explicit) return explicit;
  const candidates = store.accounts.filter((account) => account.provider === provider);
  if (candidates.length <= 1) return candidates[0];
  const byId = (id: string | undefined) => candidates.find((account) => account.id === id);
  // A forced account outranks the recommendation on purpose, until it is at its limit.
  const forced = byId(store.preferredAccountIds?.[provider]);
  if (forced && !bindingWindow(toRecommendationAccount(forced))) return forced;
  const ranked = candidates.map(toRecommendationAccount);
  const healthy = byId(recommendAccount(ranked)?.id);
  if (healthy) return healthy;
  const recovering = byId(nextRecovery(ranked)?.account.id);
  if (recovering) return recovering;
  return byId(store.defaultAccountIds[provider]) ?? candidates[0];
}

export async function setPreferredAccount(provider: AccountProvider, accountId: string | null): Promise<void> {
  requireManagedProvider(provider);
  await withStore((store) => {
    const preferred = (store.preferredAccountIds ??= {});
    if (accountId) preferred[provider] = accountId;
    else delete preferred[provider];
  });
}

export async function setPreferredModel(provider: AccountProvider, modelId: string): Promise<void> {
  await withStore((store) => {
    (store.preferredModelIds ??= {})[provider] = modelId;
  });
}

export async function getAutoSwitch(): Promise<AutoSwitchSettings> {
  return { ...DEFAULT_AUTO_SWITCH, ...(await readStore()).autoSwitch };
}

export async function setAutoSwitch(changes: Partial<AutoSwitchSettings>): Promise<AutoSwitchSettings> {
  return withStore((store) => (store.autoSwitch = { ...DEFAULT_AUTO_SWITCH, ...store.autoSwitch, ...changes }));
}

const MAX_FAILOVERS_KEPT = 100;

/**
 * Records that `limitedId` is refused until `limitedUntil`, then re-pins the owner chain from it to
 * the best usable account. Returns that account, or undefined when auto-switch is off or none is left.
 */
export async function failOver(provider: AccountProvider, keys: OwnerKeys, limitedId: string, limitedUntil: string): Promise<StoredAccount | undefined> {
  requireManagedProvider(provider);
  return withStore((store) => {
    const limited = store.accounts.find((account) => account.id === limitedId);
    if (limited) limited.limitedUntil = limitedUntil;
    return moveOwners(store, provider, keys, limitedId, { reason: "limit", limitedUntil });
  });
}

/**
 * Re-pins the owner chain from a login the vendor refused to renew to the best usable account, so the
 * conversation carries on instead of failing on every turn until someone signs in again. Returns that
 * account, or undefined when auto-switch is off or no other account is usable.
 */
export async function replaceSignedOut(provider: AccountProvider, keys: OwnerKeys, signedOutId: string): Promise<StoredAccount | undefined> {
  requireManagedProvider(provider);
  return withStore((store) => moveOwners(store, provider, keys, signedOutId, { reason: "signed-out", limitedUntil: null }));
}

function moveOwners(store: Store, provider: AccountProvider, keys: OwnerKeys, fromId: string, why: Pick<Failover, "reason" | "limitedUntil">): StoredAccount | undefined {
  if (!{ ...DEFAULT_AUTO_SWITCH, ...store.autoSwitch }.onLimit) return undefined;
  const candidates = store.accounts.filter((account) => account.provider === provider && account.id !== fromId && !account.needsReauth);
  const best = recommendAccount(candidates.map(toRecommendationAccount));
  const target = candidates.find((account) => account.id === best?.id);
  if (!target) return undefined;
  const chain = ownerChain(keys);
  const pinnedToFrom = chain.filter((owner) => store.assignments[assignmentKey(provider, owner)] === fromId || store.assignments[owner] === fromId);
  const owners = pinnedToFrom.length ? pinnedToFrom : chain.slice(0, 1);
  const at = new Date().toISOString();
  for (const owner of owners) store.assignments[assignmentKey(provider, owner)] = target.id;
  store.failovers = [...(store.failovers ?? []), ...owners.map((owner) => ({ owner, fromAccountId: fromId, toAccountId: target.id, ...why, at }))].slice(-MAX_FAILOVERS_KEPT);
  return target;
}

async function pinAccount(provider: AccountProvider, owner: string, accountId: string): Promise<StoredAccount | undefined> {
  return withStore((store) => {
    const existing = assignedAccount(store, provider, owner);
    if (existing) return existing;
    const account = store.accounts.find((candidate) => candidate.id === accountId && candidate.provider === provider);
    if (account) store.assignments[assignmentKey(provider, owner)] = account.id;
    return account;
  });
}

export function usageIsStale(account: StoredAccount, now = Date.now()): boolean {
  return !account.usageFetchedAt || now - Date.parse(account.usageFetchedAt) >= USAGE_TTL_MS;
}

export async function refreshStaleUsage(accounts: StoredAccount[]): Promise<void> {
  const staleIds = accounts.filter((account) => account.provider === "anthropic" && usageIsStale(account)).map((account) => account.id);
  if (staleIds.length === 0) return;
  usageRefresh ??= Promise.all(staleIds.map(refreshUsage))
    .then(() => undefined)
    .finally(() => {
      usageRefresh = undefined;
    });
  await usageRefresh;
}

export async function selectedAccount(provider: AccountProvider, keys?: OwnerKeys): Promise<StoredAccount | undefined> {
  requireManagedProvider(provider);
  let store = await readStore();
  const candidates = store.accounts.filter((account) => account.provider === provider);
  if (candidates.length <= 1) return candidates[0];
  const explicit = assignedAccount(store, provider, keys);
  if (explicit) return explicit;
  // Usage only ranks the accounts; failing to read it must not fail the session.
  await refreshStaleUsage(candidates).catch((error) => console.error("Could not refresh AI account usage:", error));
  store = await readStore();
  const resolved = resolveAccount(store, provider, keys);
  const owner = ownerChain(keys)[0];
  return resolved && owner ? await pinAccount(provider, owner, resolved.id) : resolved;
}

/**
 * Claude Code rotates the refresh token when it renews inside its own keychain namespace, which would
 * strand our copy. Adopting its newer credentials before we renew keeps a single live token per account.
 */
export async function adoptClaudeRotation(account: StoredAccount): Promise<boolean> {
  if (account.provider !== "anthropic") return false;
  const external = await readClaudeCredentials(account.id);
  if (!external || external.expires <= account.expires) return false;
  account.access = external.access;
  account.refresh = external.refresh;
  account.expires = external.expires;
  account.updatedAt = new Date().toISOString();
  clearRefreshFailure(account);
  return true;
}

type TokenResponse = { access_token: string; refresh_token?: string; expires_in: number };

function requestRefresh(provider: AccountProvider, refresh: string): Promise<Response> {
  requireManagedProvider(provider);
  return fetch(ANTHROPIC_TOKEN_URL, {
    method: "POST",
    // An explicit user agent: inside OpenCode the default one is refused with a 429 that never ends.
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": claudeCodeUserAgent() },
    body: JSON.stringify({ grant_type: "refresh_token", refresh_token: refresh, client_id: ANTHROPIC_CLIENT_ID }),
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  });
}

/** A rate limit (429) or request timeout (408) says nothing about the token; other 4xx mean it is dead. */
function tokenRejected(status: number): boolean {
  return status >= 400 && status < 500 && status !== 429 && status !== 408;
}

async function loginEmail(provider: AccountProvider, access: string): Promise<string | undefined> {
  requireManagedProvider(provider);
  return anthropicEmail(access).catch(() => undefined);
}

/**
 * An OpenCode session started before ai-accounts took over may still run the original auth plugin,
 * which rotates OpenCode's copy of the login and strands ours. If that copy is a different token for
 * this same account, renewing with it recovers the account without a new sign-in.
 */
async function adoptOpenCodeRotation(account: StoredAccount): Promise<boolean> {
  try {
    const copy = await openCodeLogin(account.provider);
    if (!copy || copy.refresh === account.refresh) return false;
    const response = await requestRefresh(account.provider, copy.refresh);
    if (!response.ok) return false;
    const candidate = structuredClone(account);
    candidate.refresh = copy.refresh;
    applyTokens(candidate, (await response.json()) as TokenResponse);
    const email = await loginEmail(account.provider, candidate.access);
    if (email?.toLowerCase() !== account.email.toLowerCase()) {
      // It was another login, and renewing just rotated it, so hand OpenCode the new token.
      await writeOpenCodeLogin(account.provider, candidate);
      return false;
    }
    Object.assign(account, candidate);
    // Object.assign cannot remove the failure keys the candidate dropped.
    clearRefreshFailure(account);
    return true;
  } catch {
    // The caller records the recovery outcome without exposing vendor errors or credentials.
    return false;
  }
}

function retryAfterMs(response: Response): number {
  const header = response.headers.get("retry-after");
  if (!header) return 0;
  const now = Date.now();
  const seconds = Number(header);
  const at = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(header);
  // Invalid or unrepresentable dates are ignored; the normal backoff still applies.
  return Number.isFinite(new Date(at).getTime()) ? Math.max(0, at - now) : 0;
}

/** Persisted in the shared store, so every OpenCode process on the host waits out the same backoff. */
function deferRefresh(account: StoredAccount, minimumMs: number): void {
  const failures = (account.refreshFailures ?? 0) + 1;
  const backoff = Math.min(REFRESH_BACKOFF_MS * 2 ** (failures - 1), MAX_REFRESH_BACKOFF_MS);
  const jittered = backoff * (0.5 + Math.random() / 2);
  account.refreshFailures = failures;
  // Recovery can take time after Retry-After was parsed: keep the final deadline representable.
  account.refreshRetryAt = new Date(Math.min(8.64e15, Date.now() + Math.max(minimumMs, jittered))).toISOString();
}

function clearRefreshFailure(account: StoredAccount): void {
  delete account.needsReauth;
  delete account.refreshRetryAt;
  delete account.refreshFailures;
}

function logRefreshFailure(account: StoredAccount, details: {
  classification: "timeout" | "transport" | "http" | "rejected";
  status?: number;
  retryAfterMs?: number;
  recovery: "not-attempted" | "recovered" | "not-recovered";
  outcome: "backoff" | "reauth" | "recovered";
}): void {
  console.error("[ai-accounts] OAuth refresh failed", { provider: account.provider, accountId: account.id, ...details });
}

/**
 * Never throws for a vendor refusal: the outcome is recorded on the account, which `withStore` only
 * persists when the mutation returns, so the next process sees the backoff instead of retrying.
 */
async function refreshCredentials(account: StoredAccount): Promise<void> {
  requireManagedProvider(account.provider);
  if (await adoptClaudeRotation(account)) return;
  if (account.refreshRetryAt && Date.parse(account.refreshRetryAt) > Date.now()) return;
  let response: Response;
  try {
    response = await requestRefresh(account.provider, account.refresh);
  } catch (error) {
    deferRefresh(account, 0);
    logRefreshFailure(account, { classification: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "transport", recovery: "not-attempted", outcome: "backoff" });
    return;
  }
  if (response.ok) applyTokens(account, (await response.json()) as TokenResponse);
  else if (!tokenRejected(response.status)) {
    await response.body?.cancel().catch(() => undefined);
    const delay = retryAfterMs(response);
    deferRefresh(account, delay);
    logRefreshFailure(account, { classification: "http", status: response.status, retryAfterMs: delay, recovery: "not-attempted", outcome: "backoff" });
    return;
  } else {
    await response.body?.cancel().catch(() => undefined);
    const delay = retryAfterMs(response);
    if (!(await adoptOpenCodeRotation(account))) {
      account.needsReauth = new Date().toISOString();
      deferRefresh(account, REJECTED_REFRESH_RETRY_MS);
      logRefreshFailure(account, { classification: "rejected", status: response.status, retryAfterMs: delay, recovery: "not-recovered", outcome: "reauth" });
      return;
    }
    logRefreshFailure(account, { classification: "rejected", status: response.status, retryAfterMs: delay, recovery: "recovered", outcome: "recovered" });
  }
  // The vendor already rotated the refresh token: failing to mirror it must not lose the new one.
  if (account.provider === "anthropic" && (await hasNamespace(account.id)))
    await writeClaudeCredentials(account).catch((error) => console.error("[ai-accounts] could not mirror Claude credentials", error));
}

function usableOrThrow(account: StoredAccount | undefined): StoredAccount | undefined {
  if (!account || account.expires > Date.now() + USABLE_MARGIN_MS) return account;
  if (account.needsReauth) throw new Error(`Claude refused the login of ${account.email}: sign in again in AI accounts`);
  throw new Error(`Claude token refresh for ${account.email} is backing off until ${account.refreshRetryAt ?? "later"}`);
}

function applyTokens(account: StoredAccount, body: TokenResponse): void {
  account.access = body.access_token;
  account.refresh = body.refresh_token ?? account.refresh;
  account.expires = Date.now() + body.expires_in * 1000;
  account.updatedAt = new Date().toISOString();
  clearRefreshFailure(account);
}

/**
 * Bypasses the `expires` freshness gate entirely. Call this only when something outside the
 * locally recorded expiry already proved the token is dead -- a live 401 from the vendor, or a
 * failed usage probe -- because local `expires` can be optimistic (server-side revocation, a
 * plan change, clock skew) and `ensureFreshAccount` would otherwise never refresh in that case.
 */
export async function forceRefreshAccount(provider: AccountProvider, keys?: OwnerKeys): Promise<StoredAccount | undefined> {
  requireManagedProvider(provider);
  return withStore(async (store) => {
    const account = resolveAccount(store, provider, keys);
    if (!account) return account;
    // Another concurrent request may have just forced the same refresh moments ago; don't
    // rotate the vendor's refresh token again for nothing (OpenAI rotates it on every use).
    const justRefreshed = Date.now() - Date.parse(account.updatedAt) < 5_000;
    if (justRefreshed && account.expires > Date.now() + 60_000) return account;
    await refreshCredentials(account);
    return account;
  });
}

export async function ensureFreshAccount(provider: AccountProvider, keys?: OwnerKeys): Promise<StoredAccount | undefined> {
  requireManagedProvider(provider);
  let account = await renewIfDue(await selectedAccount(provider, keys));
  // Each pass marks one more login signed out or ends on a usable one, so this stops by itself.
  for (const tried = new Set<string>(); account && isSignedOut(account) && !tried.has(account.id); ) {
    tried.add(account.id);
    const replacement = await replaceSignedOut(provider, keys, account.id);
    if (!replacement) break;
    account = await renewIfDue(replacement);
  }
  return usableOrThrow(account);
}

async function renewIfDue(selected: StoredAccount | undefined): Promise<StoredAccount | undefined> {
  if (!selected || selected.expires > Date.now() + REFRESH_MARGIN_MS) return selected;
  return withStore(async (store) => {
    const account = store.accounts.find((candidate) => candidate.id === selected.id);
    if (!account || account.expires > Date.now() + REFRESH_MARGIN_MS) return account;
    await refreshCredentials(account);
    return account;
  });
}

function isSignedOut(account: StoredAccount): boolean {
  return Boolean(account.needsReauth) && account.expires <= Date.now() + USABLE_MARGIN_MS;
}

export async function refreshUsage(accountId: string): Promise<void> {
  // Legacy OpenAI records are archival only, including direct callers of this helper.
  if ((await readStore()).accounts.find((account) => account.id === accountId)?.provider === "openai") return;
  const account = await withStore(async (store) => {
    const found = store.accounts.find((candidate) => candidate.id === accountId);
    if (!found) throw new Error("AI account not found");
    if (found.expires <= Date.now() + REFRESH_MARGIN_MS) await refreshCredentials(found);
    if (found.expires <= Date.now() + USABLE_MARGIN_MS) {
      found.usageFetchedAt = new Date().toISOString();
      found.usageError = found.needsReauth ? "Sign in again" : "Token refresh is backing off";
      return undefined;
    }
    return { id: found.id, access: found.access, updatedAt: found.updatedAt };
  });
  if (!account) return;
  // Usage fetches outlive the store lock: only apply results to the credential that was probed.
  const matchesProbe = (candidate: StoredAccount) => candidate.id === account.id && candidate.access === account.access && candidate.updatedAt === account.updatedAt;
  try {
    const response = await fetch(
      // `cedar_ember` adds the banked limit resets, as Claude Code's /limit-reset reads them.
      "https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1",
      {
        headers:
          { ...anthropicHeaders(), Authorization: `Bearer ${account.access}` },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!response.ok) {
      const authExpired = response.status === 401;
      await withStore((store) => {
        const found = store.accounts.find(matchesProbe);
        if (found) {
          found.usageFetchedAt = new Date().toISOString();
          found.usageError = `Usage request failed (${response.status})`;
          // A 401 here means the vendor already rejected this exact token: our locally
          // recorded `expires` is optimistic, so clamp it to force a real refresh on the
          // next request instead of silently repeating the same dead token forever.
          if (authExpired) found.expires = 0;
        }
      });
      return;
    }
    const usage = await response.json();
    await withStore((store) => {
      const found = store.accounts.find(matchesProbe);
      if (found) {
        found.usage = usage;
        found.usageFetchedAt = new Date().toISOString();
        delete found.usageError;
        // The vendor just accepted this exact token, so a leftover re-login flag is stale.
        delete found.needsReauth;
      }
    });
  } catch (error) {
    await withStore((store) => {
      const found = store.accounts.find(matchesProbe);
      if (found) {
        found.usageFetchedAt = new Date().toISOString();
        found.usageError = error instanceof Error ? error.message : String(error);
      }
    });
  }
}

export type ClaudeResetResult = { result: "reset" | "already_used" | "not_limited" | "cooldown" | "ineligible" | "unavailable"; reason: string | null; resetsLeft: number | null };

/** Spends one banked Claude limit reset of `grantId`, as Claude Code's /limit-reset does. It cannot be undone. */
export async function redeemClaudeReset({ accountId, grantId }: { accountId: string; grantId: string }): Promise<ClaudeResetResult> {
  if (!/^[a-z0-9_-]{1,40}$/.test(grantId)) throw new Error("Unknown reset");
  const access = await withStore(async (store) => {
    const found = store.accounts.find((candidate) => candidate.id === accountId && candidate.provider === "anthropic");
    if (!found) throw new Error("AI account not found");
    if (found.expires <= Date.now() + REFRESH_MARGIN_MS) await refreshCredentials(found);
    if (found.expires <= Date.now() + USABLE_MARGIN_MS) throw new Error(found.needsReauth ? "Sign in again first." : "The sign-in could not be renewed, try again shortly.");
    return found.access;
  });
  const headers = { ...anthropicHeaders(), Authorization: `Bearer ${access}` };
  const profile = await fetch("https://api.anthropic.com/api/oauth/profile", { headers, signal: AbortSignal.timeout(8_000) });
  if (!profile.ok) throw new Error(`Claude profile request failed (${profile.status})`);
  const organization = ((await profile.json()) as { organization?: { uuid?: string } }).organization?.uuid;
  if (!organization) throw new Error("Claude did not return the account's organization");
  const response = await fetch(`https://api.anthropic.com/api/organizations/${organization}/reset_rate_limits`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ program: "cedar_ember", grant_id: grantId, request_id: randomUUID() }),
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`Claude refused the reset (${response.status}).`);
  const body = (await response.json()) as { result?: string; reason?: string | null; resets_left?: number | null };
  const results: ClaudeResetResult["result"][] = ["reset", "already_used", "not_limited", "cooldown", "ineligible", "unavailable"];
  const result = results.find((candidate) => candidate === body.result) ?? "unavailable";
  await refreshUsage(accountId);
  return { result, reason: body.reason ?? null, resetsLeft: typeof body.resets_left === "number" ? body.resets_left : null };
}
