import { afterEach, describe, expect, it, vi } from "vitest";
import {
  columnLookup,
  openColumn,
  sealColumn,
  sealWithLookup,
} from "../../src/modules/kernel/public/sensitive-columns.js";

/**
 * A module's sensitive column (M80, #1374): sealed at rest, found by a keyed
 * hash. What is held: the round trip, that a sealed value is never comparable,
 * and that a lookup hash is comparable exactly where it should be and nowhere
 * else.
 */

const NATIONAL_ID = "0499370899";

afterEach(() => vi.unstubAllEnvs());

describe("a sealed column", () => {
  it("opens to what was sealed, and never stores it readable", () => {
    const sealed = sealColumn(NATIONAL_ID);
    expect(sealed).not.toContain(NATIONAL_ID);
    expect(openColumn(sealed)).toBe(NATIONAL_ID);
    expect(openColumn(sealColumn("نام خانوادگی"))).toBe("نام خانوادگی");
  });

  it("seals one value to a different string every time, so it cannot be searched", () => {
    expect(sealColumn(NATIONAL_ID)).not.toBe(sealColumn(NATIONAL_ID));
  });

  it("reads no value as null", () => {
    expect([null, undefined, ""].map(openColumn)).toEqual([null, null, null]);
  });

  it("🔒 refuses a value that was never sealed, and one that was tampered with", () => {
    expect(() => openColumn(NATIONAL_ID)).toThrow(/never sealed/);
    const sealed = sealColumn(NATIONAL_ID);
    const parts = sealed.split(":");
    const tampered = [...parts.slice(0, 3), sealColumn("another").split(":")[3]].join(":");
    expect(() => openColumn(tampered)).toThrow();
  });

  it("🔒 does not open under another instance's key", () => {
    const sealed = sealColumn(NATIONAL_ID);
    vi.stubEnv("ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    expect(() => openColumn(sealed)).toThrow();
  });
});

describe("a lookup hash", () => {
  const COLUMN = "members.national_id";

  it("is the same for the same value, so a WHERE and a unique index work", () => {
    expect(columnLookup(COLUMN, NATIONAL_ID)).toBe(columnLookup(COLUMN, NATIONAL_ID));
    expect(columnLookup(COLUMN, NATIONAL_ID)).toMatch(/^[0-9a-f]{64}$/);
    expect(columnLookup(COLUMN, NATIONAL_ID)).not.toBe(columnLookup(COLUMN, "0499370898"));
  });

  it("holds nothing of the value", () => {
    expect(columnLookup(COLUMN, NATIONAL_ID)).not.toContain(NATIONAL_ID);
  });

  it("🔒 is keyed to its column: one value in two columns has two unrelated hashes", () => {
    const here = columnLookup(COLUMN, NATIONAL_ID);
    expect(columnLookup("members.passport_no", NATIONAL_ID)).not.toBe(here);
    expect(columnLookup("guests.national_id", NATIONAL_ID)).not.toBe(here);
  });

  it("🔒 is keyed to the instance: another key gives another hash", () => {
    const here = columnLookup(COLUMN, NATIONAL_ID);
    vi.stubEnv("ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    expect(columnLookup(COLUMN, NATIONAL_ID)).not.toBe(here);
  });

  it("folds Unicode forms and outer spaces by default, and nothing else", () => {
    const plain = columnLookup(COLUMN, "abc123");
    expect(columnLookup(COLUMN, "  abc123 ")).toBe(plain);
    // Full-width forms are the same characters to a person typing them.
    expect(columnLookup(COLUMN, "ａｂｃ１２３")).toBe(plain);
    expect(columnLookup(COLUMN, "ABC123")).not.toBe(plain);
  });

  it("takes the caller's rule for which spellings are one value", () => {
    const iban = (value: string) => value.replace(/\s+/g, "").toUpperCase();
    expect(columnLookup("accounts.iban", "ir06 0120 0000", iban)).toBe(
      columnLookup("accounts.iban", "IR0601200000", iban),
    );
  });

  it("refuses a column that is not named as table.column", () => {
    for (const bad of ["national_id", "Members.nationalId", "a.b.c", "", "members."]) {
      expect(() => columnLookup(bad, NATIONAL_ID), bad).toThrow(/table\.column/);
    }
  });
});

describe("a write of both", () => {
  it("answers the sealed value and its lookup hash together", () => {
    const { sealed, lookup } = sealWithLookup("members.national_id", NATIONAL_ID);
    expect(openColumn(sealed)).toBe(NATIONAL_ID);
    expect(lookup).toBe(columnLookup("members.national_id", NATIONAL_ID));
  });
});
