import type { PluginServerContext } from "@getpaseo/plugin/server";
import { answer, cliPath, installCli, onChange, pending } from "./server/store";
import { answerSecret, pendingSecrets } from "./shared/contracts";

const instructions = () =>
  `When you need a secret from the user (API key, token, password), never ask them to paste it in chat, open a shell or edit a file. Run \`${cliPath()} request NAME --why "<what it is for>" [--url <page where they get it>]\`, then end your turn: a hidden field appears in this conversation and a message wakes you once it is filled. You only ever get the name: \`${cliPath()} run NAME -- cmd\` (environment variable), \`pipe NAME -- cmd\` (stdin), \`put NAME file.env\`, \`fill file\` ({{secret:NAME}} placeholders). \`--help\` has the details. Never read or print the stored value.`;

export default function contribute(server: PluginServerContext) {
  const listeners = new Set<() => void>();
  let known: Set<string> | null = null;

  const changed = async () => {
    for (const l of listeners) l();
    const now = await pending();
    const fresh = now.filter((r) => known && !known.has(r.id));
    known = new Set(now.map((r) => r.id));
    for (const r of fresh)
      await server.notifications.send({
        title: `${r.name} needed`,
        body: r.why,
        key: `secret:${r.id}`,
        open: { type: "agent", agentId: r.agentId },
      });
  };
  const report = (e: unknown) => console.error("[secret-input]", (e as Error).message);
  const stop = onChange(() => void changed().catch(report));
  void installCli().then(changed).catch(report);

  server.handle(pendingSecrets, async ({ agentId }, { paseo, push }) => {
    await paseo.agents.ref(agentId).refresh(); // refused when the caller cannot see this agent
    const send = () =>
      void pending()
        .then((all) => push({ requests: all.filter((r) => r.agentId === agentId).map(({ agentId: _, ...r }) => r) }))
        .catch(report);
    listeners.add(send);
    send();
    return () => void listeners.delete(send);
  });

  server.handle(answerSecret, async ({ agentId, id, value }, { paseo }) => {
    if (!(await pending()).some((r) => r.id === id && r.agentId === agentId)) return { error: "This request is no longer open." };
    const agent = paseo.agents.ref(agentId);
    await agent.refresh();
    const r = await answer(id, value);
    if (!r.ok) return { error: r.error ?? "The secret could not be saved." };
    if (r.message) await agent.send(r.message, { activeTurnBehavior: "queue" });
    return { error: null };
  });

  server.addHook("agent.open.before", async ({ request }) =>
    request.capabilities?.appendSystemPrompt === false
      ? undefined
      : { ...request, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), instructions()] },
  );

  return stop;
}
