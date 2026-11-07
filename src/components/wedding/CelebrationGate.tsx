import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { saveGuest, type CoupleChoice, type GuestSession } from "@/lib/wedding-storage";

const OPTIONS: {
  value: CoupleChoice;
  title: string;
  subtitle: string;
  tintClass: string;
}[] = [
  {
    value: "sohail_bushra",
    title: "SOHAIL ❤ BUSHRA",
    subtitle: "A love written in the stars",
    tintClass: "border-[oklch(0.72_0.14_15)]/70 shadow-[0_0_30px_-8px_oklch(0.72_0.14_15/40%)]",
  },
  {
    value: "ashu_shayma",
    title: "SABIR ❤ SHEIMA",
    subtitle: "Two hearts, one journey",
    tintClass: "border-[oklch(0.72_0.09_175)]/70 shadow-[0_0_30px_-8px_oklch(0.72_0.09_175/40%)]",
  },
  {
    value: "both",
    title: "BOTH — JOINT CELEBRATIONS",
    subtitle: "Bear witness to every moment",
    tintClass: "border-[var(--gold)] shadow-gold",
  },
];

export function CelebrationGate({
  guest,
  onDone,
}: {
  guest: GuestSession;
  onDone: (g: GuestSession) => void;
}) {
  const [selected, setSelected] = useState<CoupleChoice | null>(null);
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);

  const confirm = async () => {
    if (!selected || busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      const { error } = await supabase.rpc("update_guest_attending", {
        _guest_id: guest.id,
        _attending_for: selected,
      });
      if (error) throw error;
      const next = { ...guest, attending_for: selected, attending_confirmed: true };
      saveGuest(next);
      onDone(next);
    } catch { toast.error("Could not confirm your selection. Please try again."); }
    finally {
      busy.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="min-h-dvh px-6 py-10 animate-fade-up">
      <div className="max-w-md mx-auto text-center">
        <p className="font-body text-xs tracking-[0.4em] text-gold uppercase mb-3">
          Welcome, {guest.name}
        </p>
        <h2 className="font-display text-4xl text-foreground italic">
          Who are you here<br />to <span className="text-gold">celebrate?</span>
        </h2>
        <div className="flex items-center gap-3 justify-center my-6">
          <span className="h-px w-8 bg-[var(--gold)]/50" />
          <span className="text-gold">✦</span>
          <span className="h-px w-8 bg-[var(--gold)]/50" />
        </div>

        <div className="space-y-4 mt-8">
          {OPTIONS.map((opt) => {
            const isSelected = selected === opt.value;
            return (
              <Button variant="ghost"
                key={opt.value}
                type="button"
                onClick={() => setSelected(opt.value)}
                className={`w-full text-left p-6 rounded-2xl border-2 bg-card/60 backdrop-blur transition-all ${opt.tintClass} ${
                  isSelected ? "scale-[1.02] ring-2 ring-[var(--gold)]" : "opacity-80"
                }`}
              >
                <div className="flex items-start gap-3">
                  <span
                    className={`mt-1 h-5 w-5 rounded-full border-2 border-[var(--gold)] flex items-center justify-center shrink-0 ${
                      isSelected ? "bg-gold-gradient" : ""
                    }`}
                  >
                    {isSelected && <span className="h-2 w-2 rounded-full bg-primary-foreground" />}
                  </span>
                  <div>
                    <p className="font-display text-xl text-foreground tracking-wide">{opt.title}</p>
                    <p className="font-body text-xs text-muted-foreground mt-1 italic">{opt.subtitle}</p>
                  </div>
                </div>
              </Button>
            );
          })}
        </div>

        <Button
          onClick={confirm}
          disabled={!selected || loading}
          className="mt-8 w-full bg-gold-gradient text-primary-foreground font-body tracking-[0.25em] uppercase text-sm py-4 rounded-full shadow-gold hover:brightness-110 active:scale-[0.98] transition disabled:opacity-40"
        >
          {loading ? "Confirming…" : "Continue"}
        </Button>
      </div>
    </div>
  );
}