// Images pasted into a comment. They are too heavy for the agent's metadata, which every client
// receives with each agent update, so they stay in this browser: in memory, and in IndexedDB to
// survive a reload. A note only records how many it has. Only the web client can paste them, so
// elsewhere the store is empty.

type Store = any;
// A browser Blob or File; the plugin typechecks without the DOM library.
export type ImageBlob = any;

const g = globalThis as Store;
const DB_NAME = "quote-selection";
const STORE = "images";

const cache = new Map<string, ImageBlob[]>();
let opening: Promise<Store> | null = null;

function database(): Promise<Store> {
  if (!g.indexedDB) return Promise.resolve(null);
  opening ??= new Promise((resolve) => {
    const request = g.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
  return opening;
}

async function run<T>(mode: "readonly" | "readwrite", act: (store: Store) => Store): Promise<T | undefined> {
  const db = await database();
  if (!db) return undefined;
  return new Promise((resolve) => {
    const request = act(db.transaction(STORE, mode).objectStore(STORE));
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => resolve(undefined);
  });
}

export function putImages(noteId: string, images: readonly ImageBlob[]): void {
  if (images.length === 0) return dropImages([noteId]);
  cache.set(noteId, [...images]);
  void run("readwrite", (store) => store.put([...images], noteId));
}

export async function getImages(noteId: string): Promise<ImageBlob[]> {
  const cached = cache.get(noteId);
  if (cached) return cached;
  const stored = (await run<ImageBlob[]>("readonly", (store) => store.get(noteId))) ?? [];
  cache.set(noteId, stored);
  return stored;
}

export function dropImages(noteIds: readonly string[]): void {
  for (const id of noteIds) {
    cache.delete(id);
    void run("readwrite", (store) => store.delete(id));
  }
}

/** Base64 without the data URL prefix, the form the agent API takes. */
export function toBase64(image: ImageBlob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new g.FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(image);
  });
}
