export type CoupleChoice = "sohail_bushra" | "ashu_shayma" | "both";

export interface GuestSession {
  id: string;
  name: string;
  mobile: string;
  attending_for?: CoupleChoice;
  attending_confirmed?: boolean;
}

const KEY = "wedding_guest_session_v1";
let memoryGuest: GuestSession | null = null;

export function loadGuest(): GuestSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as GuestSession) : memoryGuest;
  } catch {
    return memoryGuest;
  }
}

export function saveGuest(g: GuestSession) {
  memoryGuest = g;
  try { localStorage.setItem(KEY, JSON.stringify(g)); } catch { /* private mode */ }
}

export function clearGuest() {
  memoryGuest = null;
  try { localStorage.removeItem(KEY); } catch { /* private mode */ }
}