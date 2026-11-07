import { memo, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { GuestSession } from "@/lib/wedding-storage";
import type { EventRow } from "./Timeline";
import wmSohail from "@/assets/watermark-sohail-bushra.png";
import wmAshu from "@/assets/watermark-ashu-shayma.png";
import wmJoint from "@/assets/watermark-joint.png";
import { enqueuePhoto, newQueueId, resumeQueue, subscribeQueue, type QueueStatus } from "@/lib/upload-queue";
import { claimGalleryFile, finishGalleryFile } from "@/lib/upload-queue";
import { useCeremonies } from "@/lib/use-ceremonies";
import { galleryFileError, galleryFingerprint, MAX_VIDEO_SECONDS } from "@/lib/wedding-resilience";
import { Button } from "@/components/ui/button";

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
  if (!blob) throw new Error("Could not encode image");
  return blob;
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
    const cleanup = () => { clearTimeout(timeout); el.onloadedmetadata = null; el.onerror = null; el.removeAttribute("src"); el.load(); };
    const timeout = setTimeout(() => { cleanup(); reject(new Error("Could not read video metadata")); }, 10_000);
    el.preload = "metadata";
    el.onloadedmetadata = () => { const duration = el.duration; cleanup(); resolve(duration); };
    el.onerror = () => { cleanup(); reject(new Error("Could not read video metadata")); };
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
  const recorderRef = useRef<MediaRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [revival, setRevival] = useState(0);
  const recordLimitRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef<Promise<void>>(Promise.resolve());
  const encodingRef = useRef(0);
  const lastSnapRef = useRef(0);
  const closingRef = useRef(false);
  const { events: liveEvents, verified: liveStatusVerified } = useCeremonies(guest.attending_for);

  useEffect(() => {
    if (mode !== "camera") return;
    let cancelled = false;
    setStreaming(false);
    setError(null);
    // Stop any existing stream before requesting a new one
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    (async () => {
      try {
        const constraints: MediaStreamConstraints = {
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30, max: 30 },
          },
          audio: captureMode === "video",
        };
        let stream: MediaStream;
        try { stream = await navigator.mediaDevices.getUserMedia(constraints); }
        catch (err) {
          const name = err instanceof DOMException ? err.name : "";
          if (captureMode === "video" && (name === "NotAllowedError" || name === "NotFoundError")) {
            stream = await navigator.mediaDevices.getUserMedia({ ...constraints, audio: false });
            if (!cancelled) toast("🔇 Mic unavailable — recording video without audio");
          } else if (name === "NotReadableError" || name === "AbortError") {
            await new Promise(r => setTimeout(r, 500));
            if (cancelled) return;
            stream = await navigator.mediaDevices.getUserMedia(constraints);
          } else throw err;
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.playsInline = true;
          videoRef.current.muted = true;
          videoRef.current.autoplay = true;
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          if (!cancelled) setStreaming(true);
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
        streamRef.current?.getTracks().forEach(t => t.stop());
        streamRef.current = null;
        if (!cancelled) setError(err?.message ?? "Camera access denied. Please allow camera in Safari settings.");
      }
    })();
    return () => {
      cancelled = true;
      const rec = recorderRef.current;
      if (rec && rec.state !== "inactive") { try { rec.requestData(); rec.stop(); } catch { /* already stopping */ } }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [mode, facing, captureMode, revival]);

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

  // Warm the watermark cache as soon as the camera opens.
  useEffect(() => {
    void loadWatermark(watermarkFor(event.couple_association)).catch(() => {});
  }, [event.couple_association]);

  const captureAndEnqueue = async (
    source: HTMLImageElement | HTMLVideoElement,
    w: number,
    h: number,
    opts: { digitalZoom?: number; fast?: boolean; fingerprint?: string } = {},
  ) => {
    const dz = Math.max(1, opts.digitalZoom ?? 1);
    const sw = w / dz;
    const sh = h / dz;
    const size = fitWithinMaxDimension(sw, sh);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx || w <= 0 || h <= 0) throw new Error("Camera is still waking up. Please try again.");
    try {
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
      fingerprint: opts.fingerprint,
    });
    } finally { canvas.width = 0; canvas.height = 0; }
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
    if (!v || !streaming || closingRef.current) return;
    if (performance.now() - lastSnapRef.current < 180) return;
    if (encodingRef.current >= 3) { toast("Saving your photos — try again in a moment."); return; }
    lastSnapRef.current = performance.now();
    encodingRef.current++;
    fireFlash();
    const dz = zoomCaps?.digital ? zoomLiveRef.current : 1;
    const task = captureAndEnqueue(v, v.videoWidth, v.videoHeight, { digitalZoom: dz, fast: true }).catch((err: any) =>
      toast.error(err?.message ?? "Capture failed."),
    ).finally(() => { encodingRef.current--; });
    savingRef.current = Promise.all([savingRef.current, task]).then(() => {});
  };

  const onFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      return;
    }
    const guard = galleryFileError(file.size);
    if (guard) { toast.error(guard); e.target.value = ""; return; }
    const fingerprint = galleryFingerprint(event.id, file);
    if (!await claimGalleryFile(fingerprint)) { toast("This photo has already been selected for this ceremony."); e.target.value = ""; return; }
    let url: string | undefined;
    let success = false;
    try {
      // Materialize cloud-backed selections before conversion or queuing.
      let blob = new Blob([await file.arrayBuffer()], { type: file.type });
      url = URL.createObjectURL(blob);
      let img: HTMLImageElement;
      try { img = await loadImage(url); }
      catch (err) {
        if (!/\.hei[cf]$/i.test(file.name) && !/image\/hei[cf]/i.test(file.type)) throw err;
        URL.revokeObjectURL(url);
        const { default: heic2any } = await import("heic2any");
        const converted = await heic2any({ blob, toType: "image/jpeg", quality: 0.80 });
        blob = Array.isArray(converted) ? converted[0] : converted;
        url = URL.createObjectURL(blob);
        img = await loadImage(url);
      }
      await captureAndEnqueue(img, img.naturalWidth, img.naturalHeight, { fingerprint });
      success = true;
      fireFlash();
      toast.success("Photo queued for upload");
    } catch { toast.error("This photo could not be opened. Please download it to your phone and try again."); }
    finally {
      finishGalleryFile(fingerprint, success);
      if (url) URL.revokeObjectURL(url);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const clearClip = () => {
    if (videoInputRef.current) videoInputRef.current.value = "";
  };

  const stopRecording = () => {
    const rec = recorderRef.current;
    if (recordLimitRef.current) clearTimeout(recordLimitRef.current);
    if (rec && rec.state !== "inactive") {
      try { rec.requestData(); rec.stop(); } catch { /* already stopping */ }
    }
  };

  const startRecording = () => {
    const stream = streamRef.current;
    if (!stream || recorderRef.current || closingRef.current) return;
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
    const chunks: BlobPart[] = [];
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    let settle: () => void = () => {};
    const finalized = new Promise<void>(resolve => { settle = resolve; });
    savingRef.current = Promise.all([savingRef.current, finalized]).then(() => {});
    rec.onstop = () => {
      if (recordLimitRef.current) clearTimeout(recordLimitRef.current);
      const type = rec.mimeType || mimeType || "video/mp4";
      const blob = new Blob(chunks, { type });
      chunks.length = 0;
      setRecording(false);
      if (blob.size > 0) {
        // Zero-friction: persist + upload immediately, stay in the viewfinder.
        void enqueueVideo(blob, type).catch(() => toast.error("Video could not be saved. Keep this page open and try again.")).finally(settle);
      } else settle();
      recorderRef.current = null;
    };
    rec.onerror = () => { toast("Recording interrupted — saving the available clip."); stopRecording(); };
    recorderRef.current = rec;
    setRecording(true);
    try {
      rec.start(1000);
      recordLimitRef.current = setTimeout(stopRecording, MAX_VIDEO_SECONDS * 1000);
    } catch { recorderRef.current = null; setRecording(false); settle(); toast.error("Could not start recording."); }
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
    const guard = galleryFileError(file.size);
    if (guard) { toast.error(guard); return; }
    const fingerprint = galleryFingerprint(event.id, file);
    if (!await claimGalleryFile(fingerprint)) { toast("This video has already been selected for this ceremony."); return; }
    let url: string | undefined;
    let success = false;
    try {
      const mime = file.type || (/\.mov$/i.test(file.name) ? "video/quicktime" : /\.webm$/i.test(file.name) ? "video/webm" : "video/mp4");
      const blob = new Blob([await file.arrayBuffer()], { type: mime });
      url = URL.createObjectURL(blob);
      const duration = await readVideoDuration(url);
      if (!Number.isFinite(duration) || duration <= 0) throw new Error("Unreadable duration");
      if (duration > MAX_VIDEO_SECONDS) {
        toast.error("Video exceeds 1 minute limit. Please trim or record a shorter clip.");
      }
      else { await enqueueVideo(blob, mime, fingerprint); success = true; }
    } catch {
      toast.error("This video could not be read. Please choose a downloaded clip.");
    } finally {
      finishGalleryFile(fingerprint, success);
      if (url) URL.revokeObjectURL(url);
      if (videoInputRef.current) videoInputRef.current.value = "";
    }
  };

  async function enqueueVideo(blob: Blob, mime: string, fingerprint?: string) {
    await enqueuePhoto({
      id: newQueueId(),
      blob,
      guest_id: guest.id,
      event_id: event.id,
      media_type: "video",
      content_type: mime,
      ext: extForVideo(mime),
      fingerprint,
    });
    toast.success("🎥 Video saved — sending in background");
  }

  // Keep the screen awake while the camera is open.
  useEffect(() => {
    let lock: any = null;
    let acquiring = false;
    let disposed = false;
    const nav = navigator as any;
    const acquire = async () => {
      try {
        if (!acquiring && !lock && nav.wakeLock && document.visibilityState === "visible") {
          acquiring = true;
          const next = await nav.wakeLock.request("screen");
          if (disposed) await next.release();
          else { lock = next; next.addEventListener("release", () => { lock = null; }); }
        }
      } catch { /* unsupported */ }
      finally { acquiring = false; }
    };
    const onVis = () => { if (document.visibilityState === "visible") void acquire(); };
    void acquire();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVis);
      lock?.release?.().catch?.(() => {});
    };
  }, []);

  const closeView = async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    stopRecording();
    await savingRef.current;
    onDone();
  };
  useEffect(() => {
    if (!liveStatusVerified) return; // Connectivity loss never claims the ceremony ended.
    const current = liveEvents.find(ev => ev.id === event.id);
    const active = current?.status === "active" || current?.status === "live";
    const gallery = current?.status === "over" || current?.status === "grace";
    if (!current || (mode === "camera" ? !active : !gallery)) {
      toast("This ceremony has concluded");
      void closeView();
    }
  }, [liveEvents, liveStatusVerified, event.id, mode]);
  useEffect(() => {
    const hide = () => stopRecording();
    const resume = () => {
      if (document.visibilityState === "hidden") { hide(); return; }
      const track = streamRef.current?.getVideoTracks()[0];
      if (mode === "camera" && (!track || track.readyState === "ended" || track.muted)) setRevival(n => n + 1);
      else void videoRef.current?.play().catch(() => setRevival(n => n + 1));
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", resume);
    return () => {
      hide();
      if (zoomRafRef.current != null) cancelAnimationFrame(zoomRafRef.current);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pagehide", hide); window.removeEventListener("pageshow", resume);
    };
  }, [mode]);

  return (
    <div className="camera-screen fixed inset-0 bg-camera z-50 flex flex-col">
      <QueueBadge />
      <header className="flex items-center justify-between px-5 py-4 bg-gradient-to-b from-black/80 to-transparent absolute top-0 inset-x-0 z-10">
        <button
          onClick={() => void closeView()}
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
            autoPlay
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
          <div className="camera-controls absolute bottom-0 inset-x-0 z-20 pb-8 pt-6 bg-gradient-to-t from-camera/80 to-transparent flex flex-col items-center gap-4">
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