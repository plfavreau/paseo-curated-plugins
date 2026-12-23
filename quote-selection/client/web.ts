import { Platform } from "react-native";
import { getImages, type ImageBlob } from "./images";
import { formatNotes, imageCount, imagesOf, type Note, type Notebook } from "./notes";
import {
  COMPOSER,
  COMPOSER_ROOT,
  EDITABLE,
  TRANSCRIPT,
  agentIdOf,
  deleteRange,
  elementOf,
  findPassage,
  insertAt,
  isVisible,
  readPassage,
  web,
  type Dom,
  type Passage,
} from "./web/dom";
import { createUi, type BadgeSpot } from "./web/ui";

const HIGHLIGHT = "quote-selection";
const DRAFT_HIGHLIGHT = "quote-selection-draft";
const PAGE_STYLE = `
::highlight(${HIGHLIGHT}) { background-color: rgba(91, 95, 230, 0.16); }
::highlight(${DRAFT_HIGHLIGHT}) { background-color: rgba(91, 95, 230, 0.3); }
`;

// Paseo runs one instance per connected host in the same window. Each host registers its notebook;
// only the first instance drives the page, and finds the notebook of whichever agent a chat shows.
// When it stops, the next one takes over.
interface Claim {
  start: () => () => void;
  stop: (() => void) | null;
}
interface Runtime {
  queue: Claim[];
  owner: Claim | null;
  notebooks: Set<Notebook>;
  redraw: (() => void) | null;
  /** Sends an agent's notes through its composer; set by the instance that drives the page. */
  sendThroughComposer: ((agentId: string) => Promise<boolean>) | null;
}
const holder = globalThis as { __quoteSelectionRuntime?: Runtime };
const runtime = (holder.__quoteSelectionRuntime ??= {
  queue: [],
  owner: null,
  notebooks: new Set(),
  redraw: null,
  sendThroughComposer: null,
});

function notebookFor(agentId: string | null): Notebook | null {
  if (!agentId) return null;
  for (const notebook of runtime.notebooks) if (notebook.has(agentId)) return notebook;
  return null;
}

/** Asks every host for an agent the agent list did not give, such as an archived one. */
async function findNotebook(agentId: string): Promise<Notebook | null> {
  const known = notebookFor(agentId);
  if (known) return known;
  return new Promise((resolve) => {
    const lookups = [...runtime.notebooks].map(async (notebook) => {
      if (await notebook.lookup?.(agentId)) resolve(notebook);
    });
    void Promise.allSettled(lookups).then(() => resolve(null));
  });
}

export function installWeb(notebook: Notebook): () => void {
  if (Platform.OS !== "web") return () => {};
  runtime.notebooks.add(notebook);
  notebook.composer = (agentId) => runtime.sendThroughComposer?.(agentId) ?? Promise.resolve(false);
  const unsubscribe = notebook.subscribe(() => runtime.redraw?.());
  const release = claimPage(mount);
  return () => {
    unsubscribe();
    notebook.composer = null;
    runtime.notebooks.delete(notebook);
    release();
    runtime.redraw?.();
  };
}

function claimPage(start: () => () => void): () => void {
  const promote = () => {
    const next = runtime.queue[0];
    if (runtime.owner || !next) return;
    runtime.owner = next;
    next.stop = next.start();
  };
  const claim: Claim = { start, stop: null };
  runtime.queue.push(claim);
  promote();
  return () => {
    runtime.queue = runtime.queue.filter((other) => other !== claim);
    if (runtime.owner !== claim) return;
    claim.stop?.();
    runtime.owner = null;
    promote();
  };
}

const IMAGE_PILL = '[data-testid="composer-image-attachment-pill"]';

// The labels the app gives its send button, by what it does while the agent works (English UI).
const SEND_LABELS = ["Send message", "Queue message", "Send and steer", "Send and interrupt"];

/** The composer's send button: found by its label, else its last button. */
function sendButtonOf(root: Dom): Dom {
  const buttons = Array.from(root.querySelectorAll("button, [role=button]") as ArrayLike<Dom>);
  const labelled = buttons.find((button) => SEND_LABELS.includes(button.getAttribute("aria-label") ?? ""));
  return labelled ?? root.querySelectorAll("button")[root.querySelectorAll("button").length - 1] ?? null;
}

function isDisabled(button: Dom): boolean {
  return !!button.disabled || button.getAttribute("aria-disabled") === "true";
}

function attachedImages(root: Dom): number {
  return root.querySelectorAll(IMAGE_PILL).length;
}

