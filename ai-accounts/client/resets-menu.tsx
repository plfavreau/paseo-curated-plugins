import { useRpc } from "@getpaseo/plugin/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { TextStyle } from "react-native";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { redeemClaudeResetRpc, redeemResetRpc } from "../shared/contracts";
import { HEALTH_KEY } from "./health-pill";
import { Button, CLICKABLE, Dropdown, Tag, type Theme, useUi } from "./ui";

type Grant = { id: string; label: string; resetsLeft: number; endsAt: string | null; usableNow: boolean; unavailableReason: string | null; clears: string[] };
type Resets = { available: number; expiresAt: string | null; grants?: Grant[] };

const WINDOWS: Record<string, string> = {
  five_hour: "5-hour",
  seven_day: "weekly",
  seven_day_opus: "weekly Opus",
  seven_day_sonnet: "weekly Sonnet",
  seven_day_overage_included: "weekly included",
};

const CLAUDE_RESULT: Record<string, string> = {
  reset: "Reset used: the limits are refilled.",
  already_used: "This reset was already used.",
  not_limited: "Nothing to reset yet, so the reset was kept.",
  cooldown: "Claude asks to wait before using another reset.",
  ineligible: "This account can't use this reset.",
  unavailable: "Claude says this reset isn't available right now.",
};

const OPENAI_RESULT: Record<string, string> = {
  reset: "Reset used: every usage window is refilled.",
  nothing_to_reset: "Nothing to reset yet, so the reset was kept.",
  no_credit: "No reset left on this account.",
  already_redeemed: "This reset was already used.",
};

function windows(clears: string[]) {
  return clears.map((window) => WINDOWS[window] ?? window.replace(/_/g, " ")).join(", ");
}

