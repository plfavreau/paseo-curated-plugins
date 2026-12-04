/** `@[title](wks_…)` or, on another host, `@[title · host](wks_…@srv_…)`: readable in the prompt, exact for the agent, and turned into a chip in the chat. */
export const MENTION = /@\[([^\]\n]{1,120})\]\((wks_[A-Za-z0-9]+)(?:@(srv_[A-Za-z0-9_-]+))?\)/g;

export const mentionToken = (title: string, workspaceId: string, serverId: string | null) =>
  `@[${title.replace(/[[\]\n]/g, " ").trim()}](${workspaceId}${serverId ? `@${serverId}` : ""})`;
