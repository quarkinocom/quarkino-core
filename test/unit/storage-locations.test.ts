import { afterEach, describe, expect, it } from "vitest";
import {
  activeLocation,
  envBaseLocation,
  getMediaStorage,
  isPublicLocation,
  locationForWrite,
  resetMediaStorage,
  setStorageRuntime,
  storageForTarget,
} from "../../src/lib/storage/s3-storage.js";

/**
 * Every stored object is read from the location its ROW names (#158, decision D).
 *
 * Scenario-first:
 *   L1. 🔴 a row's location is a fact about the past: flipping the environment's
 *       mode does not move where a row that names `s3` (or `local`) is read from.
 *   L2. a row with no location — written before #158 — resolves to the place the
 *       environment's mode named, NOT to the active location.
 *   L3. writes go to the policy's target, or the active location; the active
 *       location is the stored one once loaded, the environment's until then.
 *   L4. 🔒 the environment's bucket is public only when declared so.
 *
 * The drivers are told apart by their public URL: the S3 driver joins the
 * bucket's base URL, the local one a `file://` URL under its root.
 */
const S3_BASE = "https://s3.test/test-bucket";
const saved = { ...process.env };

afterEach(() => {
  process.env = { ...saved };
  resetMediaStorage();
});

function isS3(driver: { publicUrl(key: string): string }): boolean {
  return driver.publicUrl("k").startsWith(S3_BASE);
}

describe("L1 — 🔴 a row's location does not follow the environment", () => {
  it("a row naming s3 is read from the bucket under either mode", () => {
    process.env.MEDIA_STORAGE_MODE = "in_process";
    process.env.MEDIA_LOCAL_ROOT = "/tmp/quarkino-locations-test";
    expect(isS3(storageForTarget("s3"))).toBe(true);
    expect(isS3(storageForTarget("local"))).toBe(false);
  });

  it("a row naming local is read from the disk under either mode", () => {
    process.env.MEDIA_STORAGE_MODE = "direct";
    expect(isS3(storageForTarget("local"))).toBe(false);
    expect(isS3(storageForTarget("s3"))).toBe(true);
  });
});

describe("L2 — a row with no location is where the environment's mode wrote it", () => {
  it("null resolves to the mode's location, not to the active one", () => {
    process.env.MEDIA_STORAGE_MODE = "direct";
    setStorageRuntime({ activeLocation: "local" });
    expect(envBaseLocation()).toBe("s3");
    expect(isS3(storageForTarget(null))).toBe(true);
  });
});

describe("L3 — where a write goes", () => {
  it("the environment seeds the active location until a stored one is loaded", () => {
    process.env.MEDIA_STORAGE_MODE = "in_process";
    expect(activeLocation()).toBe("local");
    setStorageRuntime({ activeLocation: "s3" });
    expect(activeLocation()).toBe("s3");
    expect(isS3(getMediaStorage())).toBe(true);
  });

  it("a policy's target wins; a policy without one writes to the active location", () => {
    setStorageRuntime({ activeLocation: "local" });
    expect(locationForWrite("docs")).toBe("docs");
    expect(locationForWrite(null)).toBe("local");
    expect(locationForWrite(undefined)).toBe("local");
  });

  it("an unconfigured name throws, naming it — nothing falls back", () => {
    expect(() => storageForTarget("nowhere")).toThrow(/"nowhere"/);
  });
});

describe("L4 — 🔒 public only when declared", () => {
  it("the environment's bucket is private unless S3_PUBLIC says true", () => {
    delete process.env.S3_PUBLIC;
    expect(isPublicLocation("s3")).toBe(false);
    process.env.S3_PUBLIC = "true";
    expect(isPublicLocation("s3")).toBe(true);
    expect(isPublicLocation("local")).toBe(false);
  });
});
