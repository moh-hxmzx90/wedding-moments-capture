import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { SignIn } from "@/components/wedding/SignIn";
import { CelebrationGate } from "@/components/wedding/CelebrationGate";
import { Timeline, type EventRow } from "@/components/wedding/Timeline";
import { CameraCapture } from "@/components/wedding/CameraCapture";
import { clearGuest, loadGuest, type GuestSession } from "@/lib/wedding-storage";
import { registerBackgroundSync } from "@/lib/register-sw";
import { resumeQueue } from "@/lib/upload-queue";

export const Route = createFileRoute("/")({
  component: Index,
});

function Index() {
  return <WeddingApp />;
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
  }, []);

  if (!ready) return <Splash />;

  if (!guest) return <SignIn onDone={setGuest} />;

  if (!guest.attending_for) {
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
        <CameraCapture
          guest={guest}
          event={capture.event}
          mode={capture.mode}
          onDone={() => setCapture(null)}
        />
      )}
    </>
  );
}
