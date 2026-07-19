import { supabase } from "@/integrations/supabase/client";
import { requestBackgroundSync } from "./register-sw";

export interface QueueItem {
  id: string;
  blob: Blob;
  guest_id: string;
  event_id: string;
}

export type QueueStatus = {
  count: number;
  offline: boolean;
};

type Listener = (s: QueueStatus) => void;

const queue: QueueItem[] = [];
const listeners = new Set<Listener>();
let offline = false;
let processing = false;
let hydrated = false;
let hydrating: Promise<void> | null = null;
let retryAttempt = 0;
const RETRY_BASE_MS = 5000;
const RETRY_MAX_MS = 5 * 60 * 1000; // cap at 5 minutes

function nextBackoffMs(attempt: number): number {
  const exp = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);
  // full jitter to avoid thundering herd across tabs
  return Math.round(Math.random() * exp);
}

// --- IndexedDB persistence ---
const DB_NAME = "wedding_upload_queue";
const STORE = "photos";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(item: QueueItem) {
  try {
    const db = await openDB();
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(item);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch {
    /* storage unavailable — keep in-memory only */
  }
}

async function idbDelete(id: string) {
  try {
    const db = await openDB();
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch { /* ignore */ }
}

async function idbGetAll(): Promise<QueueItem[]> {
  try {
    const db = await openDB();
    return await new Promise<QueueItem[]>((res, rej) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => res((req.result as QueueItem[]) ?? []);
      req.onerror = () => rej(req.error);
    });
  } catch {
    return [];
  }
}

async function hydrate() {
  if (hydrated) return;
  if (hydrating) return hydrating;
  hydrating = (async () => {
    const items = await idbGetAll();
    for (const it of items) queue.push(it);
    hydrated = true;
    emit();
    if (queue.length > 0) void processLoop();
  })();
  return hydrating;
}

function emit() {
  const s: QueueStatus = { count: queue.length, offline: offline && queue.length > 0 };
  listeners.forEach((l) => l(s));
}

export function subscribeQueue(l: Listener): () => void {
  listeners.add(l);
  l({ count: queue.length, offline: offline && queue.length > 0 });
  if (!hydrated) void hydrate();
  return () => {
    listeners.delete(l);
  };
}

export function enqueuePhoto(item: QueueItem) {
  queue.push(item);
  void idbPut(item);
  emit();
  void processLoop();
}

async function uploadOne(item: QueueItem): Promise<void> {
  const path = `${item.event_id}/${item.guest_id}/${Date.now()}-${item.id}.jpg`;
  const { error: upErr } = await supabase.storage
    .from("wedding-photos")
    .upload(path, item.blob, { contentType: "image/jpeg", upsert: false });
  if (upErr) throw upErr;
  // Record metadata through the SECURITY DEFINER RPC — direct writes on
  // public.photos are locked down to admins by RLS.
  const { error: rpcErr } = await supabase.rpc("upload_photo_secure", {
    _guest_id: item.guest_id,
    _event_id: item.event_id,
    _storage_url: path,
  });
  if (rpcErr) throw rpcErr;
}

async function processLoop() {
  if (processing) return;
  processing = true;
  try {
    await hydrate();
    while (queue.length > 0) {
      const item = queue[0];
      try {
        await uploadOne(item);
        queue.shift();
        void idbDelete(item.id);
        offline = false;
        retryAttempt = 0;
        emit();
      } catch (err) {
        offline = true;
        emit();
        // Ask the SW to wake us up when the OS thinks connectivity is back.
        void requestBackgroundSync();
        const wait = nextBackoffMs(retryAttempt);
        retryAttempt = Math.min(retryAttempt + 1, 10);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    offline = false;
    retryAttempt = 0;
    emit();
  } finally {
    processing = false;
  }
}

if (typeof window !== "undefined") {
  void hydrate();
  window.addEventListener("online", () => {
    offline = false;
    retryAttempt = 0;
    emit();
    void processLoop();
  });
  window.addEventListener("offline", () => {
    offline = true;
    emit();
  });
  // When the tab returns to the foreground, kick the loop immediately.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void processLoop();
  });
}

export function resumeQueue() {
  void processLoop();
}