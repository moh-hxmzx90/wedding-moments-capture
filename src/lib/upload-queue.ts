import { supabase } from "@/integrations/supabase/client";
import { requestBackgroundSync } from "./register-sw";
import { toast } from "sonner";

export type QueueItemStatus =
  | "saving"
  | "queued"
  | "uploading"
  | "done"
  | "failed"
  | "rejected";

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
  /** Persisted queue lifecycle status. */
  status?: QueueItemStatus;
  /** Human-readable error when permanently failed/rejected. */
  error?: string;
}

export interface QueueItemView {
  id: string;
  media_type: "photo" | "video";
  status: QueueItemStatus;
  error?: string;
  created_at: number;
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
  isUploading: boolean;
  items: QueueItemView[];
};

type Listener = (s: QueueStatus) => void;

const queue: QueueItem[] = [];
const persistedIds = new Set<string>();
const doneTimers = new Map<string, number>();
const listeners = new Set<Listener>();
let offline = false;
let retrying = false;
let processing = false;
let isUploading = false;
let hydrated = false;
let hydrating: Promise<void> | null = null;
let retryAttempt = 0;
let lastDiagnosticAt = 0;

const RETRY_BASE_MS = 5000;
const RETRY_MAX_MS = 5 * 60 * 1000; // cap at 5 minutes
const DIAGNOSTIC_TOAST_MS = 30_000;
const DONE_DISPLAY_MS = 4000;

// --- Shared cross-context upload lock (foreground + service worker) ---
const INSTANCE_ID = `fg-${newQueueId()}`;
const LOCK_DB_NAME = "wedding_upload_lock";
const LOCK_STORE = "lock";
const LOCK_KEY = "shared";
const LOCK_NAME = "wedding-upload-queue-lock";
const LOCK_TTL_MS = 45_000;
const LOCK_HEARTBEAT_MS = 15_000;

interface SharedLockRecord {
  id: string;
  isUploading: boolean;
  owner: string | null;
  itemId: string | null;
  updatedAt: number;
}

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
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

function openLockDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(LOCK_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(LOCK_STORE)) {
        db.createObjectStore(LOCK_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

function toPersistedItem(item: QueueItem, statusOverride?: QueueItemStatus): QueueItem {
  return {
    id: item.id,
    blob: item.blob,
    guest_id: item.guest_id,
    event_id: item.event_id,
    media_type: item.media_type,
    content_type: item.content_type,
    ext: item.ext,
    storage_uploaded: item.storage_uploaded,
    storage_path: item.storage_path,
    created_at: item.created_at,
    status: statusOverride ?? item.status ?? "queued",
    ...(item.error ? { error: item.error } : {}),
  };
}

async function idbPut(item: QueueItem, statusOverride?: QueueItemStatus) {
  let db: IDBDatabase | null = null;
  try {
    db = await openDB();
    const record = toPersistedItem(item, statusOverride);
    await new Promise<void>((res, rej) => {
      const tx = db!.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
    persistedIds.add(item.id);
  } catch {
    /* storage unavailable — keep in-memory only */
  } finally {
    db?.close();
  }
}

async function idbDelete(id: string) {
  let db: IDBDatabase | null = null;
  try {
    db = await openDB();
    await new Promise<void>((res, rej) => {
      const tx = db!.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
    persistedIds.delete(id);
  } catch {
    /* ignore */
  } finally {
    db?.close();
  }
}

async function idbGet(id: string): Promise<QueueItem | undefined> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDB();
    return await new Promise<QueueItem | undefined>((res, rej) => {
      const tx = db!.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(id);
      req.onsuccess = () => res(req.result as QueueItem | undefined);
      req.onerror = () => rej(req.error);
    });
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

async function idbGetAll(): Promise<QueueItem[]> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDB();
    return await new Promise<QueueItem[]>((res, rej) => {
      const tx = db!.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => res((req.result as QueueItem[]) ?? []);
      req.onerror = () => rej(req.error);
    });
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

async function setIdbUploadLock(
  uploading: boolean,
  itemId: string | null,
  force = false,
): Promise<boolean> {
  let db: IDBDatabase | null = null;
  try {
    db = await openLockDB();
    return await new Promise<boolean>((res, rej) => {
      const tx = db!.transaction(LOCK_STORE, "readwrite");
      const store = tx.objectStore(LOCK_STORE);
      const getReq = store.get(LOCK_KEY);
      let acquired = true;

      getReq.onsuccess = () => {
        const existing = getReq.result as SharedLockRecord | undefined;
        const now = Date.now();
        if (uploading) {
          const heldByOther =
            !force &&
            existing?.isUploading === true &&
            existing.owner !== INSTANCE_ID &&
            now - (existing.updatedAt ?? 0) < LOCK_TTL_MS;
          if (heldByOther) {
            acquired = false;
            return;
          }
          store.put({
            id: LOCK_KEY,
            isUploading: true,
            owner: INSTANCE_ID,
            itemId,
            updatedAt: now,
          } satisfies SharedLockRecord);
        } else if (!existing || existing.owner === INSTANCE_ID || force) {
          store.put({
            id: LOCK_KEY,
            isUploading: false,
            owner: null,
            itemId: null,
            updatedAt: 0,
          } satisfies SharedLockRecord);
        }
      };

      tx.oncomplete = () => res(acquired);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  } catch {
    // If IndexedDB lock store is unavailable, fall back to in-memory lock only.
    return true;
  } finally {
    db?.close();
  }
}

async function runWithUploadLock<T>(
  itemId: string,
  fn: () => Promise<T>,
): Promise<{ locked: true } | { locked: false; value: T }> {
  if (isUploading) return { locked: true };

  const locksApi = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locksApi?.request) {
    return await locksApi.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
      if (!lock) return { locked: true };
      isUploading = true;
      await setIdbUploadLock(true, itemId, true);
      const heartbeat = setInterval(() => {
        void setIdbUploadLock(true, itemId, true);
      }, LOCK_HEARTBEAT_MS);
      try {
        const value = await fn();
        return { locked: false, value };
      } finally {
        clearInterval(heartbeat);
        isUploading = false;
        await setIdbUploadLock(false, null, true);
      }
    });
  }

  // Fallback for environments without navigator.locks: atomic IDB boolean lock
  const acquired = await setIdbUploadLock(true, itemId, false);
  if (!acquired) return { locked: true };

  isUploading = true;
  const heartbeat = setInterval(() => {
    void setIdbUploadLock(true, itemId, true);
  }, LOCK_HEARTBEAT_MS);
  try {
    const value = await fn();
    return { locked: false, value };
  } finally {
    clearInterval(heartbeat);
    isUploading = false;
    await setIdbUploadLock(false, null, false);
  }
}

function isActiveStatus(status: QueueItemStatus | undefined): boolean {
  return status !== "done" && status !== "failed" && status !== "rejected";
}

function buildStatus(): QueueStatus {
  const activeCount = queue.reduce((acc, item) => acc + (isActiveStatus(item.status) ? 1 : 0), 0);
  const hasActive = activeCount > 0;
  return {
    count: activeCount,
    offline: offline && hasActive,
    retrying: retrying && hasActive && !offline,
    isUploading,
    items: queue.map((item) => ({
      id: item.id,
      media_type: item.media_type === "video" ? "video" : "photo",
      status: item.status ?? "queued",
      error: item.error,
      created_at: item.created_at ?? 0,
    })),
  };
}

function emit() {
  const s = buildStatus();
  listeners.forEach((l) => l(s));
}

function scheduleDoneRemoval(id: string) {
  const existingTimer = doneTimers.get(id);
  if (existingTimer) window.clearTimeout(existingTimer);
  const timer = window.setTimeout(() => {
    doneTimers.delete(id);
    const index = queue.findIndex((item) => item.id === id && item.status === "done");
    if (index >= 0) {
      queue.splice(index, 1);
      emit();
    }
  }, DONE_DISPLAY_MS);
  doneTimers.set(id, timer);
}

function markItemDone(id: string) {
  const item = queue.find((q) => q.id === id);
  if (item) {
    item.status = "done";
    delete item.error;
  }
  void idbDelete(id);
  offline = false;
  retrying = false;
  retryAttempt = 0;
  emit();
  if (item && typeof window !== "undefined") {
    scheduleDoneRemoval(id);
  }
}

function markItemFailed(id: string, message: string, status: "failed" | "rejected" = "failed") {
  const item = queue.find((q) => q.id === id);
  if (item) {
    item.status = status;
    item.error = message;
  }
  emit();
}

async function hydrate() {
  if (hydrated) return;
  if (hydrating) return hydrating;
  hydrating = (async () => {
    const items = await idbGetAll();
    for (const it of items) {
      persistedIds.add(it.id);
      if (!queue.some((q) => q.id === it.id)) {
        queue.push({
          ...it,
          status: it.status && it.status !== "saving" && it.status !== "uploading" ? it.status : "queued",
        });
      }
    }
    sortQueue();
    hydrated = true;
    emit();
    if (queue.some((it) => isActiveStatus(it.status))) {
      void processLoop();
    }
  })();
  return hydrating;
}

export function subscribeQueue(l: Listener): () => void {
  listeners.add(l);
  l(buildStatus());
  if (!hydrated) void hydrate();
  return () => {
    listeners.delete(l);
  };
}

export function getIsUploading(): boolean {
  return isUploading;
}

export function dismissFailedItem(id: string) {
  const index = queue.findIndex(
    (item) => item.id === id && (item.status === "failed" || item.status === "rejected"),
  );
  if (index >= 0) queue.splice(index, 1);
  void idbDelete(id);
  emit();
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
    status: "saving",
  };
  queue.push(item);
  emit();

  // Persist to IndexedDB BEFORE any network attempt.
  await idbPut(item, "queued");
  item.status = "queued";
  sortQueue();
  emit();

  void requestBackgroundSync();
  if (!processing) {
    void processLoop();
  }
}

function getErrorStatus(err: unknown): string | number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const value = err as Record<string, unknown>;
  const direct =
    (value.statusCode as string | number | undefined) ??
    (value.status as string | number | undefined);
  if (direct !== undefined) return direct;
  if (value.originalError && typeof value.originalError === "object") {
    const orig = value.originalError as Record<string, unknown>;
    return (
      (orig.statusCode as string | number | undefined) ??
      (orig.status as string | number | undefined)
    );
  }
  return undefined;
}

function getErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const code = (err as Record<string, unknown>).code;
  return typeof code === "string" ? code : undefined;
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

function isPermanentUploadError(err: unknown): boolean {
  const rawStatus = getErrorStatus(err);
  if (rawStatus !== undefined) {
    const status = Number(rawStatus);
    if (Number.isFinite(status) && status >= 400 && status < 500 && status !== 408 && status !== 429 && status !== 409) {
      return true;
    }
  }
  const code = getErrorCode(err);
  if (code && /^(22|23|42|P0|PGRST)/i.test(code)) {
    return true;
  }
  return false;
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

  const numStatus = status !== undefined ? Number(status) : NaN;
  const shouldToast =
    numStatus === 400 ||
    numStatus === 403 ||
    numStatus === 413 ||
    numStatus === 415 ||
    numStatus === 422 ||
    numStatus === 500 ||
    isPermanentUploadError(err);
  const now = Date.now();
  if (shouldToast && now - lastDiagnosticAt > DIAGNOSTIC_TOAST_MS) {
    lastDiagnosticAt = now;
    toast.error(`Upload blocked${status !== undefined ? ` (${status})` : ""}: ${message}`);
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
    await idbPut(item, "queued");
  }
  // Record metadata through the SECURITY DEFINER RPC — direct writes on
  // public.photos are locked down to admins by RLS.
  const { error: rpcErr, status: rpcStatus } = await supabase.rpc("upload_photo_secure", {
    _guest_id: item.guest_id,
    _event_id: item.event_id,
    _storage_url: path,
    _media_type: item.media_type ?? "photo",
  } as never);
  if (rpcErr) {
    throw Object.assign(new Error(rpcErr.message), rpcErr, { status: rpcStatus });
  }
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

function nextQueuedItem(): QueueItem | undefined {
  return queue.find((item) => item.status === "queued" || item.status === undefined);
}

async function processLoop() {
  if (processing) return;
  processing = true;
  try {
    await hydrate();
    sortQueue();
    while (true) {
      const item = nextQueuedItem();
      if (!item) break;

      let uploadError: unknown = null;
      let outcome: "uploaded" | "already_done" | "already_failed" | "error" | "locked" = "locked";

      const lockResult = await runWithUploadLock(item.id, async () => {
        // Re-verify state after acquiring lock in case the Service Worker finished it.
        if (item.status !== "queued" && item.status !== undefined) {
          outcome = item.status === "done" ? "already_done" : "already_failed";
          return;
        }
        if (persistedIds.has(item.id)) {
          const idbItem = await idbGet(item.id);
          if (!idbItem) {
            markItemDone(item.id);
            outcome = "already_done";
            return;
          }
          if (idbItem.status === "failed" || idbItem.status === "rejected") {
            markItemFailed(item.id, idbItem.error ?? "Upload rejected", idbItem.status);
            outcome = "already_failed";
            return;
          }
        }

        item.status = "uploading";
        emit();
        try {
          await uploadOne(item);
          markItemDone(item.id);
          outcome = "uploaded";
        } catch (err) {
          uploadError = err;
          outcome = "error";
        }
      });

      if (lockResult.locked || outcome === "locked") {
        // Another context (Service Worker or another tab) holds the shared lock.
        // Wait briefly without altering retryAttempt or blocking permanently.
        await new Promise<void>((r) => {
          wakeSleep = r;
          setTimeout(r, 1500);
        });
        wakeSleep = null;
        continue;
      }

      if (outcome === "error") {
        if (isPermanentUploadError(uploadError)) {
          const message = getErrorMessage(uploadError);
          item.status = "failed";
          item.error = message;
          await idbPut(item, "failed");
          reportUploadFailure(uploadError, item);
          emit();
          // Skip immediately so permanently failed items never block the queue.
          continue;
        }

        item.status = "queued";
        reportUploadFailure(uploadError, item);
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
      markItemDone(event.data.itemId);
    }
    if (event.data?.type === "wedding-upload-queue:item-failed" && event.data.itemId) {
      markItemFailed(event.data.itemId, event.data.message ?? "Upload rejected", "failed");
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
      (wakeLock as any)?.addEventListener?.("release", () => {
        wakeLock = null;
      });
    } else if (!pending && wakeLock) {
      const l = wakeLock;
      wakeLock = null;
      await l.release();
    }
  } catch {
    /* unsupported or denied */
  }
}
const BEFORE_UNLOAD_MSG =
  "Keep this page open until your memories finish uploading.";
function onBeforeUnload(e: BeforeUnloadEvent) {
  e.preventDefault();
  e.returnValue = BEFORE_UNLOAD_MSG;
  return BEFORE_UNLOAD_MSG;
}
if (typeof window !== "undefined") {
  let guarded = false;
  listeners.add((s) => {
    const pending = s.count > 0;
    if (pending && !guarded) {
      window.addEventListener("beforeunload", onBeforeUnload);
      guarded = true;
    }
    if (!pending && guarded) {
      window.removeEventListener("beforeunload", onBeforeUnload);
      guarded = false;
    }
    void syncWakeLock(pending);
  });
  window.addEventListener("pagehide", () => {
    if (queue.some((it) => isActiveStatus(it.status))) void requestBackgroundSync();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void syncWakeLock(queue.some((it) => isActiveStatus(it.status)));
    }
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
