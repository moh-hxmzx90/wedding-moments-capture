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

let supabaseUrl = FALLBACK_SUPABASE_URL;
let publishableKey = FALLBACK_PUBLISHABLE_KEY;
let flushing = false;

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
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll() {
  const db = await openDB();
  return await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => { resolve(req.result || []); db.close(); };
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(id) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  });
}

async function idbPut(item) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(item);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  });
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
    if (!dup) throw new Error(`Storage ${uploadResponse.status}: ${msg}`);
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
    throw new Error(`RPC ${rpcResponse.status}: ${await parseError(rpcResponse)}`);
  }
}

async function flushQueue(options = {}) {
  if (self.navigator.locks) return self.navigator.locks.request("wedding-upload-owner", () => drainQueue(options));
  return drainQueue(options);
}
async function drainQueue({ allowWhenVisible = false } = {}) {
  if (flushing) return true;
  if (!allowWhenVisible && (await hasVisibleClient())) {
    await notifyClients("resume-upload-queue");
    return true;
  }

  flushing = true;
  try {
    const items = (await idbGetAll()).sort((a, b) =>
      ((a.media_type === "video") - (b.media_type === "video")) || ((a.created_at || 0) - (b.created_at || 0)));
    for (const item of items) {
      if (item.rejected_reason) continue;
      try {
        await uploadOne(item);
        await idbDelete(item.id);
        await notifyClients("wedding-upload-queue:item-uploaded", { itemId: item.id });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/guest.*(deleted|not found|does not exist)|event.*(ended|closed|not active)|ceremony.*(ended|closed)/i.test(message)) {
          item.rejected_reason = message;
          await idbPut(item);
          await notifyClients("wedding-upload-queue:item-uploaded", { itemId: item.id, retained: true });
          continue;
        }
        await notifyClients("wedding-upload-queue:error", {
          itemId: item?.id,
          message: error instanceof Error ? error.message : String(error),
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
  if (event.tag === "wedding-upload-sync" || event.tag === "wedding-upload-queue") {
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