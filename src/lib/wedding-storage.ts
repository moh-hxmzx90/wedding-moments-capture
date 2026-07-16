export type CoupleChoice = "sohail_bushra" | "ashu_shayma" | "both";

export interface GuestSession {
  id: string;
  name: string;
  mobile: string;
  attending_for?: CoupleChoice;
}

const KEY = "wedding_guest_session_v1";

export function loadGuest(): GuestSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as GuestSession) : null;
  } catch {
    return null;
  }
}

export function saveGuest(g: GuestSession) {
  localStorage.setItem(KEY, JSON.stringify(g));
}

export function clearGuest() {
  localStorage.removeItem(KEY);
}