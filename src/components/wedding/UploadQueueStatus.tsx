import { useEffect, useState } from "react";
import {
  dismissFailedItem,
  resumeQueue,
  subscribeQueue,
  type QueueItemStatus,
  type QueueItemView,
  type QueueStatus,
} from "@/lib/upload-queue";

const INITIAL_STATUS: QueueStatus = {
  count: 0,
  offline: false,
  retrying: false,
  isUploading: false,
  items: [],
};

function statusLabel(item: QueueItemView, status: QueueStatus): string {
  switch (item.status) {
    case "saving":
      return "Saving to phone...";
    case "uploading":
      return "Uploading...";
    case "done":
      return "Done.";
    case "failed":
    case "rejected":
      return item.error ? `Failed: ${item.error}` : "Failed";
    case "queued":
    default:
      if (status.offline) return "Waiting for network...";
      if (status.retrying) return "Retrying...";
      return "Waiting...";
  }
}

function statusOrder(s: QueueItemStatus): number {
  switch (s) {
    case "uploading":
      return 0;
    case "saving":
      return 1;
    case "queued":
      return 2;
    case "failed":
    case "rejected":
      return 3;
    case "done":
      return 4;
  }
}

export function UploadQueueStatus({ variant }: { variant: "camera" | "timeline" }) {
  const [status, setStatus] = useState<QueueStatus>(INITIAL_STATUS);

  useEffect(() => subscribeQueue(setStatus), []);

  if (status.items.length === 0) return null;

  const hasActive = status.count > 0;
  const sortedItems = [...status.items].sort(
    (a, b) => statusOrder(a.status) - statusOrder(b.status) || a.created_at - b.created_at,
  );

  const isCamera = variant === "camera";
  const wrapperClass = isCamera
    ? "absolute top-16 inset-x-3 z-30 flex flex-col items-center gap-1.5 pointer-events-none"
    : "fixed top-3 inset-x-3 z-40 flex flex-col items-center gap-1.5 pointer-events-none";

  const bannerClass = isCamera
    ? "pointer-events-auto w-full max-w-md rounded-xl border border-[var(--gold)]/45 bg-black/50 backdrop-blur-sm px-3 py-1.5 text-xs font-body text-amber-100/95 shadow-md flex items-center justify-between gap-2"
    : "pointer-events-auto w-full max-w-md rounded-xl border border-[var(--gold)]/55 bg-black/75 backdrop-blur-md px-3 py-2 text-xs font-body text-amber-100 shadow-lg flex items-center justify-between gap-2";

  return (
    <div className={wrapperClass} aria-live="polite">
      {hasActive && (
        <div role="status" className={bannerClass}>
          <span className="leading-snug">
            {status.offline
              ? "Offline — Keep this page open until your memories finish uploading."
              : "Keep this page open until your memories finish uploading."}
          </span>
          {(status.offline || status.retrying) && (
            <button
              type="button"
              onClick={() => resumeQueue()}
              className="shrink-0 rounded-full border border-[var(--gold)]/60 bg-black/40 px-2.5 py-0.5 text-[11px] uppercase tracking-wider text-gold hover:brightness-110 active:scale-95"
            >
              Retry
            </button>
          )}
        </div>
      )}

      <div className="pointer-events-auto w-full max-w-md max-h-20 overflow-y-auto flex flex-wrap items-center justify-center gap-1.5">
        {sortedItems.map((item) => {
          const isDone = item.status === "done";
          const isFailed = item.status === "failed" || item.status === "rejected";
          const isUploading = item.status === "uploading";
          const isSaving = item.status === "saving";

          const pillTone = isFailed
            ? "bg-red-950/70 border-red-400/50 text-red-100"
            : isDone
            ? "bg-emerald-950/70 border-emerald-400/50 text-emerald-100"
            : isCamera
            ? "bg-black/50 border-[var(--gold)]/35 text-white"
            : "bg-black/70 border-[var(--gold)]/45 text-white";

          const statusTone = isFailed
            ? "text-red-200"
            : isDone
            ? "text-emerald-200"
            : isUploading || isSaving
            ? "text-gold"
            : "text-white/80";

          return (
            <div
              key={item.id}
              className={`inline-flex items-center gap-1.5 max-w-full rounded-full border backdrop-blur-sm px-2.5 py-1 text-xs font-body leading-tight shadow-sm ${pillTone}`}
            >
              <span className="shrink-0">{item.media_type === "video" ? "🎥" : "📸"}</span>
              <span className={`truncate ${statusTone}`}>{statusLabel(item, status)}</span>
              {isFailed && (
                <button
                  type="button"
                  onClick={() => dismissFailedItem(item.id)}
                  aria-label="Dismiss failed upload"
                  className="shrink-0 rounded-full px-1 text-[11px] leading-none opacity-80 hover:opacity-100"
                >
                  ✕
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