/**
 * Attaches images the way pasting them does, through the composer's own paste handler. The
 * minitap-theme plugin also listens to composer pastes, to write "[Image #N]" where the caret is;
 * the plugin writes those itself, in each comment, so the paste is hidden from it: it only
 * handles events whose target is a textarea.
 */
function pasteImages(input: Dom, images: readonly ImageBlob[]): void {
  const data = new web.DataTransfer();
  images.forEach((image, index) => {
    const type = image.type || "image/png";
    const name = image.name || `annotation-${index + 1}.${type.split("/")[1] ?? "png"}`;
    data.items.add(image instanceof web.File ? image : new web.File([image], name, { type }));
  });
  const event = new web.ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
  Object.defineProperty(input, "tagName", { value: "QS-COMPOSER", configurable: true });
  try {
    input.dispatchEvent(event);
  } finally {
    delete input.tagName;
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => web.setTimeout(resolve, ms));
}

async function until(check: () => boolean, timeout: number): Promise<boolean> {
  for (let waited = 0; waited < timeout; waited += 40) {
    if (check()) return true;
    await wait(40);
  }
  return check();
}

/** The composer of the pane a chat element sits in: the nearest one sharing an ancestor with it. */
function composerNear(element: Dom): Dom {
  for (let node = element; node; node = node.parentElement) {
    const input = node.querySelector?.(COMPOSER);
    if (input) return input;
  }
  return null;
}

