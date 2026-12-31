import { type PluginChatFooterItemProps, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { answerSecret, pendingSecrets, type SecretRequest } from "../shared/contracts";

export function SecretCards({ agentId, theme }: PluginChatFooterItemProps) {
  const [requests, setRequests] = useState<SecretRequest[]>([]);
  useSubscription(pendingSecrets, { agentId }, (event) => setRequests(event.requests));
  if (!requests.length) return null;
  return (
    <View style={{ gap: 8, marginTop: 12 }}>
      {requests.map((r) => (
        <SecretCard key={r.id} request={r} agentId={agentId} theme={theme} />
      ))}
    </View>
  );
}

function SecretCard({ request: r, agentId, theme }: { request: SecretRequest; agentId: string; theme: PluginChatFooterItemProps["theme"] }) {
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const send = useRpc(answerSecret);
  const answer = useMutation({
    mutationFn: async (v: string | null) => {
      const { error } = await send({ agentId, id: r.id, value: v });
      if (error) throw new Error(error);
      setValue("");
    },
    gcTime: 0, // the mutation cache holds the variables: drop them at once
  });
  const c = theme.colors;
  const base = theme.fontSize?.base ?? 14;
  const small = theme.fontSize?.sm ?? 12;
  const ready = value.trim() !== "" && !answer.isPending;
  const lines = value ? value.trim().split("\n").length : 0;
  return (
    <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 12, backgroundColor: c.surface1, padding: 14, gap: 10, maxWidth: 560 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="KeyRound" size={16} color={c.foregroundMuted} />
        <Text selectable style={{ color: c.foreground, fontSize: base, fontWeight: "600", flexShrink: 1 }}>
          {r.name}
        </Text>
        {r.replaces ? <Text style={{ color: c.foregroundMuted, fontSize: small }}>new value</Text> : null}
      </View>
      {r.why ? <Text style={{ color: c.foregroundMuted, fontSize: base, lineHeight: base * 1.45 }}>{r.why}</Text> : null}
      {r.url ? (
        <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(r.url!)}>
          <Text numberOfLines={1} style={{ color: c.accent, fontSize: small }}>
            {r.url.replace(/^https:\/\//, "")}
          </Text>
        </Pressable>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: r.multiline ? "flex-start" : "center", gap: 8 }}>
        <View
          style={{ flex: 1, flexDirection: "row", alignItems: r.multiline ? "flex-start" : "center", borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface0 }}
        >
          <TextInput
            value={value}
            onChangeText={setValue}
            onSubmitEditing={r.multiline ? undefined : () => ready && answer.mutate(value)}
            secureTextEntry={!shown && !r.multiline}
            multiline={r.multiline}
            editable={!answer.isPending}
            placeholder={r.multiline ? "Paste the whole text" : "Paste or type it"}
            placeholderTextColor={c.foregroundMuted}
            accessibilityLabel={`Value of ${r.name}`}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            spellCheck={false}
            style={{
              flex: 1,
              minWidth: 0,
              height: r.multiline ? 96 : 40,
              paddingHorizontal: 12,
              paddingVertical: r.multiline ? 10 : 0,
              // several lines cannot use the system's hidden field: the text is drawn invisible instead
              color: r.multiline && !shown && value ? "transparent" : c.foreground,
              fontSize: base,
            }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={shown ? "Hide the value" : "Show the value"}
            onPress={() => setShown((x) => !x)}
            hitSlop={6}
            style={{ padding: 10 }}
          >
            <Icon name={shown ? "EyeOff" : "Eye"} size={18} color={c.foregroundMuted} />
          </Pressable>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Send ${r.name}`}
          disabled={!ready}
          onPress={() => answer.mutate(value)}
          style={{ height: 40, paddingHorizontal: 16, borderRadius: 8, justifyContent: "center", backgroundColor: c.accent, opacity: ready ? 1 : 0.45 }}
        >
          <Text style={{ color: c.accentForeground, fontSize: base, fontWeight: "600" }}>{answer.isPending ? "Sending" : "Send"}</Text>
        </Pressable>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Text style={{ flex: 1, color: answer.error ? c.statusDanger : c.foregroundMuted, fontSize: small }}>
          {answer.error ? answer.error.message : r.multiline && lines > 1 ? `${lines} lines` : "The agent gets the name, not the value."}
        </Text>
        <Pressable accessibilityRole="button" disabled={answer.isPending} onPress={() => answer.mutate(null)} hitSlop={8}>
          <Text style={{ color: c.foregroundMuted, fontSize: small }}>Not now</Text>
        </Pressable>
      </View>
    </View>
  );
}
