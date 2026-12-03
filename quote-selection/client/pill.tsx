import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { useMemo, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { BADGE_BLUE, excerpt, notesLabel, type Note, type Notebook } from "./notes";

/** One "N annotations" pill per agent that has notes, kept in step with the notebook. */
export function installPills(client: PluginClientContext, notebook: Notebook, workspaceOf: (agentId: string) => string | null) {
  const pills = new Map<string, PluginButtonRegistration>();

  const Panel = (props: PluginButtonContentProps) =>
    props.context === "agent" ? <NotesPanel {...props} agentId={props.agentId} notebook={notebook} /> : null;

  const sync = () => {
    for (const agentId of notebook.agents()) {
      const count = notebook.get(agentId).length;
      const pill = pills.get(agentId);
      const workspaceId = workspaceOf(agentId);
      if (count === 0 || !workspaceId) {
        pill?.remove();
        pills.delete(agentId);
        continue;
      }
      const label = notebook.isQueued(agentId) ? `${notesLabel(count)} · queued` : notesLabel(count);
      if (pill) {
        pill.update({ label, title: label });
        continue;
      }
      pills.set(
        agentId,
        client.addComposerPill({
          id: "annotations",
          workspaceId,
          agentId,
          button: { title: label, label, icon: "MessageSquareQuote", behavior: { kind: "popover", Content: Panel } },
        }),
      );
    }
    for (const [agentId, pill] of pills) {
      if (notebook.has(agentId)) continue;
      pill.remove();
      pills.delete(agentId);
    }
  };

  const unsubscribe = notebook.subscribe(sync);
  sync();
  return {
    sync,
    dispose() {
      unsubscribe();
      for (const pill of pills.values()) pill.remove();
      pills.clear();
    },
  };
}

function NotesPanel({
  theme,
  agentId,
  notebook,
  close,
}: PluginButtonContentProps & { agentId: string; notebook: Notebook }) {
  const notes = useSyncExternalStore(
    (listener) => notebook.subscribe(listener),
    () => notebook.get(agentId),
  );
  const queued = useSyncExternalStore(
    (listener) => notebook.subscribe(listener),
    () => notebook.isQueued(agentId),
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const { colors } = theme;
  const styles = useMemo(
    () => ({
      panel: { minWidth: 320, maxWidth: 440 },
      list: { maxHeight: 280 },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 10, paddingHorizontal: 14, paddingVertical: 8 },
      badge: {
        width: 20,
        height: 20,
        borderRadius: 10,
        backgroundColor: BADGE_BLUE,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      badgeText: { color: "#ffffff", fontSize: 11, fontWeight: "600" as const },
      body: { flex: 1, flexDirection: "row" as const, alignItems: "baseline" as const, gap: 8, minWidth: 0 },
      comment: { color: colors.foreground, fontSize: 14, flexShrink: 0, maxWidth: "60%" as const },
      quote: { color: colors.foregroundMuted, fontSize: 12, flexShrink: 1 },
      remove: { color: colors.foregroundMuted, fontSize: 14, paddingHorizontal: 4 },
      footer: {
        flexDirection: "row" as const,
        justifyContent: "flex-end" as const,
        alignItems: "center" as const,
        gap: 8,
        padding: 12,
        borderTopWidth: 1,
        borderTopColor: colors.border,
        marginTop: 4,
      },
      ghost: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8 },
      ghostText: { color: colors.foregroundMuted, fontSize: 14 },
      primary: { paddingHorizontal: 16, paddingVertical: 7, borderRadius: 8, backgroundColor: colors.accent },
      primaryText: { color: colors.accentForeground, fontSize: 14, fontWeight: "500" as const },
      hint: { color: colors.foregroundMuted, fontSize: 12, paddingHorizontal: 14, paddingTop: 6 },
      error: { color: colors.statusDanger, fontSize: 12, paddingHorizontal: 14 },
      empty: { color: colors.foregroundMuted, fontSize: 13, padding: 14 },
      editor: { paddingHorizontal: 14, paddingVertical: 8, gap: 8 },
      editorHead: { flexDirection: "row" as const, alignItems: "flex-start" as const, gap: 10 },
      fullQuote: {
        flex: 1,
        color: colors.foregroundMuted,
        fontSize: 12,
        borderLeftWidth: 2,
        borderLeftColor: BADGE_BLUE,
        paddingLeft: 8,
      },
      field: {
        minHeight: 64,
        maxHeight: 160,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        color: colors.foreground,
        fontSize: 14,
        textAlignVertical: "top" as const,
      },
      editorActions: { flexDirection: "row" as const, justifyContent: "flex-end" as const, alignItems: "center" as const, gap: 8 },
      editorHint: { flex: 1, color: colors.foregroundMuted, fontSize: 11 },
    }),
    [colors],
  );

  if (notes.length === 0) return <Text style={styles.empty}>No annotations</Text>;

  const sendNow = async () => {
    setSending(true);
    setError(null);
    try {
      await notebook.send(agentId, { force: queued });
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send");
    } finally {
      setSending(false);
    }
  };

  return (
    <View style={styles.panel}>
      <ScrollView style={styles.list} contentContainerStyle={{ paddingTop: 6 }}>
        {notes.map((note, index) =>
          editing === note.id ? (
            <NoteEditor
              key={note.id}
              note={note}
              index={index}
              styles={styles}
              placeholderColor={colors.foregroundMuted}
              save={(comment) => {
                notebook.update(agentId, note.id, comment);
                setEditing(null);
              }}
              cancel={() => setEditing(null)}
            />
          ) : (
            <View key={note.id} style={styles.row}>
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{index + 1}</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Edit annotation ${index + 1}`}
                style={styles.body}
                onPress={() => setEditing(note.id)}
              >
                {note.comment.trim() ? (
                  <Text style={styles.comment} numberOfLines={1}>
                    {note.comment.trim()}
                  </Text>
                ) : null}
                <Text style={styles.quote} numberOfLines={1}>
                  {excerpt(note.quote, 80)}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Delete annotation ${index + 1}`}
                onPress={() => notebook.remove(agentId, [note.id])}
              >
                <Text style={styles.remove}>×</Text>
              </Pressable>
            </View>
          ),
        )}
      </ScrollView>
      {queued ? <Text style={styles.hint}>Queued: sends when the agent finishes its turn.</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.footer}>
        <Pressable
          accessibilityRole="button"
          style={styles.ghost}
          onPress={() => {
            notebook.clear(agentId);
            close();
          }}
        >
          <Text style={styles.ghostText}>Clear all</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.primary} disabled={sending} onPress={sendNow}>
          <Text style={styles.primaryText}>{sending ? "Sending…" : queued ? "Steer now" : "Send now"}</Text>
        </Pressable>
      </View>
    </View>
  );
}

