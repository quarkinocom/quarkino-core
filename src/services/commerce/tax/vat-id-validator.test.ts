import { afterEach, describe, expect, it, vi } from "vitest";
// Which registry an instance asks is a setting; here none is chosen.
vi.mock("../../settings/setting-resolution.js", () => ({
  resolveSettingValue: vi.fn().mockResolvedValue(undefined),
}));

import {
  clearVatIdCache,
  resetVatIdProvider,
  setVatIdProvider,
  validateVatId,
  VAT_ID_NEGATIVE_TTL_MS,
  VAT_ID_POSITIVE_TTL_MS,
  type VatIdProvider,
} from "./vat-id-validator.js";
import { parseViesResponse } from "./vies.provider.js";
import { isConfirmedVatId } from "./treatment.js";

/**
 * The registry seam (M29 T29.8 AC4, AC11). No network: the provider is a fake,
 * and the VIES parser is exercised on payloads rather than on a live call.
 */

const AT = new Date("2026-06-01T00:00:00.000Z");
const VALID_ID = "DE136695976";

afterEach(() => {
  resetVatIdProvider();
  clearVatIdCache();
});

function fakeProvider(impl: VatIdProvider["check"]): { calls: number; provider: VatIdProvider } {
  const state = { calls: 0, provider: {} as VatIdProvider };
  state.provider = {
    key: "fake",
    check: (country, number) => {
      state.calls += 1;
      return impl(country, number);
    },
  };
  setVatIdProvider(state.provider);
  return state;
}

describe("validateVatId — without a provider", () => {
  it("format-checks and records the id as unverified", async () => {
    const record = await validateVatId(VALID_ID, { at: AT });
    expect(record).toMatchObject({
      vatId: VALID_ID,
      countryCode: "DE",
      valid: true,
      source: "format",
      unverified: true,
      checksumVerified: true,
    });
    // AC11: unverified must never be enough to grant a reverse charge.
    expect(isConfirmedVatId(record)).toBe(false);
  });

  it("rejects a malformed id outright, and that answer is not 'unverified'", async () => {
    const record = await validateVatId("DE12", { at: AT });
    expect(record).toMatchObject({ valid: false, unverified: false, formatReason: "bad_format" });
  });

  it("normalizes punctuation before anything else", async () => {
    const record = await validateVatId(" de 136-695.976 ", { at: AT });
    expect(record.vatId).toBe(VALID_ID);
  });
});

describe("validateVatId — with a provider", () => {
  it("confirms a registered id and keeps the registered name", async () => {
    fakeProvider(() => Promise.resolve({ valid: true, name: "Acme GmbH" }));
    const record = await validateVatId(VALID_ID, { at: AT });
    expect(record).toMatchObject({ valid: true, source: "vies", unverified: false });
    expect(record.name).toBe("Acme GmbH");
    expect(isConfirmedVatId(record)).toBe(true);
  });

  it("passes the country and the national number separately", async () => {
    const seen: string[] = [];
    fakeProvider((country, number) => {
      seen.push(country, number);
      return Promise.resolve({ valid: true });
    });
    await validateVatId(VALID_ID, { at: AT });
    expect(seen).toEqual(["DE", "136695976"]);
  });

  it("records a registry rejection as invalid, not as unverified", async () => {
    fakeProvider(() => Promise.resolve({ valid: false }));
    const record = await validateVatId(VALID_ID, { at: AT });
    expect(record).toMatchObject({ valid: false, source: "vies", unverified: false });
  });

  it("never calls the registry for an id that fails the offline check", async () => {
    const state = fakeProvider(() => Promise.resolve({ valid: true }));
    await validateVatId("DE12", { at: AT });
    expect(state.calls).toBe(0);
  });

  it("falls back to unverified — not to invalid — when the registry is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fakeProvider(() => Promise.reject(new Error("MS_UNAVAILABLE")));
    const record = await validateVatId(VALID_ID, { at: AT });
    expect(record).toMatchObject({ valid: true, source: "format", unverified: true });
    expect(isConfirmedVatId(record)).toBe(false);
  });
});

describe("validateVatId — caching", () => {
  it("asks the registry once for repeated checks of the same id", async () => {
    const state = fakeProvider(() => Promise.resolve({ valid: true, name: "Acme GmbH" }));
    await validateVatId(VALID_ID, { at: AT });
    const second = await validateVatId(VALID_ID, { at: new Date(AT.getTime() + 60_000) });
    expect(state.calls).toBe(1);
    expect(second).toMatchObject({ valid: true, source: "vies", unverified: false });
    expect(second.name).toBe("Acme GmbH");
  });

  it("re-asks once a positive has aged out", async () => {
    const state = fakeProvider(() => Promise.resolve({ valid: true }));
    await validateVatId(VALID_ID, { at: AT });
    await validateVatId(VALID_ID, { at: new Date(AT.getTime() + VAT_ID_POSITIVE_TTL_MS + 1) });
    expect(state.calls).toBe(2);
  });

  it("holds a negative for far less time than a positive", async () => {
    const state = fakeProvider(() => Promise.resolve({ valid: false }));
    await validateVatId(VALID_ID, { at: AT });
    await validateVatId(VALID_ID, { at: new Date(AT.getTime() + VAT_ID_NEGATIVE_TTL_MS + 1) });
    expect(state.calls).toBe(2);
    expect(VAT_ID_NEGATIVE_TTL_MS).toBeLessThan(VAT_ID_POSITIVE_TTL_MS);
  });

  it("re-checks on demand, bypassing a cached answer", async () => {
    const state = fakeProvider(() => Promise.resolve({ valid: true }));
    await validateVatId(VALID_ID, { at: AT });
    await validateVatId(VALID_ID, { at: AT, force: true });
    expect(state.calls).toBe(2);
  });

  it("drops everything cached when the provider is swapped", async () => {
    const first = fakeProvider(() => Promise.resolve({ valid: true }));
    await validateVatId(VALID_ID, { at: AT });
    const second = fakeProvider(() => Promise.resolve({ valid: false }));
    const record = await validateVatId(VALID_ID, { at: AT });
    expect(first.calls).toBe(1);
    expect(second.calls).toBe(1);
    expect(record.valid).toBe(false);
  });
});

describe("VIES payload parsing", () => {
  it("reads a valid answer with its name and address", () => {
    expect(parseViesResponse({ isValid: true, name: "Acme GmbH", address: "Berlin" })).toEqual({
      valid: true,
      name: "Acme GmbH",
      address: "Berlin",
    });
  });

  it("treats the service's placeholder dashes as no answer", () => {
    expect(parseViesResponse({ isValid: true, name: "---", address: "---" })).toEqual({
      valid: true,
      name: null,
      address: null,
    });
  });

  it("reads a negative answer", () => {
    expect(parseViesResponse({ isValid: false }).valid).toBe(false);
  });

  it("throws — rather than answering 'invalid' — when a member state is down", () => {
    expect(() => parseViesResponse({ userError: "MS_UNAVAILABLE" })).toThrow(/MS_UNAVAILABLE/);
    expect(() => parseViesResponse({ userError: "SERVICE_UNAVAILABLE" })).toThrow();
    expect(() => parseViesResponse({})).toThrow(/isValid/);
    expect(() => parseViesResponse(null)).toThrow();
  });

  it("reads an explicit INVALID user error as a negative answer", () => {
    expect(parseViesResponse({ userError: "INVALID" }).valid).toBe(false);
  });
});
