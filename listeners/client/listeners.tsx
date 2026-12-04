import type { PluginButtonContentProps, PluginPopoverProps } from "@getpaseo/plugin/client";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { actRpc, type Listener, listRpc } from "../shared/contracts";

type Theme = PluginPopoverProps["theme"];

const LIST_KEY = ["listeners", "list"];

/** Known kinds; a self-registered kind not listed here gets the default icon and its own name. */
const KINDS: Record<string, { icon: string; label: string }> = {
  schedule: { icon: "CalendarClock", label: "Schedules" },
  heartbeat: { icon: "HeartPulse", label: "Heartbeats" },
  slack: { icon: "MessageSquare", label: "Slack watches" },
  browser: { icon: "Globe", label: "Browser waits" },
  mail: { icon: "Mail", label: "Mail" },
};
const kindOf = (kind: string) => KINDS[kind] ?? { icon: "Radio", label: kind[0].toUpperCase() + kind.slice(1) };

export function useListeners() {
  const list = useRpc(listRpc);
  return useQuery({ queryKey: LIST_KEY, queryFn: () => list({}), refetchInterval: 20_000, staleTime: 10_000 });
}

function useAct() {
  const act = useRpc(actRpc);
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (input: { key: string; action: "stop" | "pause" | "resume" | "extend" }) => act(input),
    onSettled: () => queries.invalidateQueries({ queryKey: LIST_KEY }),
  });
}

function relative(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - Date.now();
  if (Number.isNaN(ms)) return null;
  const abs = Math.abs(ms);
  const text =
    abs < 60_000
      ? "<1 min"
      : abs < 3_600_000
        ? `${Math.round(abs / 60_000)} min`
        : abs < 86_400_000
          ? `${Math.round(abs / 3_600_000)} h`
          : `${Math.round(abs / 86_400_000)} d`;
  return ms >= 0 ? `in ${text}` : `${text} ago`;
}

const DAY = 86_400_000;

const endsAt = (l: Listener) => (l.expiresAt ? Date.parse(l.expiresAt) : Number.POSITIVE_INFINITY);

/** Ending soonest first, so what needs an extension is on top. */
const byEnd = (a: Listener, b: Listener) => endsAt(a) - endsAt(b);

function timing(l: Listener): string | null {
  if (l.paused) return "paused";
  const next = relative(l.nextAt);
  if (next) return next.endsWith("ago") ? "run due" : `next ${next}`;
  return l.lastActivityAt ? `active ${relative(l.lastActivityAt)}` : null;
}

const endDate = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function Ends({ theme, listener }: { theme: Theme; listener: Listener }) {
  if (!listener.expiresAt) return null;
  const soon = endsAt(listener) - Date.now() < DAY;
  return (
    <Text style={{ flexShrink: 0, color: soon ? theme.colors.statusWarning : theme.colors.foregroundMuted, fontSize: 11, fontWeight: soon ? "600" : "400" }}>
      ends {relative(listener.expiresAt)} · {endDate(listener.expiresAt)}
    </Text>
  );
}

function ActionButton({ theme, label, onPress, busy }: { theme: Theme; label: string; onPress: () => void; busy: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={busy}
      onPress={onPress}
      hitSlop={6}
      style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, opacity: busy ? 0.5 : 1 }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
    </Pressable>
  );
}

function Tag({ theme, text }: { theme: Theme; text: string }) {
  return (
    <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: theme.colors.surface2 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "600" }}>{text}</Text>
    </View>
  );
}

