import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SecretCards } from "./client/secret-card";

export default function contribute(client: PluginClientContext) {
  if (!client.addChatFooterItem) return () => {};
  return client.addChatFooterItem({ id: "secrets", Component: SecretCards });
}
