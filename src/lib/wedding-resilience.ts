export const LIVE_LEASE_MS = 60_000;
export const MAX_GALLERY_BYTES = 50 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 60;
export function liveVerified(lastSyncedAt: number, online: boolean, now = Date.now()) {
  return online && lastSyncedAt > 0 && now - lastSyncedAt < LIVE_LEASE_MS;
}
export function galleryFileError(size: number) {
  if (size <= 1024) return "This file could not be read. Please download it to your phone and choose it again.";
  if (size > MAX_GALLERY_BYTES) return "This video is over 50 MB. Please choose a shorter clip.";
  return null;
}
export function galleryFingerprint(eventId: string, file: Pick<File, "name" | "size" | "lastModified">) {
  return `${eventId}_${file.name}_${file.size}_${file.lastModified}`;
}
export function permanentUploadError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const e = error as Record<string, unknown>;
  // Do not classify generic permission/configuration failures as permanent.
  return /guest.*(deleted|not found|does not exist)|event.*(ended|closed|not active)|ceremony.*(ended|closed)/i.test(String(e.message ?? ""));
}