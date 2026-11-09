// Clean no-op service worker: no fetch interception, no caching, no background work.
// Uploads are handled by the page's own queue (saved on the device).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
