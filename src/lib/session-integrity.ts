import { supabase } from "@/integrations/supabase/client";
import { clearGuest, loadGuest } from "./wedding-storage";
import { purgeDeletedGuest } from "./upload-queue";

// Verifies the locally-stored guest still exists in the database.
// Returns true when the session is valid (or when we can't reach the
// network — we do NOT sign the user out on transient failures).
export async function verifyGuestSession(): Promise<boolean> {
  const g = loadGuest();
  if (!g) return false;
  try {
    const { data, error } = await supabase.rpc("check_guest_session", {
      _guest_id: g.id,
    });
    if (error) return true; // network / transient — trust local session
    if (data === false) {
      await purgeDeletedGuest(g.id);
      clearGuest();
      return false;
    }
    return true;
  } catch {
    return true;
  }
}