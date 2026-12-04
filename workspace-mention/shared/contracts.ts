import { defineAttachmentSource, defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const mentionSchema = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  url: z.string().url(),
  text: z.string(),
  resourceType: z.string(),
});
export type Mention = z.infer<typeof mentionSchema>;

export const searchRpc = defineRpc({
  name: "workspace-mention.search",
  input: z.object({ query: z.string() }),
  output: z.object({ items: z.array(mentionSchema) }),
});

export const getRpc = defineRpc({
  name: "workspace-mention.get",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ item: mentionSchema.nullable() }),
});

export const hostsRpc = defineRpc({
  name: "workspace-mention.hosts",
  input: z.object({}),
  output: z.object({ self: z.string().nullable(), labels: z.record(z.string(), z.string()) }),
});

export const workspaces = defineAttachmentSource({
  id: "workspace-mention",
  title: "Workspace",
  icon: "AtSign",
  pickerTitle: "Mention a workspace",
  searchPlaceholder: "Search workspaces",
  search: searchRpc,
});
