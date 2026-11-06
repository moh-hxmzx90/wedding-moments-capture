import { supabase } from "@/integrations/supabase/client";
import { requestBackgroundSync } from "./register-sw";
import { toast } from "sonner";

export interface QueueItem {
  id: string;
  blob: Blob;
  guest_id: string;
  event_id: string;
  /** 'photo' (default) or 'video' */
  media_type?: "photo" | "video";
  /** MIME type for the storage upload, defaults to image/jpeg */
  content_type?: string;
  /** File extension without the dot, defaults to jpg */
  ext?: string;
  /** Two-phase commit checkpoint: true once the binary is in Storage. */
  storage_uploaded?: boolean;
  /** Deterministic storage path (set on first attempt, reused on retries). */
  storage_path?: string;
  created_at?: number;
}

export function newQueueId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export type QueueStatus = {
  count: number;
  offline: boolean;
  retrying: boolean;
};

type Listener = (s: QueueStatus) => void;

const queue: QueueItem[] = [];
const listeners = new Set<Listener>();
let offline = false;
let retrying = false;
let processing = false;
let hydrated = false;
let hydrating: Promise<void> | null = null;
let retryAttempt = 0;
let lastDiagnosticAt = 0;
const RETRY_BASE_MS = 5000;
const RETRY_MAX_MS = 5 * 60 * 1000; // cap at 5 minutes
const DIAGNOSTIC_TOAST_MS = 30_000;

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
    for (const it of items) if (!queue.some((q) => q.id === it.id)) queue.push(it);
    sortQueue();
    hydrated = true;
    emit();
    if (queue.length > 0) void processLoop();
  })();
  return hydrating;
}

function emit() {
  const hasItems = queue.length > 0;
  const s: QueueStatus = {
    count: queue.length,
    offline: offline && hasItems,
    retrying: retrying && hasItems && !offline,
  };
  listeners.forEach((l) => l(s));
}

function removeQueuedItem(id: string) {
  const index = queue.findIndex((item) => item.id === id);
  if (index >= 0) queue.splice(index, 1);
  void idbDelete(id);
  offline = false;
  retrying = false;
  retryAttempt = 0;
  emit();
}

export function subscribeQueue(l: Listener): () => void {
  listeners.add(l);
  l({
    count: queue.length,
    offline: offline && queue.length > 0,
    retrying: retrying && queue.length > 0 && !offline,
  });
  if (!hydrated) void hydrate();
  return () => {
    listeners.delete(l);
  };
}

function sortQueue() {
  // Fast lane: photos first, then videos; FIFO within each lane.
  queue.sort((a, b) => {
    const av = a.media_type === "video" ? 1 : 0;
    const bv = b.media_type === "video" ? 1 : 0;
    if (av !== bv) return av - bv;
    return (a.created_at ?? 0) - (b.created_at ?? 0);
  });
}

export async function enqueuePhoto(input: QueueItem) {
  const ext = input.ext ?? "jpg";
  const item: QueueItem = {
    ...input,
    ext,
    storage_uploaded: false,
    storage_path: input.storage_path ?? `${input.event_id}/${input.guest_id}/${input.id}.${ext}`,
    created_at: input.created_at ?? Date.now(),
  };
  queue.push(item);
  emit();
  // Persist to IndexedDB BEFORE any network attempt.
  await idbPut(item);
  void requestBackgroundSync();
  if (!processing) {
    sortQueue();
    void processLoop();
  }
}

function getErrorStatus(err: unknown): string | number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const value = err as Record<string, unknown>;
  return value.statusCode as string | number | undefined ?? value.status as string | number | undefined;
}

function getErrorMessage(err: unknown): string {
  if (!err) return "Upload failed";
  if (err instanceof Error) return err.message;
  if (typeof err === "object") {
    const value = err as Record<string, unknown>;
    return String(value.message ?? value.error ?? value.code ?? "Upload failed");
  }
  return String(err);
}

function reportUploadFailure(err: unknown, item: QueueItem) {
  const status = getErrorStatus(err);
  const message = getErrorMessage(err);
  console.error("[upload-queue] Supabase upload failed", {
    status,
    message,
    itemId: item.id,
    eventId: item.event_id,
    guestId: item.guest_id,
    size: item.blob.size,
    error: err,
  });

  const shouldToast = status === 400 || status === "400" || status === 403 || status === "403" || status === 500 || status === "500";
  const now = Date.now();
  if (shouldToast && now - lastDiagnosticAt > DIAGNOSTIC_TOAST_MS) {
    lastDiagnosticAt = now;
    toast.error(`Upload blocked (${status}): ${message}`);
  }
}