function Row({ theme, listener, showWorkspace }: { theme: Theme; listener: Listener; showWorkspace: boolean }) {
  const act = useAct();
  const [open, setOpen] = useState(false);
  const expandable = Boolean(listener.body) || listener.facts.length > 0;
  const busy = act.isPending && act.variables?.key === listener.key;
  const place = showWorkspace ? (listener.workspaceId ? listener.workspaceTitle : "global") : null;
  const meta = [listener.agentTitle && `→ ${listener.agentTitle}`, place && `in ${place}`, timing(listener)].filter(Boolean).join(" · ");
  const body = (
    <View style={{ flex: 1, gap: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {listener.tag ? <Tag theme={theme} text={listener.tag} /> : null}
        {expandable ? <Icon name={open ? "ChevronDown" : "ChevronRight"} size={12} color={theme.colors.foregroundMuted} /> : null}
        <Text
          numberOfLines={1}
          style={{ flexShrink: 1, color: listener.paused ? theme.colors.foregroundMuted : theme.colors.foreground, fontSize: 13, fontWeight: "500" }}
        >
          {listener.title}
        </Text>
      </View>
      {listener.detail ? (
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          {listener.detail}
        </Text>
      ) : null}
      <Ends theme={theme} listener={listener} />
      {meta ? (
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          {meta}
        </Text>
      ) : null}
      {act.isError && act.variables?.key === listener.key ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 11 }}>{(act.error as Error).message}</Text>
      ) : null}
    </View>
  );
  return (
    <View style={{ paddingVertical: 6, gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {listener.avatar ? (
          <Image
            source={{ uri: listener.avatar }}
            accessibilityIgnoresInvertColors
            style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: theme.colors.surface2 }}
          />
        ) : listener.icon ? (
          <View style={{ width: 26, height: 26, alignItems: "center", justifyContent: "center" }}>
            <Icon icon={{ svg: listener.icon }} size={18} />
          </View>
        ) : null}
        {listener.link ? (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`Open ${listener.title}`}
            style={{ flex: 1 }}
            onPress={() => void openExternalUrl(Platform.OS === "web" ? listener.link! : (listener.webLink ?? listener.link!))}
          >
            {body}
          </Pressable>
        ) : expandable ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={`Details of ${listener.title}`}
            style={{ flex: 1 }}
            onPress={() => setOpen((v) => !v)}
          >
            {body}
          </Pressable>
        ) : (
          body
        )}
        {listener.canPause ? (
          <ActionButton
            theme={theme}
            busy={busy}
            label={listener.paused ? "Resume" : "Pause"}
            onPress={() => act.mutate({ key: listener.key, action: listener.paused ? "resume" : "pause" })}
          />
        ) : null}
        {listener.canExtend ? (
          <ActionButton theme={theme} busy={busy} label="+7 d" onPress={() => act.mutate({ key: listener.key, action: "extend" })} />
        ) : null}
        {listener.canStop ? (
          <ActionButton theme={theme} busy={busy} label="Stop" onPress={() => act.mutate({ key: listener.key, action: "stop" })} />
        ) : null}
      </View>
      {open ? <Details theme={theme} listener={listener} /> : null}
    </View>
  );
}

