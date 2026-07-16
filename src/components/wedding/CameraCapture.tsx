import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { GuestSession } from "@/lib/wedding-storage";
import type { EventRow } from "./Timeline";
import wmSohail from "@/assets/watermark-sohail-bushra.png";
import wmAshu from "@/assets/watermark-ashu-shayma.png";
import wmJoint from "@/assets/watermark-joint.png";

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
  let quality = 0.92;
  let blob: Blob | null = null;
  for (let i = 0; i < 8; i++) {
    blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", quality));
    if (!blob) throw new Error("Could not encode image");
    if (blob.size <= targetBytes || quality <= 0.4) break;
    quality -= 0.1;
  }
  return blob!;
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
  const [preview, setPreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "camera") return;
    let stream: MediaStream | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1920 } },
          audio: false,
        });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setStreaming(true);
        }
      } catch (err: any) {
        setError(err?.message ?? "Camera access denied. Please allow camera in Safari settings.");
      }
    })();
    return () => {
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [mode]);

  useEffect(() => {
    if (mode === "gallery") {
      fileRef.current?.click();
    }
  }, [mode]);

  const processAndUpload = async (source: HTMLImageElement | HTMLVideoElement, w: number, h: number) => {
    setUploading(true);
    setError(null);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(source, 0, 0, w, h);

      // Watermark bottom-right
      const wm = await loadImage(watermarkFor(event.couple_association));
      const wmW = Math.round(Math.min(w, h) * 0.22);
      const wmH = Math.round((wm.height / wm.width) * wmW);
      const pad = Math.round(wmW * 0.15);
      ctx.globalAlpha = 0.9;
      ctx.drawImage(wm, w - wmW - pad, h - wmH - pad, wmW, wmH);
      ctx.globalAlpha = 1;

      setPreview(canvas.toDataURL("image/jpeg", 0.6));

      const blob = await compressToTarget(canvas, 2.5 * 1024 * 1024);
      const path = `${event.id}/${guest.id}/${Date.now()}.jpg`;
      const { error: upErr } = await supabase.storage
        .from("wedding-photos")
        .upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (upErr) throw upErr;

      const { data: pub } = supabase.storage.from("wedding-photos").getPublicUrl(path);
      const { error: insErr } = await supabase.from("photos").insert({
        guest_id: guest.id,
        event_id: event.id,
        storage_url: pub.publicUrl || path,
      });
      if (insErr) throw insErr;

      setToast("Photo Uploaded Successfully!");
      setTimeout(() => {
        setToast(null);
        setPreview(null);
      }, 1600);
    } catch (err: any) {
      setError(err?.message ?? "Upload failed. Please try again.");
    } finally {
      setUploading(false);
    }
  };

  const snap = async () => {
    if (!videoRef.current || !streaming) return;
    const v = videoRef.current;
    await processAndUpload(v, v.videoWidth, v.videoHeight);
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
      await processAndUpload(img, img.naturalWidth, img.naturalHeight);
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  return (
    <div className="fixed inset-0 bg-black z-50 flex flex-col">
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
            className="w-full h-full object-cover"
          />
          {!streaming && !error && (
            <p className="absolute text-white/70 font-body">Preparing camera…</p>
          )}
          {error && (
            <div className="absolute inset-6 flex items-center justify-center">
              <p className="text-white text-center font-body">{error}</p>
            </div>
          )}
          <div className="absolute bottom-10 inset-x-0 flex items-center justify-center">
            <button
              onClick={snap}
              disabled={!streaming || uploading}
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
          {!preview && !uploading && (
            <button
              onClick={() => fileRef.current?.click()}
              className="bg-gold-gradient text-primary-foreground font-body tracking-[0.25em] uppercase text-sm py-4 px-8 rounded-full shadow-gold"
            >
              Choose Photo
            </button>
          )}
        </div>
      )}

      {uploading && (
        <div className="absolute inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-20">
          <div className="text-center">
            {preview && (
              <img
                src={preview}
                alt="Preview"
                className="w-48 h-48 object-cover rounded-2xl border-2 border-[var(--gold)] mx-auto mb-4"
              />
            )}
            <p className="text-gold font-body tracking-[0.3em] uppercase text-xs">Uploading…</p>
          </div>
        </div>
      )}

      {toast && (
        <div className="absolute inset-0 flex items-center justify-center z-30 pointer-events-none animate-fade-up">
          <div className="bg-card/95 border-2 border-[var(--gold)] rounded-2xl px-8 py-6 text-center shadow-gold">
            <div className="text-4xl mb-2">✨</div>
            <p className="font-display text-xl text-foreground">Photo Uploaded</p>
            <p className="font-body text-xs text-gold tracking-[0.25em] uppercase mt-1">Successfully</p>
          </div>
        </div>
      )}
    </div>
  );
}