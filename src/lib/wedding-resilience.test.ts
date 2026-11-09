import { describe, expect, it } from "vitest";
import { galleryFileError, galleryFingerprint, liveVerified, permanentUploadError } from "./wedding-resilience";

describe("wedding resilience rules", () => {
  it("live status expires after 60 seconds or when offline", () => {
    expect(liveVerified(1000, true, 50_000)).toBe(true);
    expect(liveVerified(1000, true, 61_001)).toBe(false);
    expect(liveVerified(1000, false, 2000)).toBe(false);
    expect(liveVerified(0, true, 10)).toBe(false);
  });
  it("rejects gallery files over 50 MB or unreadable", () => {
    expect(galleryFileError(51 * 1024 * 1024)).toMatch(/50 MB/);
    expect(galleryFileError(500)).toMatch(/could not be read/);
    expect(galleryFileError(5 * 1024 * 1024)).toBeNull();
  });
  it("fingerprints duplicates per ceremony", () => {
    const f = { name: "a.jpg", size: 10, lastModified: 5 };
    expect(galleryFingerprint("e1", f)).not.toBe(galleryFingerprint("e2", f));
  });
  it("only treats deleted guests or closed ceremonies as permanent", () => {
    expect(permanentUploadError({ message: "Guest not found" })).toBe(true);
    expect(permanentUploadError({ message: "Event ended" })).toBe(true);
    expect(permanentUploadError({ message: "permission denied" })).toBe(false);
  });
});
