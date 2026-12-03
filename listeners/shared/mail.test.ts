import assert from "node:assert/strict";
import { test } from "node:test";
import { avatarFor, type MailWatch, messageFor, queryFor, searchFor, senderAddress, senderOfWatch } from "./mail";

const watch = (over: Partial<MailWatch>): MailWatch => ({
  id: "mail-1",
  agentId: "a",
  account: "me@example.com",
  ...queryFor({}),
  label: null,
  once: false,
  createdAt: "2026-12-03T10:00:00.000Z",
  expiresAt: "2026-12-10T10:00:00.000Z",
  seen: [],
  matches: 0,
  lastMatch: null,
  ...over,
});

test("a sender, a custom search or the whole inbox become one Gmail search, limited to mail after the watch started", () => {
  assert.deepEqual(queryFor({ from: "jane@acme.com" }), { scope: "sender", query: "from:(jane@acme.com)" });
  assert.deepEqual(queryFor({ from: "jane@acme.com", query: "subject:invoice" }), { scope: "filter", query: "subject:invoice" });
  assert.equal(searchFor(watch({})), `(in:inbox) after:${Date.parse("2026-12-03T10:00:00Z") / 1000 - 120}`);
});

test("a work sender shows its company's icon, a personal mailbox none", () => {
  const w = watch(queryFor({ from: "Jane <Jane@Acme.com>" }));
  assert.equal(senderOfWatch(w), "jane@acme.com");
  assert.match(avatarFor("jane@acme.com")!, /domain=acme\.com/);
  assert.equal(avatarFor(senderAddress("Bob <bob@gmail.com>")), null);
});

test("the agent gets the sender, subject, snippet and a link, nothing else", () => {
  const text = messageFor(watch({ once: true }), { id: "m", threadId: "t1", from: "Jane <jane@acme.com>", subject: "Hi", snippet: "Hello there", receivedAt: 0 });
  assert.match(text, /From: Jane <jane@acme.com>\nSubject: Hi\nSnippet: Hello there/);
  assert.match(text, /now stopped/);
  assert.match(text, /authuser=me%40example\.com#all\/t1/);
});
