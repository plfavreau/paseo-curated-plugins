import { z } from "zod";

export const mailWatchSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  account: z.string(),
  scope: z.enum(["sender", "inbox", "filter"]),
  /** Gmail search query, as typed in the Gmail search box. */
  query: z.string(),
  label: z.string().nullish(),
  once: z.boolean(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  /** Message ids already delivered or older than the watch. */
  seen: z.array(z.string()),
  matches: z.number().int(),
  lastMatch: z.object({ at: z.string(), from: z.string(), subject: z.string() }).nullish(),
});
export type MailWatch = z.infer<typeof mailWatchSchema>;

export type Mail = { id: string; threadId: string; from: string; subject: string; snippet: string; receivedAt: number };

export function queryFor({ from, query }: { from?: string | null; query?: string | null }): { scope: MailWatch["scope"]; query: string } {
  if (query?.trim()) return { scope: "filter", query: query.trim() };
  if (from?.trim()) return { scope: "sender", query: `from:(${from.trim()})` };
  return { scope: "inbox", query: "in:inbox" };
}

/** Gmail's `after:` takes seconds; a margin covers mails whose date is a little before the watch started. */
export function searchFor(watch: MailWatch): string {
  const since = Math.floor(Date.parse(watch.createdAt) / 1000) - 120;
  return `(${watch.query}) after:${since}`;
}

const PERSONAL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "proton.me",
  "protonmail.com",
]);

export function senderAddress(from: string): string | null {
  const match = from.match(/<([^>]+)>/) ?? from.match(/([^\s()<>]+@[^\s()<>]+)/);
  return match ? match[1].toLowerCase() : null;
}

/** The company's favicon for a work address; personal mailboxes get none. */
export function avatarFor(sender: string | null): string | null {
  const domain = sender?.split("@")[1];
  if (!domain || PERSONAL_DOMAINS.has(domain)) return null;
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;
}

export function senderOfWatch(watch: MailWatch): string | null {
  return watch.scope === "sender" ? senderAddress(watch.query.slice("from:(".length, -1)) : null;
}

export const gmailLink = (account: string, threadId: string) =>
  `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(account)}#all/${threadId}`;

export const searchLink = (watch: MailWatch) =>
  `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(watch.account)}#search/${encodeURIComponent(watch.query)}`;

export function describe(watch: MailWatch): string {
  if (watch.label) return watch.label;
  if (watch.scope === "sender") return watch.query.slice("from:(".length, -1);
  if (watch.scope === "inbox") return "Whole inbox";
  return watch.query;
}

export function messageFor(watch: MailWatch, mail: Mail): string {
  const what = watch.scope === "inbox" ? "the inbox" : `"${describe(watch)}"`;
  return [
    `New mail in ${watch.account} matching your mail listener on ${what} (listener ${watch.id}${watch.once ? ", now stopped" : ""}):`,
    "",
    `From: ${mail.from}`,
    `Subject: ${mail.subject || "(no subject)"}`,
    `Snippet: ${mail.snippet}`,
    "",
    `Open: ${gmailLink(watch.account, mail.threadId)}`,
  ].join("\n");
}

/** Keeps the list short: Gmail returns newest first, and older ids can no longer match a search after the watch started. */
export const rememberSeen = (seen: string[], ids: string[]) => [...new Set([...ids, ...seen])].slice(0, 200);