async function uploadOne(item: QueueItem): Promise<void> {
  const ext = item.ext ?? "jpg";
  const contentType = item.content_type ?? "image/jpeg";
  const path = item.storage_path ?? `${item.event_id}/${item.guest_id}/${item.id}.${ext}`;
  // Phase A: binary upload (skipped if a previous attempt already landed it).
  if (!item.storage_uploaded) {
    const { error: upErr } = await supabase.storage
      .from("wedding-photos")
      .upload(path, item.blob, { contentType, upsert: false });
    // Deterministic path: "already exists" means a prior attempt succeeded.
    const dup = upErr && /exist|duplicate|409/i.test(`${getErrorMessage(upErr)} ${getErrorStatus(upErr) ?? ""}`);
    if (upErr && !dup) throw upErr;
    item.storage_uploaded = true;
    item.storage_path = path;
    await idbPut(item);
  }
  // Record metadata through the SECURITY DEFINER RPC — direct writes on
  // public.photos are locked down to admins by RLS.
  const { error: rpcErr } = await supabase.rpc("upload_photo_secure", {
    _guest_id: item.guest_id,
    _event_id: item.event_id,
    _storage_url: path,
    _media_type: item.media_type ?? "photo",
  } as never);
  if (rpcErr) throw rpcErr;
}

async function checkOnline(): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3500);
    // Lightweight ping to the Supabase project (HEAD to REST root). Any HTTP
    // response — even 401/404 — means the network is reachable.
    const url = `${(import.meta as any).env?.VITE_SUPABASE_URL ?? ""}/auth/v1/health`;
    if (!url) return true;
    await fetch(url, { method: "GET", mode: "no-cors", cache: "no-store", signal: ctrl.signal });
    clearTimeout(t);
    return true;
  } catch {
    return typeof navigator !== "undefined" ? !!navigator.onLine : true;
  }
}

let wakeSleep: (() => void) | null = null;
/** Interrupt any backoff sleep and drain immediately. */
function kick() {
  retryAttempt = 0;
  wakeSleep?.();
  void processLoop();
}

async function processLoop() {
  if (processing) return;
  processing = true;
  try {
    await hydrate();
    sortQueue();
    while (queue.length > 0) {
      const item = queue[0];
      try {
        await uploadOne(item);
        queue.shift();
        void idbDelete(item.id);
        offline = false;
        retrying = false;
        retryAttempt = 0;
        emit();
      } catch (err) {
        reportUploadFailure(err, item);
        const online = await checkOnline();
        offline = !online;
        retrying = online;
        emit();
        // Ask the SW to wake us up when the OS thinks connectivity is back.
        void requestBackgroundSync();
        const wait = nextBackoffMs(retryAttempt);
        retryAttempt = Math.min(retryAttempt + 1, 10);
        await new Promise<void>((r) => {
          wakeSleep = r;
          setTimeout(r, wait);
        });
        wakeSleep = null;
      }
    }
    offline = false;
    retrying = false;
    retryAttempt = 0;
    emit();
  } finally {
    processing = false;
  }
}

if (typeof window !== "undefined") {
  void hydrate();
  navigator.serviceWorker?.addEventListener("message", (event) => {
    if (event.data?.type === "wedding-upload-queue:item-uploaded" && event.data.itemId) {
      removeQueuedItem(event.data.itemId);
    }
    if (event.data?.type === "wedding-upload-queue:error") {
      console.error("[upload-queue] Background sync failed", event.data);
      if (event.data.message && Date.now() - lastDiagnosticAt > DIAGNOSTIC_TOAST_MS) {
        lastDiagnosticAt = Date.now();
        toast.error(`Background upload blocked: ${event.data.message}`);
      }
    }
  });
  window.addEventListener("online", () => {
    offline = false;
    retryAttempt = 0;
    emit();
    kick();
  });
  window.addEventListener("offline", () => {
    offline = true;
    emit();
  });
  // When the tab returns to the foreground, kick the loop immediately.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      retryAttempt = 0;
      kick();
    }
  });
  window.addEventListener("focus", () => {
    retryAttempt = 0;
    kick();
  });
}

// --- Tab-close guard + screen wake lock while uploads are pending ---
let wakeLock: { release: () => Promise<void> } | null = null;
async function syncWakeLock(pending: boolean) {
  try {
    const nav = navigator as any;
    if (pending && !wakeLock && nav.wakeLock && document.visibilityState === "visible") {
      wakeLock = await nav.wakeLock.request("screen");
      (wakeLock as any)?.addEventListener?.("release", () => { wakeLock = null; });
    } else if (!pending && wakeLock) {
      const l = wakeLock; wakeLock = null; await l.release();
    }
  } catch { /* unsupported or denied */ }
}
const BEFORE_UNLOAD_MSG = "Your wedding photos/videos are still uploading. Stay on this page for a few seconds so they finish!";
function onBeforeUnload(e: BeforeUnloadEvent) {
  e.preventDefault();
  e.returnValue = BEFORE_UNLOAD_MSG;
  return BEFORE_UNLOAD_MSG;
}
if (typeof window !== "undefined") {
  let guarded = false;
  listeners.add((s) => {
    const pending = s.count > 0;
    if (pending && !guarded) { window.addEventListener("beforeunload", onBeforeUnload); guarded = true; }
    if (!pending && guarded) { window.removeEventListener("beforeunload", onBeforeUnload); guarded = false; }
    void syncWakeLock(pending);
  });
  window.addEventListener("pagehide", () => { if (queue.length > 0) void requestBackgroundSync(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void syncWakeLock(queue.length > 0);
  });
}

export function resumeQueue() {
  retryAttempt = 0;
  kick();
}

export function processUploadQueue() {
  retryAttempt = 0;
  kick();
}