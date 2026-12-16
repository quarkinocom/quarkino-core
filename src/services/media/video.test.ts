import { describe, expect, it } from "vitest";
import {
  assertSupportedVideoMime,
  assertVideoWithinLimit,
  isSupportedVideoMime,
  MAX_VIDEO_BYTES,
} from "./video.js";

/** The i18n messageKey of the AppError a thunk throws (M27 — the localized text
 * lives in the catalog, so assert the stable key rather than the message). */
function throwKey(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { messageKey?: string }).messageKey;
  }
  throw new Error("expected the call to throw");
}

describe("video validation (T3.3)", () => {
  it("accepts mp4/webm and rejects everything else", () => {
    expect(isSupportedVideoMime("video/mp4")).toBe(true);
    expect(isSupportedVideoMime("VIDEO/WEBM")).toBe(true);
    expect(isSupportedVideoMime("video/quicktime")).toBe(false);
    expect(throwKey(() => assertSupportedVideoMime("video/quicktime"))).toBe(
      "media.unsupported_video_type",
    );
    expect(() => assertSupportedVideoMime("video/mp4")).not.toThrow();
  });

  it("enforces the byte cap", () => {
    expect(() => assertVideoWithinLimit(MAX_VIDEO_BYTES)).not.toThrow();
    expect(throwKey(() => assertVideoWithinLimit(MAX_VIDEO_BYTES + 1))).toBe(
      "media.video_too_large",
    );
  });
});
