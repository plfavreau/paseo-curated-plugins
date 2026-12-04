import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { describe } from "../shared/mail";
import { listenMailCli, type MailListeners } from "./mail";

export function mailTools(mail: MailListeners) {
  return [
    defineAgentTool({
      name: "listen_mail",
      title: "Listen for mail",
      description:
        "Wake this conversation when a matching mail reaches the user's Gmail. Give `from` (an address or name) to wait for a sender, `query` (Gmail search syntax) for anything else, or neither for the whole inbox. Each match arrives as a message with the sender, subject and snippet, after your current turn. Mails already received are ignored.",
      input: z.object({
        from: z.string().optional().describe("Sender address or name, e.g. jane@acme.com"),
        query: z.string().optional().describe('Gmail search, e.g. "subject:invoice has:attachment"'),
        account: z.string().optional().describe("Gmail address to listen on; default the first account of this machine"),
        label: z.string().optional().describe("Short name shown in the Listeners overlay"),
        once: z.boolean().default(false).describe("Stop after the first matching mail (e.g. a verification code)"),
        hours: z.number().min(0).max(24 * 30).default(24 * 7).describe("Stop listening after this many hours; 0 listens until stopped"),
      }),
      async execute(input, { agent }) {
        const watch = await mail.add({ ...input, agentId: agent.id });
        return {
          text: `Listening on ${watch.account} for ${describe(watch)} (search: ${watch.query}) until ${watch.expiresAt ?? "stopped"}${watch.once ? ", first match only" : ""}. Listener id: ${watch.id}.`,
        };
      },
    }),
    defineAgentTool({
      name: "list_mail_listeners",
      description: "List this machine's Gmail accounts and the mail listeners of this conversation.",
      input: z.object({}),
      async execute(_input, { agent }) {
        const [accounts, watches] = await Promise.all([mail.accounts(), mail.list()]);
        const mine = watches.filter((w) => w.agentId === agent.id);
        return { structuredContent: { accounts: accounts.map((a) => a.email), listeners: mine }, text: JSON.stringify({ accounts: accounts.map((a) => a.email), listeners: mine.map((w) => ({ id: w.id, account: w.account, query: w.query, once: w.once, expiresAt: w.expiresAt, matches: w.matches })) }, null, 2) };
      },
    }),
    defineAgentTool({
      name: "stop_mail_listener",
      description: "Stop a mail listener by its id.",
      input: z.object({ id: z.string() }),
      async execute({ id }) {
        await mail.remove(id);
        return { text: `Stopped ${id}.` };
      },
    }),
  ];
}

export const listenMailInstructions = () =>
  `To be woken when a mail reaches the user's Gmail, run \`${listenMailCli()} --from <address>\` (or \`--query "<gmail search>"\`, none for the whole inbox; \`--once\` to stop after the first, \`--hours N\`, \`--account <email>\`). Each match arrives in this conversation as a message with the sender, subject and snippet. \`--list\` shows this conversation's mail listeners, \`--stop <id>\` stops one.`;
