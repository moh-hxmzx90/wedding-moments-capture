import { memo, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { GuestSession } from "@/lib/wedding-storage";
import type { EventRow } from "./Timeline";
import wmSohail from "@/assets/watermark-sohail-bushra.png";
import wmAshu from "@/assets/watermark-ashu-shayma.png";
import wmJoint from "@/assets/watermark-joint.png";
import { enqueuePhoto, newQueueId, resumeQueue, subscribeQueue, type QueueStatus } from "@/lib/upload-queue";

function watermarkFor(couple: EventRow["couple_association"]) {
  if (couple === "sohail_bushra") return wmSohail;
  if (couple === "ashu_shayma") return wmAshu;
  return wmJoint;
}

function stampTextFor(event: EventRow) {
  const fromDb = event.watermark_text?.trim();
  if (fromDb) return fromDb;
  if (event.couple_association === "ashu_shayma") return "#SabirWedsSheima";
  return "#SohailWedsBushra";
}

const wmCache = new Map<string, Promise<HTMLImageElement>>();
function loadWatermark(src: string) {
  let p = wmCache.get(src);
  if (!p) {
    p = loadImage(src);
    wmCache.set(src, p);
    p.catch(() => wmCache.delete(src));
  }
  return p;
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

const MAX_VIDEO_SECONDS = 60;

function pickRecorderMime(): string | undefined {
  const candidates = ["video/mp4", "video/webm;codecs=vp8,opus", "video/webm"];
  if (typeof MediaRecorder === "undefined") return undefined;
  return candidates.find((c) => {
    try {
      return MediaRecorder.isTypeSupported(c);
    } catch {
      return false;
    }
  });
}

function fmt(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function extForVideo(mime: string) {
  if (mime.includes("quicktime")) return "mov";
  if (mime.includes("webm")) return "webm";
  return "mp4";
}

function readVideoDuration(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const el = document.createElement("video");
    el.preload = "metadata";
    el.onloadedmetadata = () => resolve(el.duration);
    el.onerror = () => reject(new Error("Could not read video metadata"));
    el.src = url;
  });
}

function QueueBadge() {
  const [status, setStatus] = useState<QueueStatus>({ count: 0, offline: false, retrying: false });
  useEffect(() => subscribeQueue(setStatus), []);
  if (status.count === 0) return null;
  const base = "absolute top-20 right-4 z-30 px-3 py-2 rounded-full text-xs font-body tracking-wide border shadow-lg";
  const onTap = () => resumeQueue();
  if (status.offline) {
    return (
      <button onClick={onTap} className={`${base} bg-red-600/80 border-red-300/40 text-white`}>
        Network offline: {status.count} pending ⚠️
      </button>
    );
  }
  const label = status.retrying ? `☁️ ${status.count} retrying…` : `☁️ ${status.count} sending…`;
  return (
    <button onClick={onTap} className={`${base} bg-black/70 border-[var(--gold)]/50 text-gold`}>
      {label}
    </button>
  );
}

/** Isolated REC timer: updates its own DOM text via ref, never re-renders the parent. */
const RecTimer = memo(function RecTimer({ onLimit }: { onLimit: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const limitRef = useRef(onLimit);
  limitRef.current = onLimit;
  useEffect(() => {
    const started = performance.now();
    let fired = false;
    const id = window.setInterval(() => {
      const secs = (performance.now() - started) / 1000;
      if (ref.current) ref.current.textContent = `REC ${fmt(secs)} / ${fmt(MAX_VIDEO_SECONDS)}`;
      if (secs >= MAX_VIDEO_SECONDS && !fired) {
        fired = true;
        limitRef.current();
      }
    }, 250);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div className="absolute top-24 inset-x-0 z-20 flex justify-center pointer-events-none">
      <span className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-red-600/90 text-white text-xs font-body tracking-widest">
        <span className="h-2 w-2 rounded-full bg-white animate-pulse" />
        <span ref={ref}>REC 00:00 / {fmt(MAX_VIDEO_SECONDS)}</span>
      </span>
    </div>
  );
});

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
  const videoInputRef = useRef<HTMLInputElement>(null);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flashRef = useRef<HTMLDivElement>(null);
  const zoomBadgeRef = useRef<HTMLSpanElement>(null);
  const zoomLiveRef = useRef(1);
  const zoomRafRef = useRef<number | null>(null);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [torchMode, setTorchMode] = useState<"off" | "on" | "auto">("off");
  const [torchSupported, setTorchSupported] = useState(false);
  const [zoomCaps, setZoomCaps] = useState<{ min: number; max: number; step: number; digital: boolean } | null>(null);
  const [zoom, setZoom] = useState(1);
  const streamRef = useRef<MediaStream | null>(null);
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const [captureMode, setCaptureMode] = useState<"photo" | "video">("photo");
  const [clip, setClip] = useState<{ file: File; url: string; duration: number } | null>(null);
  const [clipError, setClipError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const [recording, setRecording] = useState(false);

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
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30, max: 30 },
          },
          audio: captureMode === "video",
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
        if (caps.zoom && typeof caps.zoom.max === "number" && caps.zoom.max > caps.zoom.min) {
          const min = caps.zoom.min ?? 1;
          setZoomCaps({ min, max: caps.zoom.max, step: caps.zoom.step || 0.1, digital: false });
          setZoom(min);
        } else {
          // CSS digital-zoom fallback (also applied to the captured frame).
          setZoomCaps({ min: 1, max: 5, step: 0.1, digital: true });
          setZoom(1);
        }
      } catch (err: any) {
        if (!cancelled) setError(err?.message ?? "Camera access denied. Please allow camera in Safari settings.");
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [mode, facing, captureMode]);

  // Apply torch state whenever it changes
  useEffect(() => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track || !torchSupported) return;
    const wantTorch = torchMode === "on" || (torchMode === "auto" && isDimAmbient());
    (track.applyConstraints as any)({ advanced: [{ torch: wantTorch }] }).catch(() => {
      // Ignore torch failures silently
    });
  }, [torchMode, torchSupported, streaming]);

  // Apply zoom imperatively (no React re-render per pinch frame), batched in rAF.
  const applyZoomNow = (z: number) => {
    zoomLiveRef.current = z;
    if (zoomRafRef.current != null) return;
    zoomRafRef.current = requestAnimationFrame(() => {
      zoomRafRef.current = null;
      const value = zoomLiveRef.current;
      if (zoomBadgeRef.current) zoomBadgeRef.current.textContent = `${value.toFixed(1)}x`;
      const v = videoRef.current;
      if (zoomCaps?.digital) {
        if (v) v.style.transform = `scale3d(${facing === "user" ? -value : value}, ${value}, 1)`;
      } else {
        const track = streamRef.current?.getVideoTracks?.()[0];
        (track?.applyConstraints as any)?.call(track, { advanced: [{ zoom: value }] }).catch(() => {});
      }
    });
  };
  useEffect(() => {
    if (zoomCaps) applyZoomNow(zoom);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, zoomCaps, streaming, facing]);

  const clampZoom = (v: number) => {
    if (!zoomCaps) return 1;
    return Math.min(zoomCaps.max, Math.max(zoomCaps.min, v));
  };

  const onTouchStart = (e: React.TouchEvent) => {
    if (!zoomCaps || e.touches.length !== 2) return;
    const [a, b] = [e.touches[0], e.touches[1]];
    pinchRef.current = { dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), zoom: zoomLiveRef.current };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    if (!zoomCaps || e.touches.length !== 2 || !pinchRef.current) return;
    const [a, b] = [e.touches[0], e.touches[1]];
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const ratio = dist / (pinchRef.current.dist || 1);
    applyZoomNow(clampZoom(pinchRef.current.zoom * ratio));
  };
  const onTouchEnd = () => {
    if (pinchRef.current) setZoom(zoomLiveRef.current); // commit once at gesture end
    pinchRef.current = null;
  };

  const cycleTorch = () => {
    setTorchMode((m) => (m === "off" ? "on" : m === "on" ? "auto" : "off"));
  };
  const flipCamera = () => {
    setTorchMode("off");
    setZoom(1);
    setZoomCaps(null);
    setFacing((f) => (f === "environment" ? "user" : "environment"));
  };

  useEffect(() => {
    if (mode === "gallery" && captureMode === "photo") {
      fileRef.current?.click();
    }
  }, [mode, captureMode]);

  // Warm the watermark cache as soon as the camera opens.
  useEffect(() => {
    void loadWatermark(watermarkFor(event.couple_association)).catch(() => {});
  }, [event.couple_association]);

  const captureAndEnqueue = async (
    source: HTMLImageElement | HTMLVideoElement,
    w: number,
    h: number,
    opts: { digitalZoom?: number; fast?: boolean } = {},
  ) => {
    const dz = Math.max(1, opts.digitalZoom ?? 1);
    const sw = w / dz;
    const sh = h / dz;
    const size = fitWithinMaxDimension(sw, sh);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d")!;
    // Synchronously grab the frame first so the shot matches the tap instant.
    ctx.drawImage(source, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, size.width, size.height);
    const wm = await loadWatermark(watermarkFor(event.couple_association));
    const wmW = Math.round(Math.min(size.width, size.height) * 0.22);
    const wmH = Math.round((wm.height / wm.width) * wmW);
    const pad = Math.round(wmW * 0.15);
    ctx.globalAlpha = 0.9;
    ctx.drawImage(wm, size.width - wmW - pad, size.height - wmH - pad, wmW, wmH);
    ctx.globalAlpha = 1;
    {
      const text = stampTextFor(event);
      const fontSize = Math.max(14, Math.round(Math.min(size.width, size.height) * 0.038));
      ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.globalAlpha = 0.82;
      ctx.shadowColor = "rgba(0,0,0,0.45)";
      ctx.shadowBlur = Math.round(fontSize * 0.35);
      ctx.fillStyle = "#F6E7E2";
      ctx.fillText(text, pad, size.height - pad);
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    }
    const blob = opts.fast
      ? await new Promise<Blob>((res, rej) =>
          canvas.toBlob((b) => (b ? res(b) : rej(new Error("Could not encode image"))), "image/jpeg", 0.72),
        )
      : await compressToTarget(canvas, 900 * 1024);
    await enqueuePhoto({
      id: newQueueId(),
      blob,
      guest_id: guest.id,
      event_id: event.id,
    });
  };

  const fireFlash = () => {
    const el = flashRef.current;
    if (!el) return;
    el.style.transition = "none";
    el.style.opacity = "0.8";
    requestAnimationFrame(() => {
      el.style.transition = "opacity 180ms ease-out";
      el.style.opacity = "0";
    });
  };

  const snap = () => {
    const v = videoRef.current;
    if (!v || !streaming) return;
    fireFlash();
    const dz = zoomCaps?.digital ? zoomLiveRef.current : 1;
    captureAndEnqueue(v, v.videoWidth, v.videoHeight, { digitalZoom: dz, fast: true }).catch((err: any) =>
      toast.error(err?.message ?? "Capture failed."),
    );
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
      fireFlash();
      toast.success("Photo queued for upload");
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const clearClip = () => {
    setClip((c) => {
      if (c) URL.revokeObjectURL(c.url);
      return null;
    });
    setClipError(null);
    if (videoInputRef.current) videoInputRef.current.value = "";
  };

  const stopRecording = () => {
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") rec.stop();
  };

  const startRecording = () => {
    const stream = streamRef.current;
    if (!stream || recording) return;
    clearClip();
    const mimeType = pickRecorderMime();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 1_500_000,
      });
    } catch {
      toast.error("Video recording is not supported on this browser.");
      return;
    }
    chunksRef.current = [];
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
    };
    rec.onstop = () => {
      const type = rec.mimeType || mimeType || "video/mp4";
      const blob = new Blob(chunksRef.current, { type });
      chunksRef.current = [];
      setRecording(false);
      if (blob.size > 0) {
        // Zero-friction: persist + upload immediately, stay in the viewfinder.
        void enqueueVideo(blob, type);
      }
      recorderRef.current = null;
    };
    recorderRef.current = rec;
    setRecording(true);
    rec.start();
  };


  // Stop any active recording when leaving video mode
  useEffect(() => {
    if (captureMode !== "video" && recording) stopRecording();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureMode]);

  const onVideoChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    clearClip();
    const url = URL.createObjectURL(file);
    try {
      const duration = await readVideoDuration(url);
      if (Number.isFinite(duration) && duration > MAX_VIDEO_SECONDS + 0.5) {
        setClipError("Video exceeds 1 minute limit. Please trim or record a shorter clip.");
        toast.error("Video exceeds 1 minute limit. Please trim or record a shorter clip.");
      }
      else await enqueueVideo(file, file.type || "video/mp4");
    } catch {
      await enqueueVideo(file, file.type || "video/mp4");
    } finally {
      URL.revokeObjectURL(url);
      if (videoInputRef.current) videoInputRef.current.value = "";
    }
  };

  async function enqueueVideo(blob: Blob, mime: string) {
    await enqueuePhoto({
      id: newQueueId(),
      blob,
      guest_id: guest.id,
      event_id: event.id,
      media_type: "video",
      content_type: mime,
      ext: extForVideo(mime),
    });
    toast.success("🎥 Video saved — sending in background");
  }

  // Keep the screen awake while the camera is open.
  useEffect(() => {
    let lock: any = null;
    const nav = navigator as any;
    const acquire = async () => {
      try {
        if (nav.wakeLock && document.visibilityState === "visible") lock = await nav.wakeLock.request("screen");
      } catch { /* unsupported */ }
    };
    const onVis = () => { if (document.visibilityState === "visible") void acquire(); };
    void acquire();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      lock?.release?.().catch?.(() => {});
    };
  }, []);

  useEffect(() => () => {
    if (clip) URL.revokeObjectURL(clip.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        <div
          className="flex-1 relative flex items-center justify-center touch-none"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          onTouchCancel={onTouchEnd}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full h-full object-cover"
            style={{ transform: facing === "user" ? "scale3d(-1, 1, 1)" : undefined, willChange: "transform" }}
          />
          {!streaming && !error && (
            <p className="absolute text-white/70 font-body">Preparing camera…</p>
          )}
          {error && (
            <div className="absolute inset-6 flex items-center justify-center">
              <p className="text-white text-center font-body">{error}</p>
            </div>
          )}

          {/* Recording indicator */}
          {recording && <RecTimer onLimit={stopRecording} />}

          {/* Floating zoom factor badge */}
          {zoomCaps && !recording && (
            <span ref={zoomBadgeRef} className="absolute top-32 right-4 z-20 px-3 py-1 rounded-full bg-black/60 border border-[var(--gold)]/50 text-gold text-xs font-body tracking-widest">
              {zoom.toFixed(1)}x
            </span>
          )}

          {/* Bottom control stack */}
          <div className="absolute bottom-0 inset-x-0 z-20 pb-8 pt-6 bg-gradient-to-t from-black/80 to-transparent flex flex-col items-center gap-4">
            {zoomCaps && (
              <>
                <div className="flex items-center gap-2">
                  {[1, 2, 3, 5]
                    .filter((p) => p >= zoomCaps.min && p <= zoomCaps.max)
                    .map((p) => (
                      <button
                        key={p}
                        onClick={() => setZoom(clampZoom(p))}
                        className={`h-9 w-9 rounded-full border text-[11px] font-body active:scale-95 ${
                          Math.abs(zoom - p) < 0.05
                            ? "bg-gold-gradient text-primary-foreground border-transparent"
                            : "bg-black/60 border-[var(--gold)]/50 text-gold"
                        }`}
                      >
                        {p}x
                      </button>
                    ))}
                </div>
                <input
                  type="range"
                  aria-label="Zoom"
                  min={zoomCaps.min}
                  max={zoomCaps.max}
                  step={zoomCaps.step}
                  value={zoom}
                  onChange={(e) => setZoom(clampZoom(Number(e.target.value)))}
                  className="w-full max-w-[240px] accent-[var(--gold)]"
                />
              </>
            )}

            {/* Compact PHOTO | VIDEO toggle */}
            {!recording && (
              <div className="flex items-center gap-1 rounded-full bg-black/60 border border-[var(--gold)]/50 p-1">
                {(["photo", "video"] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => {
                      if (m === "photo") clearClip();
                      setCaptureMode(m);
                    }}
                    className={`px-4 py-1.5 rounded-full text-[11px] font-body tracking-[0.2em] uppercase active:scale-95 ${
                      captureMode === m ? "bg-gold-gradient text-primary-foreground" : "text-gold"
                    }`}
                  >
                    {m === "photo" ? "📸 Photo" : "🎥 Video"}
                  </button>
                ))}
              </div>
            )}

            <div className="w-full grid grid-cols-3 items-center px-5">
              <div className="flex justify-start">
                {torchSupported && (
                  <button
                    onClick={cycleTorch}
                    aria-label={`Flash ${torchMode}`}
                    className="px-4 py-2 rounded-full bg-black/60 border border-[var(--gold)]/50 text-gold text-[11px] font-body tracking-[0.15em] uppercase active:scale-95"
                  >
                    ⚡ {torchMode}
                  </button>
                )}
              </div>
              <div className="flex flex-col items-center gap-2">
                {captureMode === "photo" ? (
                  <button
                    onClick={snap}
                    disabled={!streaming}
                    aria-label="Capture photo"
                    className="h-20 w-20 rounded-full bg-white border-4 border-[var(--gold)] shadow-gold active:scale-95 disabled:opacity-40"
                  >
                    <span className="block h-full w-full rounded-full border-2 border-transparent" />
                  </button>
                ) : (
                  <button
                    onClick={() => (recording ? stopRecording() : startRecording())}
                    disabled={!streaming}
                    aria-label={recording ? "Stop recording" : "Start recording"}
                    className="h-20 w-20 rounded-full bg-black/40 border-4 border-[var(--gold)] shadow-gold active:scale-95 disabled:opacity-40 flex items-center justify-center"
                  >
                    <span
                      className={
                        recording
                          ? "block h-7 w-7 rounded-md bg-red-600"
                          : "block h-14 w-14 rounded-full bg-red-600"
                      }
                    />
                  </button>
                )}
                <span className="text-[10px] tracking-[0.25em] uppercase text-white/70 font-body">
                  {captureMode === "photo" ? "Tap to capture" : recording ? "Tap to stop" : "Tap to record"}
                </span>
              </div>
              <div className="flex justify-end">
                {!recording && (
                  <button
                    onClick={flipCamera}
                    aria-label="Flip camera"
                    className="px-4 py-2 rounded-full bg-black/60 border border-[var(--gold)]/50 text-gold text-[11px] font-body tracking-[0.15em] uppercase active:scale-95"
                  >
                    🔄 Flip
                  </button>
                )}
              </div>
            </div>
          </div>

        </div>
      )}

      {mode === "gallery" && (
        <div className="flex-1 flex flex-col items-center justify-center gap-5 px-6">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={onFileChosen}
          />
          <input
            ref={videoInputRef}
            type="file"
            accept="video/mp4,video/quicktime,video/*"
            className="hidden"
            onChange={onVideoChosen}
          />
          <div className="flex items-center gap-1 rounded-full bg-black/60 border border-[var(--gold)]/50 p-1">
            {(["photo", "video"] as const).map((m) => (
              <button
                key={m}
                onClick={() => {
                  if (m === "photo") clearClip();
                  setCaptureMode(m);
                }}
                className={`px-4 py-1.5 rounded-full text-[11px] font-body tracking-[0.2em] uppercase active:scale-95 ${
                  captureMode === m ? "bg-gold-gradient text-primary-foreground" : "text-gold"
                }`}
              >
                {m === "photo" ? "📸 Photo" : "🎥 Video"}
              </button>
            ))}
          </div>
          {captureMode === "photo" ? (
            <button
              onClick={() => fileRef.current?.click()}
              className="bg-gold-gradient text-primary-foreground font-body tracking-[0.25em] uppercase text-sm py-4 px-8 rounded-full shadow-gold"
            >
              Choose Photo
            </button>
          ) : (
            <button
              onClick={() => videoInputRef.current?.click()}
              className="bg-gold-gradient text-primary-foreground font-body tracking-[0.25em] uppercase text-sm py-4 px-8 rounded-full shadow-gold"
            >
              🎥 Choose Video
            </button>
          )}
        </div>
      )}


      <div ref={flashRef} className="pointer-events-none absolute inset-0 bg-white z-40" style={{ opacity: 0 }} />
      {error && (
        <div className="absolute bottom-32 inset-x-6 z-30 bg-red-600/90 text-white text-center py-2 rounded-lg text-xs font-body">
          {error}
        </div>
      )}
    </div>
  );
}