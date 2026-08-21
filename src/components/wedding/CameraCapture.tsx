import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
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

function stampTextFor(event: EventRow) {
  const fromDb = event.watermark_text?.trim();
  if (fromDb) return fromDb;
  if (event.couple_association === "ashu_shayma") return "#SabirWedsSheima";
  return "#SohailWedsBushra";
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
  const candidates = [
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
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
  const videoInputRef = useRef<HTMLInputElement>(null);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const [busy, setBusy] = useState(false);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [torchMode, setTorchMode] = useState<"off" | "on" | "auto">("off");
  const [torchSupported, setTorchSupported] = useState(false);
  const [zoomCaps, setZoomCaps] = useState<{ min: number; max: number; step: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const streamRef = useRef<MediaStream | null>(null);
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const [captureMode, setCaptureMode] = useState<"photo" | "video">("photo");
  const [clip, setClip] = useState<{ file: File; url: string; duration: number } | null>(null);
  const [clipError, setClipError] = useState<string | null>(null);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);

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
          setZoomCaps({ min, max: caps.zoom.max, step: caps.zoom.step || 0.1 });
          setZoom(min);
        } else {
          setZoomCaps(null);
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

  // Apply zoom whenever it changes
  useEffect(() => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track || !zoomCaps) return;
    (track.applyConstraints as any)({ advanced: [{ zoom }] }).catch(() => {
      // Ignore unsupported zoom values silently
    });
  }, [zoom, zoomCaps, streaming]);

  const clampZoom = (v: number) => {
    if (!zoomCaps) return 1;
    return Math.min(zoomCaps.max, Math.max(zoomCaps.min, v));
  };

  const onTouchStart = (e: React.TouchEvent) => {
    if (!zoomCaps || e.touches.length !== 2) return;
    const [a, b] = [e.touches[0], e.touches[1]];
    pinchRef.current = { dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), zoom };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    if (!zoomCaps || e.touches.length !== 2 || !pinchRef.current) return;
    const [a, b] = [e.touches[0], e.touches[1]];
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const ratio = dist / (pinchRef.current.dist || 1);
    setZoom(clampZoom(pinchRef.current.zoom * ratio));
  };
  const onTouchEnd = () => {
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
      rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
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
      const ext = extForVideo(type);
      const file = new File([blob], `clip-${Date.now()}.${ext}`, { type });
      const url = URL.createObjectURL(blob);
      setClip({ file, url, duration: 0 });
      readVideoDuration(url)
        .then((d) => setClip((c) => (c ? { ...c, duration: Number.isFinite(d) ? d : 0 } : c)))
        .catch(() => {});
      setRecording(false);
      recorderRef.current = null;
    };
    recorderRef.current = rec;
    setElapsed(0);
    setRecording(true);
    rec.start();
  };

  // Recording timer + hard 60s stop
  useEffect(() => {
    if (!recording) return;
    const started = Date.now();
    const id = window.setInterval(() => {
      const secs = (Date.now() - started) / 1000;
      setElapsed(secs);
      if (secs >= MAX_VIDEO_SECONDS) stopRecording();
    }, 200);
    return () => window.clearInterval(id);
  }, [recording]);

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
      setClip({ file, url, duration: Number.isFinite(duration) ? duration : 0 });
    } catch {
      setClip({ file, url, duration: 0 });
    }
  };

  const uploadVideo = () => {
    if (!clip || clipError || uploadingVideo) return;
    setUploadingVideo(true);
    try {
      const mime = clip.file.type || "video/mp4";
      enqueuePhoto({
        id: Math.random().toString(36).slice(2, 10),
        blob: clip.file,
        guest_id: guest.id,
        event_id: event.id,
        media_type: "video",
        content_type: mime,
        ext: extForVideo(mime),
      });
      toast.success("Video uploaded successfully!");
      clearClip();
    } finally {
      setUploadingVideo(false);
    }
  };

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

          {/* Recording indicator */}
          {recording && (
            <div className="absolute top-24 inset-x-0 z-20 flex justify-center">
              <span className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-red-600/90 text-white text-xs font-body tracking-widest">
                <span className="h-2 w-2 rounded-full bg-white animate-pulse" />
                REC {formatDuration(elapsed)} / {formatDuration(MAX_VIDEO_SECONDS)}
              </span>
            </div>
          )}

          {/* Floating zoom factor badge */}
          {zoomCaps && !recording && (
            <span className="absolute top-24 right-4 z-20 px-3 py-1 rounded-full bg-black/60 border border-[var(--gold)]/50 text-gold text-xs font-body tracking-widest">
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
                        className={`h-9 w-9 rounded-full border text-[11px] font-body backdrop-blur-md active:scale-95 ${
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
              <div className="flex items-center gap-1 rounded-full bg-black/60 border border-[var(--gold)]/50 backdrop-blur-md p-1">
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
                    className="px-4 py-2 rounded-full bg-black/60 border border-[var(--gold)]/50 text-gold backdrop-blur-md text-[11px] font-body tracking-[0.15em] uppercase active:scale-95"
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
                    className="px-4 py-2 rounded-full bg-black/60 border border-[var(--gold)]/50 text-gold backdrop-blur-md text-[11px] font-body tracking-[0.15em] uppercase active:scale-95"
                  >
                    🔄 Flip
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Recorded clip preview overlay */}
          {clip && (
            <div className="absolute inset-0 z-30 bg-black/90 flex flex-col items-center justify-center gap-4 px-6">
              <video
                src={clip.url}
                controls
                autoPlay
                playsInline
                className="w-full max-w-sm rounded-2xl border border-[var(--gold)]/40 bg-black"
              />
              {clip.duration > 0 && (
                <p className="text-white/70 text-xs font-body tracking-wide">
                  Duration: {clip.duration.toFixed(1)}s
                </p>
              )}
              {clipError && (
                <p className="text-center text-xs font-body bg-red-600/90 text-white py-2 px-3 rounded-lg">
                  {clipError}
                </p>
              )}
              <div className="flex items-center gap-3">
                <button
                  onClick={clearClip}
                  className="px-5 py-3 rounded-full border border-[var(--gold)]/50 text-gold text-[11px] font-body tracking-[0.2em] uppercase active:scale-95"
                >
                  Retake
                </button>
                {!clipError && (
                  <button
                    onClick={uploadVideo}
                    disabled={uploadingVideo}
                    className="bg-gold-gradient text-primary-foreground font-body tracking-[0.2em] uppercase text-[11px] py-3 px-6 rounded-full shadow-gold active:scale-95 disabled:opacity-50"
                  >
                    {uploadingVideo ? "Uploading…" : "Upload Video"}
                  </button>
                )}
              </div>
            </div>
          )}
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
          <div className="flex items-center gap-1 rounded-full bg-black/60 border border-[var(--gold)]/50 backdrop-blur-md p-1">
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
          ) : clip ? (
            <div className="w-full max-w-sm flex flex-col items-center gap-4">
              <video
                src={clip.url}
                controls
                playsInline
                className="w-full rounded-2xl border border-[var(--gold)]/40 bg-black"
              />
              {clipError && (
                <p className="text-center text-xs font-body bg-red-600/90 text-white py-2 px-3 rounded-lg">
                  {clipError}
                </p>
              )}
              <div className="flex items-center gap-3">
                <button
                  onClick={() => {
                    clearClip();
                    videoInputRef.current?.click();
                  }}
                  className="px-5 py-3 rounded-full border border-[var(--gold)]/50 text-gold text-[11px] font-body tracking-[0.2em] uppercase active:scale-95"
                >
                  Choose Another
                </button>
                {!clipError && (
                  <button
                    onClick={uploadVideo}
                    disabled={uploadingVideo}
                    className="bg-gold-gradient text-primary-foreground font-body tracking-[0.2em] uppercase text-[11px] py-3 px-6 rounded-full shadow-gold active:scale-95 disabled:opacity-50"
                  >
                    {uploadingVideo ? "Uploading…" : "Upload Video"}
                  </button>
                )}
              </div>
            </div>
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