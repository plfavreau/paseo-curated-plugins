import type { PluginClientContext } from "@getpaseo/plugin/client";
import { installWeb } from "./client/web";
import { workspaces } from "./shared/contracts";

export default function contribute(client: PluginClientContext) {
  const removeSource = client.addAttachmentSource(workspaces);
  const removeWeb = installWeb(client);
  return () => {
    removeWeb();
    removeSource();
  };
}
