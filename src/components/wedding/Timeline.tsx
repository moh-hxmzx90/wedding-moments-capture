import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { GuestSession } from "@/lib/wedding-storage";

interface EventRow {
  id: string;
  title: string;
  status: "upcoming" | "active" | "over";
  couple_association: "sohail_bushra" | "ashu_shayma" | "joint";
  gallery_closes_at: string | null;
  watermark_text?: string | null;
  created_at: string;
}

function Countdown({ target }: { target: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const diff = Math.max(0, new Date(target).getTime() - now);
  if (diff === 0) return <span>Gallery closed</span>;
  const s = Math.floor(diff / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return (
    <span className="tabular-nums">
      {h}h {m.toString().padStart(2, "0")}m {sec.toString().padStart(2, "0")}s
    </span>
  );
}

export function Timeline({
  guest,
  onOpen,
  onSignOut,
}: {
  guest: GuestSession;
  onOpen: (event: EventRow, mode: "camera" | "gallery") => void;
  onSignOut: () => void;
}) {
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    const fetchAll = async () => {
      // Direct reads on `events` are admin-only; the guest app goes through
      // the SECURITY DEFINER RPC which pre-filters by celebration choice.
      const { data } = await supabase.rpc("fetch_events_secure", {
        _attending_for: guest.attending_for ?? "both",
      });
      if (mounted && data) {
        setEvents(data as EventRow[]);
        setLoading(false);
      }
    };
    fetchAll();

    const channel = supabase
      .channel("events-live")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "events" },
        () => fetchAll(),
      )
      .subscribe();

    return () => {
      mounted = false;
      supabase.removeChannel(channel);
    };
  }, [guest.attending_for]);

  // The RPC already applies the celebration-choice filter server-side.
  const filtered = events;

  return (
    <div className="min-h-dvh px-5 pt-8 pb-16 animate-fade-up">
      <header className="flex items-center justify-between mb-8 max-w-md mx-auto">
        <button
          onClick={() => {
            if (confirm("Reset your profile? You'll need to sign in again.")) {
              onSignOut();
            }
          }}
          className="font-body text-[10px] tracking-[0.25em] uppercase text-muted-foreground/70 border border-[var(--gold)]/25 rounded-full px-3 py-1.5 hover:text-gold"
          aria-label="Edit profile"
        >
          ⚙ Reset
        </button>
        <div className="text-right">
          <p className="font-body text-[10px] tracking-[0.35em] text-gold uppercase">Live Timeline</p>
          <h1 className="font-display text-3xl text-foreground italic">Ceremonies</h1>
        </div>
      </header>

      <div className="max-w-md mx-auto space-y-5">
        {loading && <p className="text-muted-foreground text-center">Loading celebrations…</p>}
        {!loading && filtered.length === 0 && (
          <p className="text-center text-muted-foreground italic">No ceremonies yet.</p>
        )}
        {filtered.map((ev) => (
          <EventCard key={ev.id} event={ev} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );
}

function EventCard({
  event,
  onOpen,
}: {
  event: EventRow;
  onOpen: (event: EventRow, mode: "camera" | "gallery") => void;
}) {
  const coupleLabel =
    event.couple_association === "sohail_bushra"
      ? "Sohail ❤ Bushra"
      : event.couple_association === "ashu_shayma"
      ? "Sabir ❤ Sheima"
      : "Joint Celebration";

  if (event.status === "upcoming") {
    return (
      <div className="relative rounded-2xl border border-[var(--gold)]/20 bg-card/40 p-6 opacity-70">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] font-body tracking-[0.3em] uppercase text-muted-foreground">
            {coupleLabel}
          </span>
          <span className="text-[10px] font-body tracking-[0.3em] uppercase text-gold border border-[var(--gold)]/40 rounded-full px-2 py-1">
            🔒 Coming Soon
          </span>
        </div>
        <h3 className="font-display text-2xl text-foreground">{event.title}</h3>
        <p className="font-body text-xs text-muted-foreground mt-2">Doors open soon.</p>
      </div>
    );
  }

  if (event.status === "active") {
    return (
      <div className="relative rounded-2xl border-2 border-[var(--gold)] bg-card/70 p-6 animate-pulse-glow">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] font-body tracking-[0.3em] uppercase text-gold">
            {coupleLabel}
          </span>
          <span className="text-[10px] font-body tracking-[0.3em] uppercase text-foreground bg-gold-gradient rounded-full px-2 py-1">
            ● Live Now
          </span>
        </div>
        <h3 className="font-display text-2xl text-foreground">{event.title}</h3>
        <button
          onClick={() => onOpen(event, "camera")}
          className="mt-5 w-full bg-gold-gradient text-primary-foreground font-body tracking-[0.25em] uppercase text-sm py-4 rounded-full shadow-gold active:scale-[0.98]"
        >
          📸 Open Camera
        </button>
      </div>
    );
  }

  // over
  const closesAt = event.gallery_closes_at;
  const isClosed = closesAt ? new Date(closesAt).getTime() <= Date.now() : false;
  return (
    <div className="relative rounded-2xl border border-[var(--gold)]/30 bg-card/50 p-6">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[10px] font-body tracking-[0.3em] uppercase text-muted-foreground">
          {coupleLabel}
        </span>
        <span className="text-[10px] font-body tracking-[0.3em] uppercase text-muted-foreground">
          Ceremony ended
        </span>
      </div>
      <h3 className="font-display text-2xl text-foreground">{event.title}</h3>
      {closesAt && !isClosed && (
        <p className="font-body text-xs text-gold mt-2">
          Gallery closes in <Countdown target={closesAt} />
        </p>
      )}
      <button
        disabled={isClosed}
        onClick={() => onOpen(event, "gallery")}
        className="mt-5 w-full border-2 border-[var(--gold)] text-gold font-body tracking-[0.25em] uppercase text-sm py-4 rounded-full active:scale-[0.98] disabled:opacity-40"
      >
        {isClosed ? "Gallery Closed" : "⬆ Upload from Gallery"}
      </button>
    </div>
  );
}

export type { EventRow };