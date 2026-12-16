/**
 * Video handling for M3. Videos are stored and served **as-is** — no transcode,
 * no poster frames — so the client is expected to upload web-ready formats
 * (H.264 MP4 / WebM). We still enforce a type allow-list and a byte cap.
 */
import { MediaTooLargeError, UnsupportedMediaError } from "../../utils/app-error.js";

const ALLOWED_VIDEO_MIME = new Set(["video/mp4", "video/webm"]);

/** Generous cap — a single product clip, not a film. */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024; // 200 MB

export function isSupportedVideoMime(mimeType: string): boolean {
  return ALLOWED_VIDEO_MIME.has(mimeType.toLowerCase());
}

/** Throw if a video's bytes exceed the cap. */
export function assertVideoWithinLimit(sizeBytes: number): void {
  if (sizeBytes > MAX_VIDEO_BYTES) {
    throw new MediaTooLargeError({
      messageKey: "media.video_too_large",
      params: { mb: Math.round(MAX_VIDEO_BYTES / (1024 * 1024)) },
    });
  }
}

/** Throw {@link UnsupportedMediaError} for a non-video (used by callers guarding kind). */
export function assertSupportedVideoMime(mimeType: string): void {
  if (!isSupportedVideoMime(mimeType)) {
    throw new UnsupportedMediaError({
      messageKey: "media.unsupported_video_type",
      params: { type: mimeType },
    });
  }
}
