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
      return "Waiting in queue...";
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
    ? "absolute top-[68px] inset-x-3 z-30 flex flex-col items-center gap-1.5 pointer-events-none"
    : "sticky top-2 z-40 px-4 pt-2 flex flex-col items-center gap-1.5 pointer-events-none";

  const bannerClass = isCamera
    ? "pointer-events-auto w-full max-w-md rounded-xl border border-[var(--gold)]/60 bg-black/80 backdrop-blur-md px-3 py-2 text-xs font-body text-amber-100 shadow-lg flex items-center justify-between gap-2"
    : "pointer-events-auto w-full max-w-md rounded-xl border border-[var(--gold)]/60 bg-card/95 backdrop-blur-md px-3.5 py-2.5 text-xs font-body text-foreground shadow-elegant flex items-center justify-between gap-2";

  const listClass = isCamera
    ? "pointer-events-auto w-full max-w-md max-h-32 overflow-y-auto space-y-1"
    : "pointer-events-auto w-full max-w-md max-h-36 overflow-y-auto space-y-1";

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
              className="shrink-0 rounded-full border border-[var(--gold)]/60 px-2.5 py-1 text-[11px] uppercase tracking-wider text-gold hover:brightness-110 active:scale-95"
            >
              Retry
            </button>
          )}
        </div>
      )}

      <div className={listClass}>
        {sortedItems.map((item) => {
          const isDone = item.status === "done";
          const isFailed = item.status === "failed" || item.status === "rejected";
          const isUploading = item.status === "uploading";
          const isSaving = item.status === "saving";

          const rowTone = isCamera
            ? isFailed
              ? "bg-red-950/85 border-red-400/50 text-red-100"
              : isDone
              ? "bg-emerald-950/85 border-emerald-400/50 text-emerald-100"
              : "bg-black/75 border-[var(--gold)]/40 text-white"
            : isFailed
            ? "bg-red-50 border-red-300 text-red-900"
            : isDone
            ? "bg-emerald-50 border-emerald-300 text-emerald-900"
            : "bg-card/95 border-[var(--gold)]/40 text-foreground";

          const badgeTone = isFailed
            ? isCamera
              ? "text-red-300"
              : "text-red-700"
            : isDone
            ? isCamera
              ? "text-emerald-300"
              : "text-emerald-700"
            : isUploading || isSaving
            ? "text-gold"
            : isCamera
            ? "text-white/75"
            : "text-muted-foreground";

          return (
            <div
              key={item.id}
              className={`rounded-lg border backdrop-blur-md px-3 py-1.5 text-xs font-body flex items-center justify-between gap-2 shadow-sm ${rowTone}`}
            >
              <span className="shrink-0 font-medium">
                {item.media_type === "video" ? "🎥 Video" : "📸 Photo"}
              </span>
              <span className={`truncate flex-1 text-right ${badgeTone}`}>
                {statusLabel(item, status)}
              </span>
              {isFailed && (
                <button
                  type="button"
                  onClick={() => dismissFailedItem(item.id)}
                  aria-label="Dismiss failed upload"
                  className="shrink-0 ml-1 rounded-full px-1.5 py-0.5 text-[11px] opacity-80 hover:opacity-100 border border-current/30"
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