function mount(): () => void {
  const highlights = web.CSS?.highlights;
  const Highlight = web.Highlight;
  const style = web.document.createElement("style");
  style.textContent = PAGE_STYLE;
  web.document.head.appendChild(style);

  let pending: Passage | null = null;
  const ui = createUi({ comment: () => openNewComment(), copy: () => copySelection() });

  const setDraft = (range: Dom) => {
    if (!highlights || !Highlight) return;
    if (range) highlights.set(DRAFT_HIGHLIGHT, new Highlight(range));
    else highlights.delete(DRAFT_HIGHLIGHT);
  };

  // Where each note sits in the page. A cached range stays valid while its text nodes are mounted.
  const ranges = new Map<string, Dom>();
  const rangeOf = (transcript: Dom, note: Note) => {
    const cached = ranges.get(note.id);
    if (cached && cached.startContainer.isConnected && cached.endContainer.isConnected && !cached.collapsed) {
      if (transcript.contains(cached.startContainer)) return cached;
    }
    const found = findPassage(transcript, note.quote, note.messageId);
    if (found) ranges.set(note.id, found);
    else ranges.delete(note.id);
    return found;
  };

  // The badges sit above the whole page, so one is hidden when the app draws something over its
  // spot in the chat, such as a popover or a menu.
  const coveredOutside = (transcript: Dom, x: number, y: number) => {
    const top = (web.document.elementsFromPoint(x, y) as Dom[]).find((element) => !ui.owns(element));
    return !top || !transcript.contains(top);
  };

  const redraw = () => {
    const all: Dom[] = [];
    const spots: BadgeSpot[] = [];
    const taken = new Map<string, number>();
    for (const transcript of Array.from(web.document.querySelectorAll(TRANSCRIPT) as ArrayLike<Dom>)) {
      if (!isVisible(transcript)) continue;
      const agentId = agentIdOf(transcript);
      const notebook = notebookFor(agentId);
      if (!agentId || !notebook) continue;
      const box = transcript.getBoundingClientRect();
      notebook.get(agentId).forEach((note, index) => {
        const range = rangeOf(transcript, note);
        if (!range) return;
        all.push(range);
        const first = range.getClientRects()[0];
        if (!first || first.top < box.top || first.top > box.bottom - 8) return;
        // Notes on the same passage line their badges up instead of covering each other.
        const spot = `${Math.round(first.left)},${Math.round(first.top)}`;
        const stacked = taken.get(spot) ?? 0;
        taken.set(spot, stacked + 1);
        const left = first.left - 9 + stacked * 16;
        const top = first.top - 12;
        if (coveredOutside(transcript, left + 9, top + 9)) return;
        spots.push({
          key: note.id,
          label: String(index + 1),
          left,
          top,
          open: (rect) => void openEdit(notebook, agentId, note, range, rect),
        });
      });
    }
    if (highlights && Highlight) {
      if (all.length) highlights.set(HIGHLIGHT, new Highlight(...all));
      else highlights.delete(HIGHLIGHT);
    }
    ui.renderBadges(spots);
  };

  let frame = 0;
  const scheduleRedraw = () => {
    if (frame) return;
    frame = web.requestAnimationFrame(() => {
      frame = 0;
      redraw();
    });
  };
  runtime.redraw = scheduleRedraw;

  function openNewComment() {
    const passage = pending ?? readPassage();
    if (!passage) return;
    const notebook = notebookFor(passage.agentId);
    if (!notebook) return;
    pending = null;
    ui.hideToolbar();
    setDraft(passage.range);
    const rect = passage.range.getBoundingClientRect();
    web.getSelection()?.removeAllRanges();
    ui.openCard({
      quote: passage.quote,
      comment: "",
      rect,
      editing: false,
      images: [],
      submit(comment, images) {
        notebook.add(
          passage.agentId,
          { quote: passage.quote, comment, messageId: passage.messageId, role: passage.role },
          images,
        );
        composerNear(passage.transcript)?.focus({ preventScroll: true });
      },
      closed: () => setDraft(null),
    });
  }

  async function openEdit(notebook: Notebook, agentId: string, note: Note, range: Dom, rect: Dom) {
    const images: ImageBlob[] = note.images ? (await getImages(note.id)).slice(0, note.images) : [];
    setDraft(range);
    ui.openCard({
      quote: note.quote,
      comment: note.comment,
      rect,
      editing: true,
      images,
      submit: (comment, next) => notebook.update(agentId, note.id, comment, next),
      remove: () => notebook.remove(agentId, [note.id]),
      closed: () => setDraft(null),
    });
  }

  function copySelection() {
    const passage = pending ?? readPassage();
    ui.hideToolbar();
    pending = null;
    if (passage) void web.navigator.clipboard?.writeText(passage.quote);
  }

  const onMouseUp = (event: Dom) => {
    if (elementOf(event.target)?.closest("[data-quote-selection]")) return;
    web.setTimeout(() => {
      if (ui.cardOpen()) return;
      const passage = readPassage();
      pending = passage;
      if (!passage) return ui.hideToolbar();
      if (notebookFor(passage.agentId)) return placeToolbar();
      ui.hideToolbar();
      void findNotebook(passage.agentId).then((notebook) => {
        if (!notebook) console.warn("[quote-selection] no connected host knows agent", passage.agentId);
        else if (pending === passage && !ui.cardOpen()) placeToolbar();
      });
    }, 0);
  };
  /** Shows the toolbar by the selected passage, or hides it while the passage is scrolled away. */
  function placeToolbar() {
    if (!pending || !notebookFor(pending.agentId)) return;
    const rect = pending.range.getBoundingClientRect();
    const view = pending.transcript.getBoundingClientRect();
    const visible = rect.height > 0 && rect.bottom > view.top && rect.top < view.bottom;
    if (visible) ui.showToolbar(rect, view);
    else ui.hideToolbar();
  }
  const onSelectionChange = () => {
    if (web.getSelection()?.isCollapsed) {
      pending = null;
      ui.hideToolbar();
    }
  };
  const onKeyDown = (event: Dom) => {
    if (ui.toolbarOpen() && !ui.cardOpen()) {
      if (event.key === "Escape") {
        pending = null;
        return ui.hideToolbar();
      }
      const modified = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
      if (!modified && event.key?.toLowerCase() === "q" && !elementOf(event.target)?.closest(EDITABLE)) {
        event.preventDefault();
        event.stopPropagation();
        return openNewComment();
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.altKey && !event.isComposing && !sending) {
      const target = elementOf(event.target);
      if (target?.matches(COMPOSER)) attachToMessage(target, event);
    }
  };
  /** The send button is the composer's last button. */
  const onClick = (event: Dom) => {
    if (sending) return;
    const button = elementOf(event.target)?.closest("button, [role=button]");
    const root = button?.closest(COMPOSER_ROOT);
    if (!button || !root || isDisabled(button) || sendButtonOf(root) !== button) return;
    const input = root.querySelector(COMPOSER);
    if (input?.value.trim()) attachToMessage(input, event);
  };

  // There is no hook before a message is sent, so this runs ahead of the composer's own handler:
  // the notes are appended to the text the composer is about to send. A moment later an emptied
  // composer means the message went out with them; otherwise Enter did something else (a newline,
  // an autocomplete pick) and the notes are taken back out.
  function attachToMessage(input: Dom, event: Dom) {
    if (input.readOnly || input.disabled || input.value.trimStart().startsWith("/")) return;
    const agentId = agentIdOf(input);
    const notebook = notebookFor(agentId);
    if (!agentId || !notebook) return;
    const notes = notebook.get(agentId);
    if (notes.length === 0) return;
    // Images cannot be attached before the composer's own handler runs: hold the send, attach them,
    // then send again.
    if (imageCount(notes) > 0) {
      event.preventDefault();
      event.stopPropagation();
      void sendWithNotes(input, agentId, notebook).catch((error: unknown) =>
        console.error("[quote-selection] could not send annotations", error),
      );
      return;
    }
    const current: string = input.value;
    const gap = !current.trim() ? "" : current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    const block = gap + formatNotes(notes);
    insertAt(input, current.length, block);
    web.setTimeout(() => {
      const at = input.value.lastIndexOf(block);
      if (at >= 0) deleteRange(input, at, at + block.length);
      else
        notebook.remove(
          agentId,
          notes.map((note) => note.id),
        );
    }, 0);
  }

  /** True while the plugin presses send itself, so its own key and click handlers stand aside. */
  let sending = false;

  /**
   * Adds the notes to what the composer holds, their images as the composer's own attachments, and
   * presses send, so the message goes out (or is queued) and shows exactly like a typed one.
   * Resolves false, with the composer as it was, when the message did not go out.
   */
  async function sendWithNotes(input: Dom, agentId: string, notebook: Notebook): Promise<boolean> {
    const root = input.closest(COMPOSER_ROOT);
    const notes = notebook.get(agentId);
    if (!root || notes.length === 0 || input.readOnly || input.disabled) return false;
    if (input.value.trimStart().startsWith("/")) return false;
    const before = attachedImages(root);
    const images = await imagesOf(notes);
    if (images.length) {
      pasteImages(input, images);
      if (!(await until(() => attachedImages(root) >= before + images.length, 5000))) return false;
    }
    const current: string = input.value;
    const gap = !current.trim() ? "" : current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    const block = gap + formatNotes(notes, before + 1);
    insertAt(input, current.length, block);
    // Let the composer take the new text in, which enables its send button.
    await until(() => {
      const button = sendButtonOf(root);
      return !!button && !isDisabled(button);
    }, 1000);
    const button = sendButtonOf(root);
    if (button && !isDisabled(button)) {
      sending = true;
      try {
        button.click();
      } finally {
        sending = false;
      }
    }
    await wait(0);
    const at = input.value.lastIndexOf(block);
    if (at >= 0) {
      deleteRange(input, at, at + block.length);
      return false;
    }
    notebook.remove(
      agentId,
      notes.map((note) => note.id),
    );
    return true;
  }

  runtime.sendThroughComposer = async (agentId) => {
    const input = (Array.from(web.document.querySelectorAll(COMPOSER) as ArrayLike<Dom>)).find(
      (candidate) => isVisible(candidate) && agentIdOf(candidate) === agentId,
    );
    const notebook = notebookFor(agentId);
    return !!input && !!notebook && sendWithNotes(input, agentId, notebook);
  };

  // A chat that is streaming scrolls by itself, so the toolbar follows its passage.
  const onScroll = () => {
    if (!ui.cardOpen()) placeToolbar();
    scheduleRedraw();
  };
  const observer = new web.MutationObserver((records: Dom[]) => {
    if (records.some((record) => !ui.owns(record.target))) scheduleRedraw();
  });
  observer.observe(web.document.body, { childList: true, subtree: true, characterData: true });
  web.document.addEventListener("mouseup", onMouseUp);
  web.document.addEventListener("selectionchange", onSelectionChange);
  // On the window, ahead of the app's type-to-focus, which would move a typed Q into the composer.
  web.addEventListener("keydown", onKeyDown, true);
  web.document.addEventListener("click", onClick, true);
  web.addEventListener("scroll", onScroll, true);
  web.addEventListener("resize", scheduleRedraw);
  scheduleRedraw();

  return () => {
    observer.disconnect();
    web.document.removeEventListener("mouseup", onMouseUp);
    web.document.removeEventListener("selectionchange", onSelectionChange);
    web.removeEventListener("keydown", onKeyDown, true);
    web.document.removeEventListener("click", onClick, true);
    web.removeEventListener("scroll", onScroll, true);
    web.removeEventListener("resize", scheduleRedraw);
    if (frame) web.cancelAnimationFrame(frame);
    if (runtime.redraw === scheduleRedraw) runtime.redraw = null;
    runtime.sendThroughComposer = null;
    highlights?.delete(HIGHLIGHT);
    highlights?.delete(DRAFT_HIGHLIGHT);
    ui.dispose();
    style.remove();
  };
}
