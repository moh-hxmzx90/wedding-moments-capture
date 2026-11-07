import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { saveGuest, type CoupleChoice, type GuestSession } from "@/lib/wedding-storage";
import { normalizeMobile, isValidE164 } from "@/lib/phone";

export function SignIn({ onDone }: { onDone: (g: GuestSession) => void }) {
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy.current || !name.trim() || !mobile.trim()) return;
    setLoading(true);
    setError(null);
    const trimmedName = name.trim();
    const normalizedMobile = normalizeMobile(mobile);
    if (!isValidE164(normalizedMobile)) {
      setLoading(false);
      setError("Please enter a valid mobile number (with country code).");
      return;
    }
    const toChoice = (v: string | null | undefined): CoupleChoice | undefined =>
      v === "sohail_bushra" || v === "ashu_shayma" || v === "both" ? v : undefined;
    try {
      busy.current = true;
      // Secure RPC: returns existing guest by mobile, or inserts a new one.
      // Direct read/write on `guests` is no longer permitted by RLS.
      const { data, error } = await supabase.rpc("register_or_fetch_guest", {
        _name: trimmedName,
        _mobile: normalizedMobile,
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) throw new Error("Could not register guest.");
      const g: GuestSession = {
        id: row.id,
        name: row.name,
        mobile: row.mobile,
        // Brand-new guests must go through the Celebration Gate.
        // Returning guests keep whatever choice they saved previously.
        attending_for: row.is_new ? undefined : toChoice(row.attending_for),
      };
      saveGuest(g);
      onDone(g);
    } catch (err: any) {
      setError(err.message ?? "Could not sign you in.");
    } finally {
      busy.current = false;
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

          <Button
            type="submit"
            disabled={loading}
            className="w-full bg-gold-gradient text-primary-foreground font-body tracking-[0.25em] uppercase text-sm py-4 rounded-full shadow-gold hover:brightness-110 active:scale-[0.98] transition disabled:opacity-60 mt-6"
          >
            {loading ? "Entering…" : "Enter Celebration"}
          </Button>
        </form>
      </div>
    </div>
  );
}