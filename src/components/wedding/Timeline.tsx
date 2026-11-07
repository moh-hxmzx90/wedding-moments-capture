import { useEffect, useRef, useState } from "react";
import type { GuestSession } from "@/lib/wedding-storage";
import { useCeremonies, type EventRow } from "@/lib/use-ceremonies";
import { subscribeQueue } from "@/lib/upload-queue";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog";
export type { EventRow } from "@/lib/use-ceremonies";

export function Timeline({ guest, onOpen, onSignOut }: { guest: GuestSession; onOpen: (event: EventRow, mode: "camera" | "gallery") => void; onSignOut: () => void }) {
  const { events, loading, verified } = useCeremonies(guest.attending_for);
  const [reset, setReset] = useState(false);
  const [pending, setPending] = useState(0);
  const tapped = useRef(false);
  useEffect(() => subscribeQueue(s => setPending(s.count)), []);
  const couple = guest.attending_for === "sohail_bushra" ? "Sohail & Bushra" : guest.attending_for === "ashu_shayma" ? "Sabir & Sheima" : "Sohail & Bushra · Sabir & Sheima";
  const open = (ev: EventRow, mode: "camera" | "gallery") => {
    if (!verified || tapped.current) return;
    tapped.current = true;
    onOpen(ev, mode);
    window.setTimeout(() => { tapped.current = false; }, 600);
  };
  return <div className="min-h-dvh px-5 pb-16 timeline-page">
    <header className="flex items-start justify-between gap-3 mb-8 max-w-md mx-auto">
      <Button variant="outline" size="sm" className="rounded-full font-body" onClick={() => setReset(true)}>⚙ Reset</Button>
      <div className="text-right"><p className="font-body text-xs text-gold">{couple}</p><h1 className="font-display text-3xl italic">Ceremonies</h1></div>
    </header>
    {!verified && <p role="status" className="max-w-md mx-auto mb-6 text-xs font-body text-muted-foreground bg-secondary rounded-lg p-3">📡 Offline — Reconnecting to sync live ceremony status…</p>}
    <div className="max-w-md mx-auto ceremony-track" aria-busy={loading}>
      {loading ? [0, 1, 2].map(i => <div key={i} className="ceremony-node"><span className="ceremony-dot" /><div className="ceremony-card skeleton-card" aria-label="Loading ceremony"><div className="shimmer h-3 w-2/3 rounded"/><div className="shimmer h-7 w-4/5 rounded mt-5"/><div className="shimmer h-12 rounded-full mt-5"/></div></div>) : events.length === 0 ? <p className="font-body text-sm text-muted-foreground">No ceremonies yet.</p> : events.map(ev => {
        const active = ev.status === "active" || ev.status === "live";
        const gallery = ev.status === "over" || ev.status === "grace";
        const upcoming = ev.status === "upcoming";
        return <div className="ceremony-node" key={ev.id}><span className={`ceremony-dot ${active ? "is-live" : ""}`}/><article className={`ceremony-card ${active ? "border-primary" : ""}`}>
          <div className="flex flex-wrap justify-between gap-2 text-xs font-body text-muted-foreground"><span>{ev.couple_association === "joint" ? "Joint Celebration" : ev.couple_association === "sohail_bushra" ? "Sohail ❤ Bushra" : "Sabir ❤ Sheima"}</span><span className={active ? "text-gold" : ""}>{active ? "● Live Now" : upcoming ? "🔒 Coming Soon" : "Ceremony ended"}</span></div>
          <h2 className="font-display text-2xl mt-3">{ev.title}</h2>
          {upcoming ? <p className="font-body text-xs text-muted-foreground mt-5">Doors open soon.</p> : <Button variant={active ? "default" : "outline"} disabled={!verified || (!active && !gallery)} onClick={() => open(ev, active ? "camera" : "gallery")} className="mt-5 h-auto min-h-12 w-full rounded-full whitespace-normal text-xs font-body">{!verified ? "📡 Waiting for connection to verify live status…" : active ? "📸 Open Camera" : gallery ? "⬆ Upload from Gallery" : "Gallery Closed"}</Button>}
        </article></div>;
      })}
    </div>
    <AlertDialog open={reset} onOpenChange={setReset}><AlertDialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md"><AlertDialogTitle>Reset your profile?</AlertDialogTitle><AlertDialogDescription>You’ll need to sign in again.{pending > 0 && <span className="block mt-3">☁️ {pending} memories are still uploading. They will safely finish syncing in the background even if you reset.</span>}</AlertDialogDescription><AlertDialogFooter><AlertDialogCancel>Keep profile</AlertDialogCancel><AlertDialogAction onClick={onSignOut}>Reset</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}
