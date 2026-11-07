import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { SignIn } from "@/components/wedding/SignIn";
import { CelebrationGate } from "@/components/wedding/CelebrationGate";
import { Timeline, type EventRow } from "@/components/wedding/Timeline";
import { CameraCapture } from "@/components/wedding/CameraCapture";
import { clearGuest, loadGuest, type GuestSession } from "@/lib/wedding-storage";
import { registerBackgroundSync } from "@/lib/register-sw";
import { resumeQueue } from "@/lib/upload-queue";
import { verifyGuestSession } from "@/lib/session-integrity";
import { RecoveryBoundary } from "@/components/wedding/RecoveryBoundary";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/")({
  head: () => ({ meta: [
    { title: "Wedding Moments — Sohail & Bushra · Sabir & Sheima" },
    { name: "description", content: "Capture and share your memories of Sohail & Bushra and Sabir & Sheima’s wedding celebrations." },
    { property: "og:title", content: "Wedding Moments — Our Celebrations" },
    { property: "og:description", content: "Guest photos and videos from Sohail & Bushra and Sabir & Sheima’s wedding celebrations." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: Index,
});

function Index() {
  return <RecoveryBoundary><BrowserNotice /><WeddingApp /></RecoveryBoundary>;
}

function BrowserNotice() {
  const [visible, setVisible] = useState(false);
  useEffect(() => setVisible(/WhatsApp|Instagram|FBAN|FBAV/i.test(navigator.userAgent)), []);
  if (!visible) return null;
  return <div className="bg-secondary text-foreground px-4 py-2 flex items-center gap-3 font-body text-xs"><span>For the best camera experience, tap ••• → Open in Browser.</span><Button variant="ghost" size="icon" aria-label="Dismiss browser notice" onClick={() => setVisible(false)}>×</Button></div>;
}

function Splash() {
  return (
    <div className="min-h-dvh flex items-center justify-center">
      <p className="font-display text-gold text-2xl italic animate-pulse">Wedding Moments…</p>
    </div>
  );
}

function WeddingApp() {
  const [guest, setGuest] = useState<GuestSession | null>(null);
  const [ready, setReady] = useState(false);
  const [capture, setCapture] = useState<{ event: EventRow; mode: "camera" | "gallery" } | null>(null);

  useEffect(() => {
    setGuest(loadGuest());
    setReady(true);
    registerBackgroundSync(resumeQueue);
    resumeQueue();
  }, []);

  // Session Integrity Check: run on mount, on tab focus, and every 60s.
  // If the host removes the guest from the Admin Dashboard, sign them out.
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const current = loadGuest();
      if (!current) return;
      const ok = await verifyGuestSession();
      if (cancelled) return;
      if (!ok) {
        setGuest(null);
        setCapture(null);
        toast("Access updated by host. Please sign in again.");
      }
    };
    run();
    const onVis = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVis);
    const t = setInterval(run, 60_000);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
      clearInterval(t);
    };
  }, [guest?.id]);

  if (!ready) return <Splash />;

  if (!guest) return <SignIn onDone={setGuest} />;

  if (!guest.attending_for || !guest.attending_confirmed) {
    return <CelebrationGate guest={guest} onDone={setGuest} />;
  }

  return (
    <>
      <Timeline
        guest={guest}
        onOpen={(event, mode) => setCapture({ event, mode })}
        onSignOut={() => {
          clearGuest();
          setGuest(null);
        }}
      />
      {capture && (
        <RecoveryBoundary><CameraCapture
          guest={guest}
          event={capture.event}
          mode={capture.mode}
          onDone={() => setCapture(null)}
        /></RecoveryBoundary>
      )}
    </>
  );
}