function Details({ theme, listener }: { theme: Theme; listener: Listener }) {
  const [copied, setCopied] = useState(false);
  const muted = theme.colors.foregroundMuted;
  return (
    <View style={{ marginLeft: 18, gap: 6 }}>
      {listener.facts.map(([label, value]) => (
        <View key={label} style={{ flexDirection: "row", gap: 8 }}>
          <Text style={{ color: muted, fontSize: 11, width: 64 }}>{label}</Text>
          <Text selectable style={{ flex: 1, color: theme.colors.foreground, fontSize: 11 }}>
            {value}
          </Text>
        </View>
      ))}
      {listener.body ? (
        <View style={{ borderWidth: 1, borderColor: theme.colors.border, borderRadius: 6, backgroundColor: theme.colors.surface0 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 8, paddingTop: 6 }}>
            <Text style={{ color: muted, fontSize: 10, fontWeight: "600", letterSpacing: 0.3 }}>PROMPT</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Copy prompt"
              hitSlop={6}
              onPress={() => void copyText(listener.body!).then(() => setCopied(true))}
            >
              <Text style={{ color: muted, fontSize: 11 }}>{copied ? "Copied" : "Copy"}</Text>
            </Pressable>
          </View>
          <ScrollView style={{ maxHeight: 240 }} contentContainerStyle={{ padding: 8 }}>
            <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17 }}>
              {listener.body}
            </Text>
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

type Scope = "here" | "all";

function Tabs({ theme, value, onChange, here, all }: { theme: Theme; value: Scope; onChange: (v: Scope) => void; here: number; all: number }) {
  const tab = (id: Scope, label: string) => (
    <Pressable
      key={id}
      accessibilityRole="tab"
      accessibilityState={{ selected: value === id }}
      onPress={() => onChange(id)}
      style={{
        flex: 1,
        paddingVertical: 5,
        borderRadius: 6,
        alignItems: "center",
        backgroundColor: value === id ? theme.colors.surface0 : "transparent",
      }}
    >
      <Text style={{ color: value === id ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: "row", padding: 2, borderRadius: 8, backgroundColor: theme.colors.surface2 }}>
      {tab("here", `This workspace · ${here}`)}
      {tab("all", `All · ${all}`)}
    </View>
  );
}

function ListenersList({ theme, layout, workspaceId }: { theme: Theme; layout: PluginPopoverProps["layout"]; workspaceId: string | null }) {
  const query = useListeners();
  const [chosen, setScope] = useState<Scope | null>(null);
  const scope = chosen ?? (workspaceId ? "here" : "all");
  const all = query.data?.listeners ?? [];
  const here = workspaceId ? all.filter((l) => l.workspaceId === workspaceId) : [];
  const listeners = scope === "here" ? here : all;
  const groups = new Map<string, Listener[]>();
  for (const l of [...listeners].sort(byEnd)) groups.set(l.kind, [...(groups.get(l.kind) ?? []), l]);
  const next = listeners.filter((l) => l.expiresAt && !l.paused).sort(byEnd)[0];

  return (
    <View style={{ width: layout.compact ? undefined : 400, maxHeight: 560, gap: 10 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "600" }}>Listeners</Text>
      {workspaceId ? <Tabs theme={theme} value={scope} onChange={setScope} here={here.length} all={all.length} /> : null}
      {next ? <NextToEnd theme={theme} listener={next} /> : null}
      {query.isLoading ? <ActivityIndicator /> : null}
      {query.isError ? <Text style={{ color: theme.colors.foregroundMuted }}>{(query.error as Error).message}</Text> : null}
      {query.data && listeners.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          {scope === "here" ? "Nothing listens for this workspace." : "Nothing is listening."}
        </Text>
      ) : null}
      <ScrollView style={{ flexGrow: 0 }}>
        {[...groups].map(([kind, rows]) => {
          const { icon, label } = kindOf(kind);
          const logo = rows.find((r) => r.icon)?.icon;
          return (
            <View key={kind} style={{ marginBottom: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 2 }}>
                {logo ? (
                  <Icon icon={{ svg: logo }} size={13} />
                ) : (
                  <Icon name={icon} size={13} color={theme.colors.foregroundMuted} />
                )}
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", letterSpacing: 0.3 }}>
                  {label.toUpperCase()} · {rows.length}
                </Text>
              </View>
              {rows.map((l) => (
                <Row key={l.key} theme={theme} listener={l} showWorkspace={scope === "all"} />
              ))}
            </View>
          );
        })}
      </ScrollView>
      {query.data?.errors.map((e) => (
        <Text key={e} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          ⚠ {e}
        </Text>
      ))}
    </View>
  );
}

function NextToEnd({ theme, listener }: { theme: Theme; listener: Listener }) {
  const act = useAct();
  const soon = endsAt(listener) - Date.now() < DAY;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        padding: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: soon ? theme.colors.statusWarning : theme.colors.border,
      }}
    >
      <Icon name="Hourglass" size={14} color={soon ? theme.colors.statusWarning : theme.colors.foregroundMuted} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12 }}>
          Next to end: <Text style={{ fontWeight: "600" }}>{listener.title}</Text>
        </Text>
        <Ends theme={theme} listener={listener} />
      </View>
      {listener.canExtend ? (
        <ActionButton
          theme={theme}
          busy={act.isPending}
          label="+7 d"
          onPress={() => act.mutate({ key: listener.key, action: "extend" })}
        />
      ) : null}
    </View>
  );
}

/** From a workspace header: this workspace first, everything one tab away. */
export function WorkspaceListeners({ theme, layout, workspaceId }: PluginButtonContentProps) {
  return <ListenersList theme={theme} layout={layout} workspaceId={workspaceId} />;
}
