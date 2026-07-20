// Guarded service worker registration. Registers ONLY in the published app,
// never in Lovable preview/dev/iframe contexts (per PWA skill preview safety).

export function registerBackgroundSync(onResume: () => void) {
  if (typeof window === "undefined") return;
  if (!("serviceWorker" in navigator)) return;

  const host = window.location.hostname;
  const isPreview =
    !import.meta.env.PROD ||
    window.top !== window.self ||
    host.startsWith("id-preview--") ||
    host.startsWith("preview--") ||
    host === "lovableproject.com" ||
    host.endsWith(".lovableproject.com") ||
    host === "lovableproject-dev.com" ||
    host.endsWith(".lovableproject-dev.com") ||
    host === "beta.lovable.dev" ||
    host.endsWith(".beta.lovable.dev") ||
    new URL(window.location.href).searchParams.get("sw") === "off";

  if (isPreview) {
    // Clean up any stray registration of /sw.js in preview contexts.
    navigator.serviceWorker.getRegistrations?.().then((regs) => {
      for (const r of regs) {
        if (r.active?.scriptURL.endsWith("/sw.js")) r.unregister();
      }
    });
    return;
  }

  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type === "resume-upload-queue") onResume();
  });

  navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then((reg) => {
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
      const configure = (active: ServiceWorker | null) => active?.postMessage({
        type: "wedding-upload-queue:config",
        supabaseUrl,
        publishableKey,
      });
      configure(reg.active);
      navigator.serviceWorker.ready.then((readyReg) => {
        configure(readyReg.active);
        readyReg.active?.postMessage({ type: "wedding-upload-queue:flush" });
      });
    })
    .catch((err) => console.warn("[sw] registration failed", err));
}

export async function requestBackgroundSync() {
  if (typeof window === "undefined") return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration("/");
    if (!reg) return;
    reg.active?.postMessage({ type: "wedding-upload-queue:flush" });
    // Background Sync is supported on Chromium; iOS Safari will throw here.
    // In that case the in-page queue keeps retrying while the tab is alive.
    // @ts-expect-error — sync is not in the TS lib but exists on ServiceWorkerRegistration.
    await reg.sync?.register("wedding-upload-queue");
  } catch {
    /* not supported — fall back to in-page retry */
  }
}