type PanelStyles = Record<string, object>;

/** Edits one note's comment in place; its passage and images stay as they are. */
function NoteEditor({
  note,
  index,
  styles,
  placeholderColor,
  save,
  cancel,
}: {
  note: Note;
  index: number;
  styles: PanelStyles;
  placeholderColor: string;
  save(comment: string): void;
  cancel(): void;
}) {
  const [draft, setDraft] = useState(note.comment);
  const commit = () => save(draft.trim());
  const images = note.images ?? 0;
  return (
    <View style={styles.editor}>
      <View style={styles.editorHead}>
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{index + 1}</Text>
        </View>
        <Text style={styles.fullQuote} numberOfLines={4}>
          {note.quote.trim()}
        </Text>
      </View>
      <TextInput
        style={styles.field}
        value={draft}
        onChangeText={setDraft}
        multiline
        autoFocus
        placeholder="Comment on this passage…"
        placeholderTextColor={placeholderColor}
        onKeyPress={(event) => {
          // On web the event carries the DOM key event's modifiers; Shift+Enter keeps the newline.
          const { key, shiftKey, isComposing } = event.nativeEvent as { key: string; shiftKey?: boolean; isComposing?: boolean };
          if (key === "Escape") {
            event.preventDefault();
            cancel();
          } else if (Platform.OS === "web" && key === "Enter" && !shiftKey && !isComposing) {
            event.preventDefault();
            commit();
          }
        }}
      />
      <View style={styles.editorActions}>
        <Text style={styles.editorHint}>
          {Platform.OS === "web" ? "Enter to save · Esc to cancel" : ""}
          {images ? `${Platform.OS === "web" ? " · " : ""}${images === 1 ? "1 image" : `${images} images`} kept` : ""}
        </Text>
        <Pressable accessibilityRole="button" style={styles.ghost} onPress={cancel}>
          <Text style={styles.ghostText}>Cancel</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={styles.primary} onPress={commit}>
          <Text style={styles.primaryText}>Save</Text>
        </Pressable>
      </View>
    </View>
  );
}
