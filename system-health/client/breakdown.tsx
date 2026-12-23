import type { PluginPopoverProps, PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { breakdownRpc, type Breakdown, type BreakdownGroup, type MetricKey } from "../shared/contracts";

type Theme = PluginPopoverProps["theme"];

const TITLES: Record<MetricKey, string> = { cpu: "CPU", ram: "RAM", disk: "Disk" };
const CAPTIONS: Record<MetricKey, string> = {
  cpu: "Share of the whole machine, over one second",
  ram: "Memory held by running processes",
  disk: "Size of each workspace folder",
};

function format(metric: MetricKey, value: number): string {
  if (metric === "cpu") return value < 0.1 ? "<0.1%" : `${value.toFixed(1)}%`;
  const mb = value / 1024 ** 2;
  if (mb < 1) return "<1 MB";
  return mb < 1000 ? `${mb.toFixed(0)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

function GroupRow({ theme, metric, group, max, onOpen }: { theme: Theme; metric: MetricKey; group: BreakdownGroup; max: number; onOpen: (workspaceId: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const { workspaceId } = group;
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };
  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${group.title}, ${format(metric, group.value)}`}
        onPress={() => setExpanded((v) => !v)}
        style={{ gap: 5 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, color: group.kind === "workspace" ? theme.colors.foreground : theme.colors.foregroundMuted }}>
            {group.title}
          </Text>
          <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>{group.value > 0 ? format(metric, group.value) : "–"}</Text>
          <Text style={{ ...muted, width: 12, fontSize: 16, lineHeight: 16 }}>{expanded ? "▾" : "▸"}</Text>
        </View>
        <View style={{ height: 4, borderRadius: 2, backgroundColor: theme.colors.surface2, overflow: "hidden" }}>
          <View style={{ height: 4, width: `${max > 0 ? (group.value / max) * 100 : 0}%`, backgroundColor: group.kind === "workspace" ? theme.colors.accent : theme.colors.foregroundMuted }} />
        </View>
      </Pressable>
      {expanded ? (
        <View style={{ gap: 4, paddingLeft: 10, paddingBottom: 4 }}>
          {group.note ? <Text style={muted}>{group.note}</Text> : null}
          {group.items.map((item) => (
            <View key={item.label} style={{ flexDirection: "row", gap: 8 }}>
              <Text numberOfLines={1} ellipsizeMode="middle" style={{ ...muted, flex: 1 }}>
                {item.label}
                {item.count > 1 ? ` ×${item.count}` : ""}
              </Text>
              <Text style={muted}>{format(metric, item.value)}</Text>
            </View>
          ))}
          {workspaceId ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`Open ${group.title}`} hitSlop={6} onPress={() => onOpen(workspaceId)} style={{ alignSelf: "flex-start", paddingVertical: 2 }}>
              <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>Open workspace</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Replaces the popover's content after a click on a metric: who uses it, workspace by workspace. */
export function BreakdownView({ theme, compact, metric, onBack, openScreen }: { theme: Theme; compact: boolean; metric: MetricKey; onBack: () => void; openScreen: PluginPopoverProps["openScreen"] }) {
  const read = useRpc(breakdownRpc);
  const queryClient = useQueryClient();
  const queryKey = ["system-health", "breakdown", metric];
  const query = useQuery({
    queryKey,
    queryFn: () => read({ metric, refresh: false }),
    refetchInterval: ({ state }) => (state.data?.scanning ? 2_000 : metric === "disk" ? false : 10_000),
  });
  const refresh = useMutation({
    mutationFn: () => read({ metric, refresh: true }),
    onSuccess: (data) => queryClient.setQueryData<Breakdown>(queryKey, data),
  });

  const data = query.data;
  const busy = query.isLoading || refresh.isPending || data?.scanning;
  const error = refresh.error ?? query.error;
  const max = Math.max(0, ...(data?.groups ?? []).map((g) => g.value));
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };

  return (
    <View style={{ padding: 16, gap: 12, ...(compact ? {} : { width: 360 }) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to system health" hitSlop={10} onPress={onBack}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 18, lineHeight: 20 }}>‹</Text>
        </Pressable>
        <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: 15, fontWeight: "600" }}>{TITLES[metric]} by workspace</Text>
        {busy ? (
          <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Measure again" hitSlop={8} onPress={() => refresh.mutate()}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14 }}>↻</Text>
          </Pressable>
        )}
      </View>
      <Text style={muted}>
        {data?.scanning ? `Measuring folders, ${data.done} of ${data.total || "…"}. You can close this, it keeps going.` : CAPTIONS[metric]}
      </Text>
      {error ? <Text style={{ color: "#E5484D", fontSize: 12 }}>Could not measure: {error.message}</Text> : null}
      {data && data.groups.length === 0 && !data.scanning ? <Text style={muted}>Nothing to show</Text> : null}
      <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 12 }}>
        {data?.groups.map((group) => (
          <GroupRow
            key={group.id}
            theme={theme}
            metric={metric}
            group={group}
            max={max}
            onOpen={(workspaceId) => openScreen({ screenId: "workspace", params: { workspaceId } })}
          />
        ))}
      </ScrollView>
    </View>
  );
}

/** Popovers cannot navigate to a workspace, screens can: this one only passes through. */
export function OpenWorkspaceScreen({ theme, navigation, params }: PluginScreenProps) {
  const { workspaceId } = params;
  useEffect(() => {
    if (workspaceId) navigation?.openWorkspace({ workspaceId });
  }, [navigation, workspaceId]);
  return (
    <View style={{ flex: 1, padding: 24, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted }}>{navigation ? "Opening the workspace…" : "Update the Paseo app to open workspaces from here."}</Text>
    </View>
  );
}
