import { describe, expect, it } from "vitest";
import {
  MAX_RENDITIONS,
  MAX_RENDITION_DIMENSION,
  maxBytesForKind,
  normalizeExtensions,
  normalizeKindMaxBytes,
  normalizeKinds,
  normalizeMimeTypes,
  normalizeRenditionSet,
  normalizeUploadPolicy,
  type ResolvedUploadPolicy,
} from "../../src/services/media/upload-policy.js";
import { AppError } from "../../src/utils/app-error.js";

/**
 * What makes an upload policy invalid (M36 T36.1a AC3, AC5, AC6).
 *
 * Pure, and deliberately so: a policy is the security boundary of an upload,
 * and the rules that decide whether one is well-formed must be assertable
 * without a database, a request or a file.
 */

/** The message key a refusal carries, or `undefined` when it did not refuse. */
function refusalKey(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.messageKey : `unexpected: ${String(error)}`;
  }
}

const BASE = { key: "docs", name: "Documents", maxBytes: 1024 };

describe("upload policy validation (T36.1a)", () => {
  describe("AC3 — an allow-list is validated on write", () => {
    it("refuses a MIME type that is not `type/subtype`", () => {
      expect(refusalKey(() => normalizeMimeTypes(["application/pdf", "not a mime"]))).toBe(
        "upload_policy.mime_invalid",
      );
    });

    it("refuses a MIME type carrying parameters, rather than silently never matching one", () => {
      // `text/plain; charset=utf-8` would never equal the `text/plain` a sniff
      // produces, so an allow-list holding it would quietly accept nothing.
      expect(refusalKey(() => normalizeMimeTypes(["text/plain; charset=utf-8"]))).toBe(
        "upload_policy.mime_invalid",
      );
    });

    it("keeps the `*` wildcard the setting it replaces supported", () => {
      expect(normalizeMimeTypes(["*"])).toEqual(["*"]);
    });

    it("lower-cases and de-duplicates, preserving order", () => {
      expect(normalizeMimeTypes(["Image/PNG", " image/png ", "image/webp"])).toEqual([
        "image/png",
        "image/webp",
      ]);
    });

    it("normalises an extension with or without its dot, and refuses a path", () => {
      expect(normalizeExtensions([".PDF", "png"])).toEqual(["pdf", "png"]);
      expect(refusalKey(() => normalizeExtensions(["../etc/passwd"]))).toBe(
        "upload_policy.extension_invalid",
      );
    });

    it("refuses a kind that is not an asset kind", () => {
      expect(normalizeKinds(["image", "RAW"])).toEqual(["IMAGE", "RAW"]);
      expect(refusalKey(() => normalizeKinds(["DOCUMENT"]))).toBe("upload_policy.kind_unknown");
    });
  });

  describe("AC6 — an inverted or non-integer bound is refused", () => {
    it("refuses maxFiles below minFiles", () => {
      expect(refusalKey(() => normalizeUploadPolicy({ ...BASE, minFiles: 5, maxFiles: 2 }))).toBe(
        "upload_policy.files_range_inverted",
      );
    });

    it("refuses maxBytes below minBytes", () => {
      expect(
        refusalKey(() => normalizeUploadPolicy({ ...BASE, minBytes: 500, maxBytes: 100 })),
      ).toBe("upload_policy.bytes_range_inverted");
    });

    it("catches an inversion against the STORED bound a patch does not mention", () => {
      // Raising `minBytes` past a `maxBytes` that is not in the request is
      // still an inverted range; checking only what the request carries is how
      // one arrives.
      expect(
        refusalKey(() =>
          normalizeUploadPolicy(
            { minBytes: 900 },
            {
              minFiles: 0,
              maxFiles: 1,
              minBytes: 0,
              maxBytes: 100,
              isPrivate: false,
              storageTarget: null,
            },
          ),
        ),
      ).toBe("upload_policy.bytes_range_inverted");
    });

    it("refuses a fractional or negative size — sizes are integer bytes (D36.5)", () => {
      expect(refusalKey(() => normalizeUploadPolicy({ ...BASE, maxBytes: 10.5 }))).toBe(
        "upload_policy.size_not_integer",
      );
      expect(refusalKey(() => normalizeUploadPolicy({ ...BASE, minBytes: -1 }))).toBe(
        "upload_policy.size_not_integer",
      );
    });

    it("refuses a policy that accepts no files at all", () => {
      expect(refusalKey(() => normalizeUploadPolicy({ ...BASE, minFiles: 0, maxFiles: 0 }))).toBe(
        "upload_policy.max_files_too_small",
      );
    });

    it("accepts a well-formed policy", () => {
      const out = normalizeUploadPolicy({
        ...BASE,
        minFiles: 1,
        maxFiles: 3,
        minBytes: 1,
        allowedMimeTypes: ["application/pdf"],
        allowedKinds: ["RAW"],
      });
      expect(out).toMatchObject({ key: "docs", maxFiles: 3, allowedKinds: ["RAW"] });
    });
  });

  describe("AC5 — the key is a machine key", () => {
    it("refuses anything that is not lower-snake", () => {
      expect(refusalKey(() => normalizeUploadPolicy({ ...BASE, key: "Passport Scans" }))).toBe(
        "upload_policy.key_invalid",
      );
      expect(refusalKey(() => normalizeUploadPolicy({ ...BASE, key: "1st" }))).toBe(
        "upload_policy.key_invalid",
      );
    });
  });

  describe("the per-kind cap", () => {
    it("refuses an unknown kind and a non-integer cap", () => {
      expect(refusalKey(() => normalizeKindMaxBytes({ DOCUMENT: 10 }))).toBe(
        "upload_policy.kind_unknown",
      );
      expect(refusalKey(() => normalizeKindMaxBytes({ IMAGE: 1.5 }))).toBe(
        "upload_policy.size_not_integer",
      );
    });

    it("overrides maxBytes only for the kinds it names", () => {
      const policy = {
        maxBytes: 100,
        kindMaxBytes: { VIDEO: 5000 },
      } as unknown as ResolvedUploadPolicy;
      expect(maxBytesForKind(policy, "VIDEO")).toBe(5000);
      expect(maxBytesForKind(policy, "RAW")).toBe(100);
    });
  });

  describe("T36.4a AC5 — an invalid rendition spec is refused", () => {
    it("refuses a rendition name that is not a machine key", () => {
      expect(refusalKey(() => normalizeRenditionSet({ "Big Thumb": { width: 10 } }))).toBe(
        "upload_policy.rendition_name_invalid",
      );
    });

    it("refuses a non-integer or non-positive dimension", () => {
      expect(refusalKey(() => normalizeRenditionSet({ thumb: { width: 0 } }))).toBe(
        "upload_policy.rendition_invalid",
      );
      expect(refusalKey(() => normalizeRenditionSet({ thumb: { height: "200" } }))).toBe(
        "upload_policy.rendition_invalid",
      );
    });

    it("caps the count and the dimensions — a rendition set is a CPU and storage multiplier", () => {
      const many = Object.fromEntries(
        Array.from({ length: MAX_RENDITIONS + 1 }, (_, i) => [`r${i}`, { width: 10 }]),
      );
      expect(refusalKey(() => normalizeRenditionSet(many))).toBe(
        "upload_policy.too_many_renditions",
      );
      expect(
        refusalKey(() => normalizeRenditionSet({ huge: { width: MAX_RENDITION_DIMENSION + 1 } })),
      ).toBe("upload_policy.rendition_too_large");
    });

    it("accepts a video poster rendition declared by its offset", () => {
      expect(normalizeRenditionSet({ poster: { fromVideoAtSec: 1, width: 800 } })).toEqual({
        poster: { width: 800, fromVideoAtSec: 1 },
      });
    });

    it("accepts an empty set — a policy may imply no renditions at all", () => {
      expect(normalizeRenditionSet({})).toEqual({});
      expect(normalizeRenditionSet(undefined)).toEqual({});
    });
  });
});
