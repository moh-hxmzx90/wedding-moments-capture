import { supabase } from "@/integrations/supabase/client";

export interface QueueItem {
  id: string;
  blob: Blob;
  guest_id: string;
  event_id: string;
}

export type QueueStatus = {
  count: number;
  offline: boolean;
};

type Listener = (s: QueueStatus) => void;

const queue: QueueItem[] = [];
const listeners = new Set<Listener>();
let offline = false;
let processing = false;

function emit() {
  const s: QueueStatus = { count: queue.length, offline: offline && queue.length > 0 };
  listeners.forEach((l) => l(s));
}

export function subscribeQueue(l: Listener): () => void {
  listeners.add(l);
  l({ count: queue.length, offline: offline && queue.length > 0 });
  return () => {
    listeners.delete(l);
  };
}

export function enqueuePhoto(item: QueueItem) {
  queue.push(item);
  emit();
  void processLoop();
}

async function uploadOne(item: QueueItem): Promise<void> {
  const path = `${item.event_id}/${item.guest_id}/${Date.now()}-${item.id}.jpg`;
  const { error: upErr } = await supabase.storage
    .from("wedding-photos")
    .upload(path, item.blob, { contentType: "image/jpeg", upsert: false });
  if (upErr) throw upErr;
  const { data: pub } = supabase.storage.from("wedding-photos").getPublicUrl(path);
  const { error: insErr } = await supabase.from("photos").insert({
    guest_id: item.guest_id,
    event_id: item.event_id,
    storage_url: pub.publicUrl || path,
  });
  if (insErr) throw insErr;
}

async function processLoop() {
  if (processing) return;
  processing = true;
  try {
    while (queue.length > 0) {
      const item = queue[0];
      try {
        await uploadOne(item);
        queue.shift();
        offline = false;
        emit();
      } catch (err) {
        offline = true;
        emit();
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    offline = false;
    emit();
  } finally {
    processing = false;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    offline = false;
    emit();
    void processLoop();
  });
  window.addEventListener("offline", () => {
    offline = true;
    emit();
  });
}