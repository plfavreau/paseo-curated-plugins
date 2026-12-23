import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { dropImages, getImages, putImages, toBase64, type ImageBlob } from "./images";

/** A comment on a passage of a chat, waiting to go out with the agent's next message. */
export interface Note {
  id: string;
  /** The selected text, as rendered. Also how the passage is found again to highlight it. */
  quote: string;
  comment: string;
  /** The transcript row the passage sits in, to highlight it; null when unknown. */
  messageId: string | null;
  role: "user" | "assistant" | null;
  /** How many images were pasted into the comment; the comment refers to them as [Image #1]… */
  images?: number;
}

/** The badge blue, shared by the chat badges and the pill panel so a number reads the same in both. */
export const BADGE_BLUE = "#5b5fe6";

/** Notes live on the agent, so they survive a reload and leave with the agent when it is archived. */
const METADATA_KEY = "quoteSelection";

function readNotes(metadata: unknown): Note[] {
  if (!metadata || typeof metadata !== "object") return [];
  const value = (metadata as Record<string, unknown>)[METADATA_KEY];
  if (!Array.isArray(value)) return [];
  return value.filter(
    (note): note is Note =>
      !!note && typeof note === "object" && typeof note.id === "string" && typeof note.quote === "string",
  );
}

export const IMAGE_TOKEN = /\[Image #(\d+)\]/g;

/**
 * The notes as message text. Each comment numbers its own images from 1; in the message they are
 * numbered in the order they are attached, after the `firstImage - 1` images the message already
 * has, so "[Image #N]" means the Nth image of the message, as when an image is pasted in the composer.
 */
export function formatNotes(notes: readonly Note[], firstImage = 1): string {
  let base = firstImage - 1;
  return notes
    .map((note) => {
      const count = note.images ?? 0;
      const offset = base;
      base += count;
      const from = note.role ? ` from="${note.role}"` : "";
      const lines = [`<chat-selection${from}>`, `  text: ${JSON.stringify(note.quote.trim())}`];
      const referenced = new Set<number>();
      const comment = note.comment.trim().replace(IMAGE_TOKEN, (token, n: string) => {
        const index = Number(n);
        if (index < 1 || index > count) return token;
        referenced.add(index);
        return `[Image #${offset + index}]`;
      });
      if (comment) lines.push(`  feedback: ${comment.replace(/\n/g, "\n  ")}`);
      const loose = Array.from({ length: count }, (_, i) => i + 1).filter((index) => !referenced.has(index));
      if (loose.length) lines.push(`  images: ${loose.map((index) => `[Image #${offset + index}]`).join(" ")}`);
      lines.push("</chat-selection>");
      return lines.join("\n");
    })
    .join("\n\n");
}

export function imageCount(notes: readonly Note[]): number {
  return notes.reduce((total, note) => total + (note.images ?? 0), 0);
}

/** The images of the notes, in the order formatNotes numbers them. */
export async function imagesOf(notes: readonly Note[]): Promise<ImageBlob[]> {
  const all: ImageBlob[] = [];
  for (const note of notes) if (note.images) all.push(...(await getImages(note.id)).slice(0, note.images));
  return all;
}

export function notesLabel(count: number): string {
  return count === 1 ? "1 annotation" : `${count} annotations`;
}

/** One line of the passage, for the pill panel. */
export function excerpt(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

export type SendBehavior = "interrupt" | "steer" | "queue";

/**
 * The app's "While the agent is working" setting. Plugins get no API for it, but on web the app
 * keeps its settings in this window's localStorage. Anything unreadable falls back to the app's
 * own default, steer.
 */
export function readSendBehavior(): SendBehavior {
  try {
    const raw = (globalThis as { localStorage?: { getItem(key: string): string | null } }).localStorage?.getItem("@paseo:app-settings");
    const value = raw ? (JSON.parse(raw) as { sendBehavior?: unknown }).sendBehavior : undefined;
    if (value === "interrupt" || value === "steer" || value === "queue") return value;
  } catch {
    // Fall through to the default.
  }
  return "steer";
}

let counter = 0;
function newId(): string {
  counter += 1;
  return `n${Date.now().toString(36)}${counter.toString(36)}`;
}

/**
 * The notes of every agent on one host. Changes apply locally at once, then are written to the
 * agent's metadata; snapshots arriving while a write is in flight are ignored so they cannot
 * roll a newer local change back.
 */
export class Notebook {
  private byAgent = new Map<string, readonly Note[]>();
  private writing = new Map<string, number>();
  private listeners = new Set<() => void>();
  /** Agents whose notes wait for the running turn to end, with the call that stops waiting. */
  private waiting = new Map<string, () => void>();
  /**
   * Sends the notes through the agent's composer, set by the web client, so the message goes out
   * the way a typed one does: queued, steering or interrupting per the app's setting, and shown as
   * such. Resolves false when there is no composer to use.
   */
  composer: ((agentId: string) => Promise<boolean>) | null = null;

  /** Asks the host for one agent and observes it; false when the host does not have it. */
  lookup: ((agentId: string) => Promise<boolean>) | null = null;

  constructor(private readonly paseo: PluginPaseoApi) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  has(agentId: string): boolean {
    return this.byAgent.has(agentId);
  }

  get(agentId: string): readonly Note[] {
    return this.byAgent.get(agentId) ?? [];
  }

  agents(): string[] {
    return [...this.byAgent.keys()];
  }

  /** Called with every agent snapshot of the host. */
  observe(agentId: string, metadata: unknown): void {
    if (this.writing.get(agentId)) return;
    const next = readNotes(metadata);
    const current = this.byAgent.get(agentId);
    if (current && JSON.stringify(current) === JSON.stringify(next)) return;
    this.byAgent.set(agentId, next);
    this.notify();
  }

  forget(agentId: string): void {
    if (this.byAgent.delete(agentId)) this.notify();
  }

  add(agentId: string, note: Omit<Note, "id" | "images">, images: readonly ImageBlob[] = []): Note {
    const created: Note = { ...note, id: newId() };
    if (images.length) {
      created.images = images.length;
      putImages(created.id, images);
    }
    this.write(agentId, [...this.get(agentId), created]);
    return created;
  }

  update(agentId: string, id: string, comment: string, images?: readonly ImageBlob[]): void {
    if (images) putImages(id, images);
    this.write(
      agentId,
      this.get(agentId).map((note) => {
        if (note.id !== id) return note;
        const next: Note = { ...note, comment };
        if (images) {
          if (images.length) next.images = images.length;
          else delete next.images;
        }
        return next;
      }),
    );
  }

  remove(agentId: string, ids: readonly string[]): void {
    const drop = new Set(ids);
    dropImages(ids);
    this.write(
      agentId,
      this.get(agentId).filter((note) => !drop.has(note.id)),
    );
  }

  clear(agentId: string): void {
    this.unqueue(agentId);
    dropImages(this.get(agentId).map((note) => note.id));
    this.write(agentId, []);
  }

  isQueued(agentId: string): boolean {
    return this.waiting.has(agentId);
  }

  /**
   * Sends every note to the agent as its own message, the way the app sends one typed in the
   * composer: with "queue" set and the agent mid-turn, the notes wait for the turn to end (unless a
   * permission is pending, where the app interrupts too); otherwise they steer or interrupt it.
   * `force` sends at once, steering, even while queued.
   */
  async send(agentId: string, options: { force?: boolean } = {}): Promise<"sent" | "queued"> {
    if (this.composer && (await this.composer(agentId))) {
      this.unqueue(agentId);
      return "sent";
    }
    const agent = this.paseo.agents.ref(agentId);
    const behavior = options.force ? "steer" : readSendBehavior();
    if (behavior === "queue") {
      const snapshot = (await agent.refresh())?.agent;
      if (snapshot?.status === "running" && !snapshot.pendingPermissions?.length) {
        this.queue(agentId);
        return "queued";
      }
    }
    this.unqueue(agentId);
    await this.deliver(agentId, behavior === "interrupt" ? "interrupt" : "steer");
    return "sent";
  }

  private async deliver(agentId: string, activeTurnBehavior: "interrupt" | "steer"): Promise<void> {
    const notes = this.get(agentId);
    if (notes.length === 0) return;
    const images = await Promise.all(
      (await imagesOf(notes)).map(async (image) => ({ data: await toBase64(image), mimeType: image.type || "image/png" })),
    );
    await this.paseo.agents
      .ref(agentId)
      .send(formatNotes(notes), images.length ? { activeTurnBehavior, images } : { activeTurnBehavior });
    this.remove(
      agentId,
      notes.map((note) => note.id),
    );
  }

  private queue(agentId: string): void {
    if (this.waiting.has(agentId)) return;
    const agent = this.paseo.agents.ref(agentId);
    let done = false;
    const release = () => {
      if (done) return;
      done = true;
      unsubscribe();
      if (this.waiting.get(agentId) === release) this.waiting.delete(agentId);
      this.notify();
    };
    const flushIfIdle = (status: string | undefined) => {
      if (done || !status || status === "running" || status === "initializing") return;
      release();
      this.deliver(agentId, "steer").catch((error: unknown) =>
        console.error("[quote-selection] could not send queued annotations", error),
      );
    };
    const unsubscribe = agent.subscribe((update) => {
      if (update.kind === "upsert") flushIfIdle(update.agent.status);
    });
    this.waiting.set(agentId, release);
    this.notify();
    // The turn may have ended between the status check and the subscription.
    agent
      .refresh()
      .then((result) => flushIfIdle(result?.agent.status))
      .catch(() => {});
  }

  private unqueue(agentId: string): void {
    this.waiting.get(agentId)?.();
  }

  private write(agentId: string, notes: readonly Note[]): void {
    this.byAgent.set(agentId, notes);
    this.notify();
    this.writing.set(agentId, (this.writing.get(agentId) ?? 0) + 1);
    const value = notes.length ? notes.map((note) => ({ ...note })) : null;
    this.paseo.agents
      .ref(agentId)
      .setMetadata({ [METADATA_KEY]: value })
      .catch((error: unknown) => console.error("[quote-selection] could not save annotations", error))
      .finally(() => {
        const left = (this.writing.get(agentId) ?? 1) - 1;
        if (left > 0) this.writing.set(agentId, left);
        else this.writing.delete(agentId);
      });
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
