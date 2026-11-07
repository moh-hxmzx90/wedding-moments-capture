import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { CoupleChoice } from "./wedding-storage";
import { liveVerified } from "./wedding-resilience";

export interface EventRow {
  id: string;
  title: string;
  status: string;
  couple_association: "sohail_bushra" | "ashu_shayma" | "joint";
  gallery_closes_at: string | null;
  watermark_text?: string | null;
  created_at: string;
}
export function useCeremonies(choice: CoupleChoice = "both") {
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [verified, setVerified] = useState(false);
  useEffect(() => {
    let mounted = true;
    let inFlight = false;
    let synced = 0; // Cached data never grants a live lease in a new tab.
    const key = `wedding_schedule_v1_${choice}`;
    try {
      const cached = JSON.parse(localStorage.getItem(key) ?? "null");
      if (Array.isArray(cached?.events)) { setEvents(cached.events); setLoading(false); }
    } catch { /* unavailable storage */ }
    const refresh = async () => {
      if (inFlight || !mounted) return;
      if (!navigator.onLine) { setVerified(false); return; }
      inFlight = true;
      try {
        const { data, error } = await supabase.rpc("fetch_events_secure", { _attending_for: choice }).abortSignal(AbortSignal.timeout(10_000));
        if (!mounted) return;
        if (error || !data) { setVerified(false); return; }
        synced = Date.now();
        setEvents(data as EventRow[]);
        setLoading(false);
        setVerified(liveVerified(synced, navigator.onLine));
        try { localStorage.setItem(key, JSON.stringify({ events: data, lastSyncedAt: synced })); } catch { /* optional cache */ }
      } catch { if (mounted) setVerified(false); }
      finally { inFlight = false; }
    };
    const onResume = () => { if (document.visibilityState === "visible") void refresh(); };
    const onOffline = () => setVerified(false);
    let channel = supabase.channel(`events-live-${choice}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "events" }, () => void refresh()).subscribe();
    const onPageShow = () => {
      void supabase.removeChannel(channel);
      channel = supabase.channel(`events-live-${choice}-${Date.now()}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "events" }, () => void refresh()).subscribe();
      void refresh();
    };
    void refresh();
    const poll = setInterval(() => void refresh(), 20_000);
    const lease = setInterval(() => { if (mounted && !liveVerified(synced, navigator.onLine)) setVerified(false); }, 1000);
    window.addEventListener("online", onResume);
    window.addEventListener("offline", onOffline);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      mounted = false;
      clearInterval(poll); clearInterval(lease);
      window.removeEventListener("online", onResume); window.removeEventListener("offline", onOffline);
      window.removeEventListener("pageshow", onPageShow); document.removeEventListener("visibilitychange", onResume);
      void supabase.removeChannel(channel);
    };
  }, [choice]);
  return { events, loading, verified };
}