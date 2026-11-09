import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { CoupleChoice } from "./wedding-storage";

export interface EventRow {
  id: string;
  title: string;
  status: string;
  couple_association: "sohail_bushra" | "ashu_shayma" | "joint";
  gallery_closes_at: string | null;
  watermark_text?: string | null;
  created_at: string;
}

// Simple, loop-free loader: cached copy first, one fetch on mount,
// realtime updates, and a refresh when the tab comes back or goes online.
export function useCeremonies(choice: CoupleChoice = "both") {
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    let mounted = true;
    let inFlight = false;
    const key = `wedding_schedule_v1_${choice}`;
    try {
      const cached = JSON.parse(localStorage.getItem(key) ?? "null");
      if (Array.isArray(cached?.events)) { setEvents(cached.events); setLoading(false); }
    } catch { /* unavailable storage */ }
    const refresh = async () => {
      if (inFlight || !mounted) return;
      inFlight = true;
      try {
        const { data, error } = await supabase.rpc("fetch_events_secure", { _attending_for: choice });
        if (!mounted) return;
        if (error || !data) { setOnline(false); return; }
        setEvents(data as EventRow[]);
        setOnline(true);
        try { localStorage.setItem(key, JSON.stringify({ events: data })); } catch { /* optional */ }
      } catch { if (mounted) setOnline(false); }
      finally { inFlight = false; if (mounted) setLoading(false); }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    const onOnline = () => void refresh();
    const channel = supabase.channel(`events-live-${choice}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "events" }, () => void refresh())
      .subscribe();
    void refresh();
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted = false;
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [choice]);
  return { events, loading, verified: online };
}
