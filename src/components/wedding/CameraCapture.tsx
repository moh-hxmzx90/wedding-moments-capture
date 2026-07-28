import { useEffect, useRef, useState } from "react";
import type { GuestSession } from "@/lib/wedding-storage";
import type { EventRow } from "./Timeline";
import wmSohail from "@/assets/watermark-sohail-bushra.png";
import wmAshu from "@/assets/watermark-ashu-shayma.png";
import wmJoint from "@/assets/watermark-joint.png";
import { enqueuePhoto, resumeQueue, subscribeQueue, type QueueStatus } from "@/lib/upload-queue";

function watermarkFor(couple: EventRow["couple_association"]) {
  if (couple === "sohail_bushra") return wmSohail;
  if (couple === "ashu_shayma") return wmAshu;
  return wmJoint;
}

async function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function compressToTarget(canvas: HTMLCanvasElement, targetBytes: number): Promise<Blob> {
  let quality = 0.8;
  let blob: Blob | null = null;
  for (let i = 0; i < 8; i++) {
    blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", quality));
    if (!blob) throw new Error("Could not encode image");
    if (blob.size <= targetBytes || quality <= 0.62) break;
    quality -= 0.04;
  }
  return blob!;
}

function fitWithinMaxDimension(width: number, height: number, maxDimension = 1920) {
  const longest = Math.max(width, height);
  const scale = longest > maxDimension ? maxDimension / longest : 1;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// Best-effort ambient-light heuristic. iOS Safari does not expose AmbientLightSensor,
// so AUTO simply enables torch when we can't detect otherwise.
function isDimAmbient() {
  try {
    const hour = new Date().getHours();
    return hour >= 18 || hour < 7;
  } catch {
    return false;
  }
}

function QueueBadge() {
  const [status, setStatus] = useState<QueueStatus>({ count: 0, offline: false, retrying: false });
  useEffect(() => subscribeQueue(setStatus), []);
  if (status.count === 0) return null;
  const base = "absolute top-4 right-4 z-30 px-3 py-2 rounded-full text-xs font-body tracking-wide backdrop-blur-md border shadow-lg";
  const onTap = () => resumeQueue();
  if (status.offline) {
    return (
      <button onClick={onTap} className={`${base} bg-red-600/80 border-red-300/40 text-white`}>
        Network offline: {status.count} pending ⚠️
      </button>
    );
  }
  const label = status.retrying
    ? `Retrying upload… ${status.count} pending`
    : `Syncing ${status.count} photo${status.count === 1 ? "" : "s"}…`;
  return (
    <button onClick={onTap} className={`${base} bg-black/60 border-[var(--gold)]/50 text-gold`}>
      {label} ⏳
    </button>
  );
}

export function CameraCapture({
  guest,
  event,
  mode,
  onDone,
}: {
  guest: GuestSession;
  event: EventRow;
  mode: "camera" | "gallery";
  onDone: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const [busy, setBusy] = useState(false);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [torchMode, setTorchMode] = useState<"off" | "on" | "auto">("off");
  const [torchSupported, setTorchSupported] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    if (mode !== "camera") return;
    let cancelled = false;
    setStreaming(false);
    // Stop any existing stream before requesting a new one
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1920 },
            height: { ideal: 1920 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setStreaming(true);
        }
        const track = stream.getVideoTracks()[0];
        const caps: any = track?.getCapabilities?.() ?? {};
        setTorchSupported(!!caps.torch && facing === "environment");
        if (!caps.torch) setTorchMode("off");
      } catch (err: any) {
        if (!cancelled) setError(err?.message ?? "Camera access denied. Please allow camera in Safari settings.");
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [mode, facing]);

  // Apply torch state whenever it changes
  useEffect(() => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track || !torchSupported) return;
    const wantTorch = torchMode === "on" || (torchMode === "auto" && isDimAmbient());
    (track.applyConstraints as any)({ advanced: [{ torch: wantTorch }] }).catch(() => {
      // Ignore torch failures silently
    });
  }, [torchMode, torchSupported, streaming]);

  const cycleTorch = () => {
    setTorchMode((m) => (m === "off" ? "on" : m === "on" ? "auto" : "off"));
  };
  const flipCamera = () => {
    setTorchMode("off");
    setFacing((f) => (f === "environment" ? "user" : "environment"));
  };

  useEffect(() => {
    if (mode === "gallery") {
      fileRef.current?.click();
    }
  }, [mode]);

  const captureAndEnqueue = async (source: HTMLImageElement | HTMLVideoElement, w: number, h: number) => {
    const size = fitWithinMaxDimension(w, h);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(source, 0, 0, size.width, size.height);
    const wm = await loadImage(watermarkFor(event.couple_association));
    const wmW = Math.round(Math.min(size.width, size.height) * 0.22);
    const wmH = Math.round((wm.height / wm.width) * wmW);
    const pad = Math.round(wmW * 0.15);
    ctx.globalAlpha = 0.9;
    ctx.drawImage(wm, size.width - wmW - pad, size.height - wmH - pad, wmW, wmH);
    ctx.globalAlpha = 1;
    const blob = await compressToTarget(canvas, 900 * 1024);
    enqueuePhoto({
      id: Math.random().toString(36).slice(2, 10),
      blob,
      guest_id: guest.id,
      event_id: event.id,
    });
  };

  const snap = async () => {
    if (!videoRef.current || !streaming || busy) return;
    const v = videoRef.current;
    setBusy(true);
    setFlash(true);
    setTimeout(() => setFlash(false), 180);
    try {
      await captureAndEnqueue(v, v.videoWidth, v.videoHeight);
    } catch (err: any) {
      setError(err?.message ?? "Capture failed.");
    } finally {
      setTimeout(() => setBusy(false), 100);
    }
  };

  const onFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      onDone();
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      await captureAndEnqueue(img, img.naturalWidth, img.naturalHeight);
      setFlash(true);
      setTimeout(() => setFlash(false), 180);
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  return (
    <div className="fixed inset-0 bg-black z-50 flex flex-col">
      <QueueBadge />
      <header className="flex items-center justify-between px-5 py-4 bg-gradient-to-b from-black/80 to-transparent absolute top-0 inset-x-0 z-10">
        <button
          onClick={onDone}
          className="text-white/90 font-body text-xs tracking-[0.25em] uppercase border border-white/30 rounded-full px-3 py-2"
        >
          ✕ Close
        </button>
        <div className="text-right">
          <p className="text-[10px] tracking-[0.3em] uppercase text-gold font-body">Capturing</p>
          <p className="text-white font-display text-sm truncate max-w-[180px]">{event.title}</p>
        </div>
      </header>

      {mode === "camera" && (
        <div className="flex-1 relative flex items-center justify-center">
          <video
            ref={videoRef}
            playsInline
            muted
            className={`w-full h-full object-cover ${facing === "user" ? "scale-x-[-1]" : ""}`}
          />
          {!streaming && !error && (
            <p className="absolute text-white/70 font-body">Preparing camera…</p>
          )}
          {error && (
            <div className="absolute inset-6 flex items-center justify-center">
              <p className="text-white text-center font-body">{error}</p>
            </div>
          )}
          {/* Camera controls: flip + torch */}
          <div className="absolute top-20 right-4 z-20 flex flex-col gap-3">
            <button
              onClick={flipCamera}
              aria-label="Flip camera"
              className="h-11 w-11 rounded-full bg-black/60 border border-[var(--gold)]/50 text-gold backdrop-blur-md flex items-center justify-center text-lg shadow-lg active:scale-95"
            >
              🔄
            </button>
            {torchSupported && (
              <button
                onClick={cycleTorch}
                aria-label={`Flash ${torchMode}`}
                className="h-11 w-11 rounded-full bg-black/60 border border-[var(--gold)]/50 text-gold backdrop-blur-md flex flex-col items-center justify-center shadow-lg active:scale-95 relative"
              >
                <span className="text-lg leading-none">⚡</span>
                <span className="text-[8px] tracking-widest font-body mt-0.5 uppercase">
                  {torchMode}
                </span>
              </button>
            )}
          </div>
          <div className="absolute bottom-10 inset-x-0 flex items-center justify-center">
            <button
              onClick={snap}
            disabled={!streaming}
              aria-label="Capture photo"
              className="h-20 w-20 rounded-full bg-white border-4 border-[var(--gold)] shadow-gold active:scale-95 disabled:opacity-40"
            >
              <span className="block h-full w-full rounded-full border-2 border-transparent" />
            </button>
          </div>
        </div>
      )}

      {mode === "gallery" && (
        <div className="flex-1 flex items-center justify-center">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={onFileChosen}
          />
          <button
            onClick={() => fileRef.current?.click()}
            className="bg-gold-gradient text-primary-foreground font-body tracking-[0.25em] uppercase text-sm py-4 px-8 rounded-full shadow-gold"
          >
            Choose Photo
          </button>
        </div>
      )}

      {flash && (
        <div className="pointer-events-none absolute inset-0 bg-white/80 z-40 animate-fade-up" style={{ animationDuration: "180ms" }} />
      )}
      {error && (
        <div className="absolute bottom-32 inset-x-6 z-30 bg-red-600/90 text-white text-center py-2 rounded-lg text-xs font-body">
          {error}
        </div>
      )}
    </div>
  );
}