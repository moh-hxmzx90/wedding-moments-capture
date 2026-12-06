// Minimal service worker: upload queue Background Sync only.
// No fetch interception, no app-shell caching — safe for the wedding PWA.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const DB_NAME = "wedding_upload_queue";
const STORE = "photos";
const BUCKET = "wedding-photos";
const FALLBACK_SUPABASE_URL = "https://turbwvzntrejaitvuqjo.supabase.co";
const FALLBACK_PUBLISHABLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InR1cmJ3dnpudHJlamFpdHZ1cWpvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQxOTYzNTQsImV4cCI6MjA5OTc3MjM1NH0.7iUcfqK8VXL4AKN5ou4e4F3s_LMGkju9U2Zj6c0Azek";

const LOCK_DB_NAME = "wedding_upload_lock";
const LOCK_STORE = "lock";
const LOCK_KEY = "shared";
const LOCK_NAME = "wedding-upload-queue-lock";
const LOCK_TTL_MS = 45000;
const LOCK_HEARTBEAT_MS = 15000;
const INSTANCE_ID = `sw-${self.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;

let supabaseUrl = FALLBACK_SUPABASE_URL;
let publishableKey = FALLBACK_PUBLISHABLE_KEY;
let flushing = false;
let isUploading = false;

async function notifyClients(type, payload = {}) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
  for (const client of clients) client.postMessage({ type, ...payload });
}

async function hasVisibleClient() {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
  return clients.some((client) => client.visibilityState === "visible" || client.focused);
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME);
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

function openLockDB() {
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

async function idbGetAll() {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function idbGet(id) {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function idbDelete(id) {
  const db = await openDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function idbPut(item) {
  const db = await openDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function setIdbUploadLock(uploading, itemId, force = false) {
  let db = null;
  try {
    db = await openLockDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(LOCK_STORE, "readwrite");
      const store = tx.objectStore(LOCK_STORE);
      const getReq = store.get(LOCK_KEY);
      let acquired = true;

      getReq.onsuccess = () => {
        const existing = getReq.result;
        const now = Date.now();
        if (uploading) {
          const heldByOther =
            !force &&
            existing &&
            existing.isUploading === true &&
            existing.owner !== INSTANCE_ID &&
            now - (existing.updatedAt || 0) < LOCK_TTL_MS;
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
          });
        } else if (!existing || existing.owner === INSTANCE_ID || force) {
          store.put({
            id: LOCK_KEY,
            isUploading: false,
            owner: null,
            itemId: null,
            updatedAt: 0,
          });
        }
      };

      tx.oncomplete = () => resolve(acquired);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    return true;
  } finally {
    if (db) db.close();
  }
}

async function runWithUploadLock(itemId, fn) {
  if (isUploading) return { locked: true };

  if (self.navigator && self.navigator.locks && self.navigator.locks.request) {
    return await self.navigator.locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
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

function encodePath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

async function parseError(response) {
  const text = await response.text().catch(() => "");
  try {
    const json = JSON.parse(text);
    return json.message || json.error || text || response.statusText;
  } catch {
    return text || response.statusText;
  }
}

function isPermanentHttpStatus(status) {
  const code = Number(status);
  return Number.isFinite(code) && code >= 400 && code < 500 && code !== 408 && code !== 429 && code !== 409;
}

async function uploadOne(item) {
  if (!item || !item.id || !item.blob || !item.guest_id || !item.event_id) return;

  const ext = item.ext || "jpg";
  const contentType = item.content_type || "image/jpeg";
  const path = item.storage_path || `${item.event_id}/${item.guest_id}/${item.id}.${ext}`;
  const authHeaders = {
    apikey: publishableKey,
    ...(publishableKey.startsWith("sb_publishable_") || publishableKey.startsWith("sb_secret_")
      ? {}
      : { Authorization: `Bearer ${publishableKey}` }),
  };
  if (!item.storage_uploaded) {
    const uploadResponse = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${encodePath(path)}`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": contentType,
        "x-upsert": "false",
      },
      body: item.blob,
    });

    if (!uploadResponse.ok) {
      const msg = await parseError(uploadResponse);
      const dup = uploadResponse.status === 409 || /exist|duplicate/i.test(msg);
      if (!dup) {
        const err = new Error(`Storage ${uploadResponse.status}: ${msg}`);
        err.status = uploadResponse.status;
        throw err;
      }
    }
    item.storage_uploaded = true;
    item.storage_path = path;
    await idbPut(item);
  }

  const rpcResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/upload_photo_secure`, {
    method: "POST",
    headers: {
      ...authHeaders,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      _guest_id: item.guest_id,
      _event_id: item.event_id,
      _storage_url: path,
      _media_type: item.media_type || "photo",
    }),
  });

  if (!rpcResponse.ok) {
    const err = new Error(`RPC ${rpcResponse.status}: ${await parseError(rpcResponse)}`);
    err.status = rpcResponse.status;
    throw err;
  }
}

async function flushQueue({ allowWhenVisible = false } = {}) {
  if (flushing) return true;
  if (!allowWhenVisible && (await hasVisibleClient())) {
    await notifyClients("resume-upload-queue");
    return true;
  }

  flushing = true;
  try {
    const items = (await idbGetAll())
      .filter((item) => item && item.status !== "failed" && item.status !== "rejected" && item.status !== "done")
      .sort(
        (a, b) =>
          (a.media_type === "video") - (b.media_type === "video") ||
          (a.created_at || 0) - (b.created_at || 0),
      );

    for (const item of items) {
      let uploadError = null;
      let outcome = "locked";

      const lockResult = await runWithUploadLock(item.id, async () => {
        const latest = await idbGet(item.id);
        if (!latest || latest.status === "failed" || latest.status === "rejected" || latest.status === "done") {
          outcome = "skipped";
          return;
        }
        try {
          await uploadOne(latest);
          await idbDelete(latest.id);
          await notifyClients("wedding-upload-queue:item-uploaded", { itemId: latest.id });
          outcome = "uploaded";
        } catch (err) {
          uploadError = err;
          outcome = "error";
        }
      });

      if (lockResult.locked || outcome === "locked") {
        // Foreground is currently holding the shared upload lock; do not upload simultaneously.
        return false;
      }

      if (outcome === "error") {
        const message = uploadError instanceof Error ? uploadError.message : String(uploadError);
        const status = uploadError && typeof uploadError === "object" ? uploadError.status : undefined;
        if (isPermanentHttpStatus(status)) {
          item.status = "failed";
          item.error = message;
          await idbPut(item);
          await notifyClients("wedding-upload-queue:item-failed", {
            itemId: item.id,
            message,
            status,
          });
          // Skip permanently rejected item so it stops blocking the rest of the queue.
          continue;
        }

        await notifyClients("wedding-upload-queue:error", {
          itemId: item?.id,
          message,
        });
        return false;
      }
    }
    return true;
  } finally {
    flushing = false;
  }
}

self.addEventListener("sync", (event) => {
  if (event.tag === "wedding-upload-queue") {
    event.waitUntil(
      flushQueue().then((ok) => {
        if (!ok) throw new Error("wedding_upload_queue_retry_needed");
      }),
    );
  }
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "wedding-upload-queue:config") {
    if (event.data.supabaseUrl) supabaseUrl = event.data.supabaseUrl;
    if (event.data.publishableKey) publishableKey = event.data.publishableKey;
  }
  if (event.data?.type === "wedding-upload-queue:flush") {
    event.waitUntil(flushQueue());
  }
  if (event.data && event.data.type === "ping") {
    event.source && event.source.postMessage({ type: "pong" });
  }
});
