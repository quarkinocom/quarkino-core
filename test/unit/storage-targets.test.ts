import { describe, expect, it } from "vitest";
import { S3_ENV_KEYS } from "../../src/lib/storage/s3-storage.js";
import {
  readStorageTargets,
  findStorageTarget,
  TARGET_ENV_PREFIX,
  TARGET_NAME_PATTERN,
  TARGET_REQUIRED_SUFFIXES,
  RESERVED_LOCATION_NAMES,
} from "../../src/lib/storage/targets.js";

/**
 * Named storage targets, as configuration (M60 T60.9 AC 2, AC 4).
 *
 * Pure: every case here builds its own `env` record and hands it in, so nothing
 * depends on the machine the suite runs on and nothing has to be restored
 * afterwards.
 */
const complete = (name: string, over: Record<string, string> = {}) => ({
  [`${TARGET_ENV_PREFIX}${name.toUpperCase()}_ENDPOINT`]: "https://eu2.example.test",
  [`${TARGET_ENV_PREFIX}${name.toUpperCase()}_REGION`]: "eu2",
  [`${TARGET_ENV_PREFIX}${name.toUpperCase()}_BUCKET`]: `bucket-${name}`,
  [`${TARGET_ENV_PREFIX}${name.toUpperCase()}_ACCESS_KEY_ID`]: "key",
  [`${TARGET_ENV_PREFIX}${name.toUpperCase()}_SECRET_ACCESS_KEY`]: "secret",
  [`${TARGET_ENV_PREFIX}${name.toUpperCase()}_PUBLIC_BASE_URL`]: `https://cdn.example.test/${name}`,
  [`${TARGET_ENV_PREFIX}${name.toUpperCase()}_PUBLIC`]: "false",
  ...over,
});

describe("storage targets are configuration, and incomplete configuration is not a target", () => {
  it("🔴 demands exactly the keys the primary bucket demands", () => {
    // The anti-drift guard. `TARGET_REQUIRED_SUFFIXES` is written out rather
    // than derived from `S3_ENV_KEYS`, because deriving it would make
    // `targets.ts` import `s3-storage.ts` at load time and that module must
    // import this one back. The cost of writing it out is that the two can
    // drift; this is what stops them. A seventh S3 variable added to one list
    // and not the other fails here rather than at somebody's upload.
    expect([...TARGET_REQUIRED_SUFFIXES].sort()).toEqual(
      S3_ENV_KEYS.map((key) => key.slice("S3_".length)).sort(),
    );
  });

  it("discovers a target from its BUCKET key alone", () => {
    const targets = readStorageTargets(complete("docs"));
    expect([...targets.keys()]).toEqual(["docs"]);
    expect(targets.get("docs")?.config.bucket).toBe("bucket-docs");
    expect(targets.get("docs")?.isPublicBucket).toBe(false);
  });

  it("finds several, and keeps each one's own configuration", () => {
    const targets = readStorageTargets({
      ...complete("docs"),
      ...complete("archive", {
        [`${TARGET_ENV_PREFIX}ARCHIVE_PUBLIC`]: "true",
      }),
    });
    expect([...targets.keys()].sort()).toEqual(["archive", "docs"]);
    expect(targets.get("archive")?.isPublicBucket).toBe(true);
    expect(targets.get("docs")?.isPublicBucket).toBe(false);
    // The buckets are what a driver would actually write to, and they differ.
    // A registry that read one block twice would pass every other assertion.
    expect(targets.get("archive")?.config.bucket).not.toBe(targets.get("docs")?.config.bucket);
  });

  it("🔴 refuses a target that declares no PUBLIC, naming the variable", () => {
    // AC 4 rests entirely on this value, and it is the one thing this process
    // cannot find out for itself. A default — either default — would be a guess
    // about somebody's bucket ACL, and the guess that matters is the one that
    // says a private policy may live there.
    const env = complete("docs");
    delete env[`${TARGET_ENV_PREFIX}DOCS_PUBLIC`];
    expect(() => readStorageTargets(env)).toThrow(/MEDIA_TARGET_DOCS_PUBLIC/);
  });

  it("refuses PUBLIC that is neither true nor false", () => {
    // "yes", "1" and "" are all somebody's idea of true, and a coercion that
    // accepted them would accept "no" as well.
    for (const value of ["yes", "1", "", "TRUE"]) {
      const env = complete("docs", { [`${TARGET_ENV_PREFIX}DOCS_PUBLIC`]: value });
      expect(() => readStorageTargets(env), `PUBLIC=${JSON.stringify(value)}`).toThrow(
        /MEDIA_TARGET_DOCS_PUBLIC/,
      );
    }
  });

  it("🔴 refuses a HALF-configured target rather than reporting it absent", () => {
    // The distinction the file comment turns on: "no such target" sends an
    // operator looking for a typo, and the truth is that their deployment is
    // half-written. The message names every missing key at once, so the second
    // attempt is not another single-variable round trip.
    const env = complete("docs");
    delete env[`${TARGET_ENV_PREFIX}DOCS_SECRET_ACCESS_KEY`];
    delete env[`${TARGET_ENV_PREFIX}DOCS_REGION`];
    expect(() => readStorageTargets(env)).toThrow(
      /MEDIA_TARGET_DOCS_REGION.*MEDIA_TARGET_DOCS_SECRET_ACCESS_KEY/s,
    );
  });

  it("refuses a name a policy column could not hold", () => {
    expect(() => readStorageTargets({ [`${TARGET_ENV_PREFIX}9LIVES_BUCKET`]: "b" })).toThrow(
      /does not name a usable storage target/,
    );
    expect(TARGET_NAME_PATTERN.test("docs")).toBe(true);
    expect(TARGET_NAME_PATTERN.test("9lives")).toBe(false);
    expect(TARGET_NAME_PATTERN.test("Docs")).toBe(false);
  });

  it("🔴 refuses a target named like a built-in location (#158)", () => {
    // `local` and `s3` are the names a ROW records for the disk and the
    // environment's bucket. A target of the same name would make one stored
    // name mean two places, and every row written under it ambiguous.
    for (const name of RESERVED_LOCATION_NAMES) {
      expect(() => readStorageTargets(complete(name))).toThrow(/reserved/);
    }
    expect([...RESERVED_LOCATION_NAMES].sort()).toEqual(["local", "s3"]);
  });

  it("an instance with no targets configured has none, and that is not an error", () => {
    // The overwhelmingly common shape, and the one AC 3 is about: nothing
    // configured, every policy on the default, nothing moves.
    expect(readStorageTargets({}).size).toBe(0);
    expect(findStorageTarget("docs", {})).toBeNull();
    // Not fooled by a variable that merely starts with the prefix.
    expect(readStorageTargets({ [`${TARGET_ENV_PREFIX}DOCS_REGION`]: "eu2" }).size).toBe(0);
  });
});