function expiry(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const days = Math.ceil((date.getTime() - Date.now()) / 86_400_000);
  const when = date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  return `Expires ${when}${days >= 0 ? ` (${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`})` : ""}`;
}

function unavailable(reason: string | null) {
  if (!reason) return "Not usable right now";
  const blocked = /^blocked_(.+)$/.exec(reason);
  if (blocked) return `Usable once the ${WINDOWS[blocked[1]] ?? blocked[1].replace(/_/g, " ")} limit resets`;
  return "Not usable right now";
}

/** The "↻ N resets" tag: opens the banked resets, their expiry, and spends one after typing "yes". */
export function ResetsMenu({ theme, accent, accountId, email, native, resets }: { theme: Theme; accent: string; accountId: string; email: string; native: boolean; resets: Resets }) {
  const ui = useUi(theme, true);
  const c = theme.colors;
  const queryClient = useQueryClient();
  const redeemClaude = useRpc(redeemClaudeResetRpc);
  const redeemOpenAI = useRpc(redeemResetRpc);
  const [confirming, setConfirming] = useState<Grant | null>(null);
  const [typed, setTyped] = useState("");
  const [outcome, setOutcome] = useState<string | null>(null);
  const redeemer = useMutation({
    mutationFn: async (grant: Grant) =>
      native ? OPENAI_RESULT[(await redeemOpenAI({})).outcome] : CLAUDE_RESULT[(await redeemClaude({ accountId, grantId: grant.id })).result],
    onSuccess: (message) => {
      setOutcome(message ?? "Done.");
      setConfirming(null);
      void queryClient.invalidateQueries({ queryKey: ["ai-accounts"] });
      void queryClient.invalidateQueries({ queryKey: HEALTH_KEY });
    },
  });
  const grants: Grant[] = native
    ? [{ id: "openai", label: "Banked OpenAI resets", resetsLeft: resets.available, endsAt: resets.expiresAt, usableNow: true, unavailableReason: null, clears: [] }]
    : (resets.grants ?? []);
  const reset = () => {
    setConfirming(null);
    setTyped("");
    setOutcome(null);
    redeemer.reset();
  };
  const separator = <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.border }} />;

  return (
    <Dropdown
      theme={theme}
      width={340}
      maxHeight={480}
      accessibilityLabel={`Limit resets for ${email}`}
      onClose={reset}
      renderTrigger={(open, pressed) => (
        <View style={[{ borderRadius: 4 }, open || pressed ? { opacity: 0.7 } : null]}>
          <Tag color={accent}>{`↻ ${resets.available} reset${resets.available > 1 ? "s" : ""}`}</Tag>
        </View>
      )}
    >
      {() => (
        <View style={{ paddingHorizontal: 14, paddingVertical: 8, gap: 10 }}>
          <View style={{ gap: 1 }}>
            <Text style={[ui.primary, { fontWeight: "600" }]}>Limit resets</Text>
            <Text numberOfLines={1} style={ui.secondary}>
              {email}
            </Text>
          </View>
          {confirming ? (
            <View style={{ gap: 8 }}>
              {separator}
              <Text style={ui.primary}>{native ? "Use 1 banked reset?" : `Use 1 reset of “${confirming.label}”?`}</Text>
              <Text style={ui.secondary}>
                {native
                  ? "It refills every OpenAI usage window right away and cannot be undone."
                  : `It refills the ${windows(confirming.clears) || "usage"} limit${confirming.clears.length > 1 ? "s" : ""} of ${email} right away and cannot be undone.`}
              </Text>
              <Text style={ui.secondary}>Type yes to confirm.</Text>
              <TextInput
                autoFocus
                accessibilityLabel="Type yes to confirm"
                autoCapitalize="none"
                autoCorrect={false}
                value={typed}
                onChangeText={setTyped}
                placeholder="yes"
                placeholderTextColor={c.foregroundMuted}
                onSubmitEditing={() => {
                  if (typed.trim().toLowerCase() === "yes" && !redeemer.isPending) redeemer.mutate(confirming);
                }}
                style={{ paddingVertical: 6, paddingHorizontal: 9, borderRadius: 8, backgroundColor: c.surface2, color: c.foreground, fontSize: 13, outlineStyle: "none" } as unknown as TextStyle}
              />
              {redeemer.error ? <Text style={ui.danger}>{redeemer.error instanceof Error ? redeemer.error.message : String(redeemer.error)}</Text> : null}
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                <Button theme={theme} kind="secondary" title="Cancel" disabled={redeemer.isPending} onPress={reset} />
                <Button
                  theme={theme}
                  kind="primary"
                  title={redeemer.isPending ? "Using…" : "Use reset"}
                  loading={redeemer.isPending}
                  disabled={typed.trim().toLowerCase() !== "yes" || redeemer.isPending}
                  onPress={() => redeemer.mutate(confirming)}
                />
              </View>
            </View>
          ) : (
            <>
              {grants.map((grant) => (
                <View key={grant.id} style={{ gap: 6 }}>
                  {separator}
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={ui.primary}>{grant.label}</Text>
                      <Text style={ui.secondary}>{[`${grant.resetsLeft} left`, expiry(grant.endsAt)].filter(Boolean).join(" · ")}</Text>
                      {grant.clears.length ? <Text style={ui.secondary}>{`Refills: ${windows(grant.clears)}`}</Text> : null}
                      <Text style={[ui.secondary, { color: grant.usableNow ? c.statusSuccess : c.foregroundMuted }]}>{grant.usableNow ? "Ready to use" : unavailable(grant.unavailableReason)}</Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Use ${grant.label}`}
                      disabled={!grant.usableNow}
                      onPress={() => {
                        setOutcome(null);
                        setTyped("");
                        setConfirming(grant);
                      }}
                      style={[{ paddingVertical: 6, paddingHorizontal: 12, borderRadius: 8, backgroundColor: c.surface2 }, CLICKABLE, grant.usableNow ? null : { opacity: 0.4 }]}
                    >
                      <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500" }}>Use…</Text>
                    </Pressable>
                  </View>
                </View>
              ))}
              {grants.length === 0 ? <Text style={ui.secondary}>No details available for these resets.</Text> : null}
              {outcome ? <Text style={[ui.secondary, { color: c.foreground }]}>{outcome}</Text> : null}
            </>
          )}
        </View>
      )}
    </Dropdown>
  );
}
