// Minimal service worker: Background Sync fallback only.
// No fetch interception, no caching — safe for Lovable preview and iOS Safari
// (which will simply ignore the `sync` event, so the in-page IndexedDB queue
// remains the primary retry path there).

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

async function notifyClients(type) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
  for (const client of clients) client.postMessage({ type });
}

self.addEventListener("sync", (event) => {
  if (event.tag === "wedding-upload-queue") {
    event.waitUntil(notifyClients("resume-upload-queue"));
  }
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "ping") {
    event.source && event.source.postMessage({ type: "pong" });
  }
});