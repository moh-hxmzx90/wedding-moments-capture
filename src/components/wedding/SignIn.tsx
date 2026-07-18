import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { saveGuest, type CoupleChoice, type GuestSession } from "@/lib/wedding-storage";

export function SignIn({ onDone }: { onDone: (g: GuestSession) => void }) {
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !mobile.trim()) return;
    setLoading(true);
    setError(null);
    const trimmedMobile = mobile.trim();
    const trimmedName = name.trim();
    const toChoice = (v: string | null | undefined): CoupleChoice | undefined =>
      v === "sohail_bushra" || v === "ashu_shayma" || v === "both" ? v : undefined;
    try {
      // 1. Look up existing guest by mobile — treat as returning-user login.
      const { data: existing, error: lookupErr } = await supabase
        .from("guests")
        .select("id, name, mobile, attending_for")
        .eq("mobile", trimmedMobile)
        .maybeSingle();
      if (lookupErr) throw lookupErr;

      if (existing) {
        const g: GuestSession = {
          id: existing.id,
          name: existing.name,
          mobile: existing.mobile,
          attending_for: toChoice(existing.attending_for),
        };
        saveGuest(g);
        onDone(g);
        return;
      }

      // 2. First-time guest — insert.
      const { data, error } = await supabase
        .from("guests")
        .insert({ name: trimmedName, mobile: trimmedMobile, attending_for: "both" })
        .select("id, name, mobile, attending_for")
        .single();
      if (error) throw error;
      const g: GuestSession = {
        id: data.id,
        name: data.name,
        mobile: data.mobile,
        attending_for: undefined,
      };
      saveGuest(g);
      onDone(g);
    } catch (err: any) {
      setError(err.message ?? "Could not sign you in.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-6 py-10 animate-fade-up">
      <div className="w-full max-w-sm text-center">
        <p className="font-body text-xs tracking-[0.4em] text-gold uppercase mb-4">You are invited</p>
        <h1 className="font-display text-5xl leading-tight text-foreground mb-2">
          Wedding<br/>
          <span className="text-gold italic">Moments</span>
        </h1>
        <div className="flex items-center gap-3 justify-center my-6">
          <span className="h-px w-10 bg-[var(--gold)]/50" />
          <span className="text-gold text-lg">✦</span>
          <span className="h-px w-10 bg-[var(--gold)]/50" />
        </div>
        <p className="font-display text-lg text-muted-foreground italic mb-8">
          Kindly share your name and number so we may remember your presence.
        </p>

        <form onSubmit={submit} className="space-y-4 text-left">
          <label className="block">
            <span className="font-body text-xs tracking-[0.25em] text-gold uppercase">First Name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={100}
              className="mt-2 w-full bg-transparent border-b-2 border-[var(--gold)]/40 focus:border-[var(--gold)] outline-none py-3 text-xl font-display text-foreground placeholder:text-muted-foreground/50"
              placeholder="Your name"
            />
          </label>
          <label className="block">
            <span className="font-body text-xs tracking-[0.25em] text-gold uppercase">Mobile Number</span>
            <input
              type="tel"
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              required
              inputMode="tel"
              maxLength={20}
              className="mt-2 w-full bg-transparent border-b-2 border-[var(--gold)]/40 focus:border-[var(--gold)] outline-none py-3 text-xl font-display text-foreground placeholder:text-muted-foreground/50"
              placeholder="+91 98765 43210"
            />
          </label>

          {error && <p className="text-destructive text-sm font-body">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-gold-gradient text-primary-foreground font-body tracking-[0.25em] uppercase text-sm py-4 rounded-full shadow-gold hover:brightness-110 active:scale-[0.98] transition disabled:opacity-60 mt-6"
          >
            {loading ? "Entering…" : "Enter Celebration"}
          </button>
        </form>
      </div>
    </div>
  );
}