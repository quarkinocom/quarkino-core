import { describe, expect, it } from "vitest";
import {
  contentKey,
  extFromMime,
  joinPublicUrl,
  mediaPath,
  sha256Hex,
  variantKey,
} from "./keys.js";

describe("storage keys (content-addressing)", () => {
  it("derives a stable sha256 for the same bytes", () => {
    const a = sha256Hex(Buffer.from("hello"));
    const b = sha256Hex(Buffer.from("hello"));
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("maps supported mime types to extensions and rejects others", () => {
    expect(extFromMime("image/jpeg")).toBe("jpg");
    expect(extFromMime("image/png")).toBe("png");
    expect(extFromMime("image/webp")).toBe("webp");
    expect(extFromMime("video/mp4")).toBe("mp4");
    expect(extFromMime("video/webm")).toBe("webm");
    expect(extFromMime("IMAGE/PNG")).toBe("png"); // case-insensitive
    expect(extFromMime("image/svg+xml")).toBe("svg"); // sanitized menu icons (M12)
    expect(() => extFromMime("image/gif")).toThrow(/Unsupported media type/);
  });

  it("builds a content-addressed key that depends only on the bytes", () => {
    const bytes = Buffer.from("some image bytes");
    const key = contentKey(bytes, "png");
    expect(key).toBe(`media/${sha256Hex(bytes)}.png`);
    // identical bytes → identical key (dedupe); the name never leaks in
    expect(contentKey(Buffer.from("some image bytes"), "png")).toBe(key);
    // different bytes → different key
    expect(contentKey(Buffer.from("other"), "png")).not.toBe(key);
  });

  it("groups variants under the original's checksum", () => {
    expect(variantKey("abc123", "thumb", "webp")).toBe("media/abc123/thumb.webp");
  });

  it("joins the public base url and key with exactly one slash", () => {
    expect(joinPublicUrl("https://cdn.example.com/bucket", "media/x.png")).toBe(
      "https://cdn.example.com/bucket/media/x.png",
    );
    expect(joinPublicUrl("https://cdn.example.com/bucket/", "/media/x.png")).toBe(
      "https://cdn.example.com/bucket/media/x.png",
    );
  });

  it("builds proxy media paths (with and without a variant)", () => {
    expect(mediaPath("clx123")).toBe("/media/clx123");
    expect(mediaPath("clx123", "webp")).toBe("/media/clx123/webp");
  });
});
