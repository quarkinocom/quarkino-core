import { resolveSettingValue } from "../../settings/setting-resolution.js";
import { logger } from "../../../lib/logger.js";
import { maskVatId, validateVatIdFormat } from "./vat-id.js";
import { viesVatIdProvider } from "./vies.provider.js";
import type { VatIdRecord } from "./treatment.js";

/**
 * Confirming a VAT id against the registry (M29 T29.8).
 *
 * Two questions, deliberately separated: `vat-id.ts` answers "is this
 * well-formed?" offline, and a **provider** here answers "is it registered?"
 * remotely. This module is the seam between them, and it enforces the stance
 * that makes the whole thing safe:
 *
 *  - The provider is **optional**. With none configured — or with one that is
 *    down, slow or rate-limiting — a checkout still completes. The id is stored
 *    with `source: "format"` and `unverified: true`.
 *  - `unverified` never means valid. `decideTaxTreatment` refuses a reverse
 *    charge on anything that is not registry- or admin-confirmed, so a provider
 *    outage costs the buyer a correctly-charged VAT, never the seller a debt.
 *  - Confirmations are **cached** per id, because VIES is rate-limited and
 *    frequently unavailable; a cached negative is kept for a much shorter time
 *    than a cached positive, so a newly-issued id is not shut out for a day.
 */

export interface VatIdCheck {
  valid: boolean;
  /** The registered name, when the registry returns one. */
  name?: string | null;
  /** The registered address, when the registry returns one. */
  address?: string | null;
}

export interface VatIdProvider {
  /** Stable key, stored on the record as `validationSource`'s provenance. */
  key: string;
  /**
   * Confirm a normalized id. **Throw** when the registry could not answer —
   * returning `{ valid: false }` would mean "the registry says no", which is a
   * very different fact.
   */
  check(countryCode: string, number: string): Promise<VatIdCheck>;
}

/** The default: nothing is confirmed remotely, everything stays format-only. */
export const noopVatIdProvider: VatIdProvider = {
  key: "none",
  check: () => Promise.reject(new Error("no VAT id provider configured")),
};

/** The setting that names the registry an instance asks (F-209). */
export const VAT_ID_PROVIDER_KEY = "vat_id_provider";

/** Installed over the setting, by a test; null: the setting decides. */
let installed: VatIdProvider | null = null;

/** Install a provider over the instance's setting (a fake, in tests). */
export function setVatIdProvider(next: VatIdProvider): void {
  installed = next;
  cache.clear();
}

export function resetVatIdProvider(): void {
  installed = null;
  cache.clear();
}

/** The registry in force: the instance's setting, unless one was installed over it. */
export async function currentVatIdProvider(): Promise<VatIdProvider> {
  if (installed) return installed;
  return (await resolveSettingValue(VAT_ID_PROVIDER_KEY)) === "vies"
    ? viesVatIdProvider
    : noopVatIdProvider;
}

/** A positive is stable for a day; a negative for a few minutes (ids get issued). */
export const VAT_ID_POSITIVE_TTL_MS = 24 * 60 * 60 * 1000;
export const VAT_ID_NEGATIVE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry {
  check: VatIdCheck;
  expiresAt: number;
}

/**
 * In-process, deliberately: the cache exists to be polite to a rate-limited
 * registry, not to be a source of truth, and every entry is reproducible.
 */
const cache = new Map<string, CacheEntry>();

/** Drop the memoized confirmations (used by tests and by a provider swap). */
export function clearVatIdCache(): void {
  cache.clear();
}

export interface ValidateVatIdOptions {
  /** Injected clock — a cached entry's expiry is compared against this. */
  at?: Date;
  /** Skip the cache for this call (an admin pressing "re-check"). */
  force?: boolean;
}

/**
 * Format-check an id and, when a provider is installed, confirm it remotely.
 * Never throws for a remote failure: the failure becomes `unverified: true`.
 */
export async function validateVatId(
  raw: string | null | undefined,
  options: ValidateVatIdOptions = {},
): Promise<
  VatIdRecord & { checksumVerified: boolean; formatReason?: string; name?: string | null }
> {
  const at = options.at ?? new Date();
  const format = validateVatIdFormat(raw);

  if (!format.valid) {
    return {
      vatId: format.normalized,
      countryCode: format.countryCode,
      valid: false,
      source: "format",
      validatedAt: at,
      unverified: false, // we DID answer: the id is malformed
      checksumVerified: false,
      ...(format.reason ? { formatReason: format.reason } : {}),
    };
  }

  const base = {
    vatId: format.normalized,
    countryCode: format.countryCode,
    checksumVerified: format.checksumVerified,
  };

  const provider = await currentVatIdProvider();
  if (provider === noopVatIdProvider) {
    return { ...base, valid: true, source: "format" as const, validatedAt: at, unverified: true };
  }

  const cached = options.force ? undefined : read(format.normalized, at);
  if (cached) {
    return {
      ...base,
      valid: cached.valid,
      source: "vies",
      validatedAt: at,
      unverified: false,
      name: cached.name ?? null,
    };
  }

  try {
    const number = format.normalized.slice(2);
    const check = await provider.check(format.countryCode ?? "", number);
    write(format.normalized, check, at);
    return {
      ...base,
      valid: check.valid,
      source: "vies",
      validatedAt: at,
      unverified: false,
      name: check.name ?? null,
    };
  } catch (error) {
    // The registry could not answer. Recorded as unverified — never as valid,
    // and never as invalid either, since we learned nothing about the id.
    logger.warn(
      { provider: provider.key, vatId: maskVatId(format.normalized), err: error },
      "VAT id registry unavailable; recording the id as unverified",
    );
    return { ...base, valid: true, source: "format" as const, validatedAt: at, unverified: true };
  }
}

function read(vatId: string, at: Date): VatIdCheck | undefined {
  const entry = cache.get(vatId);
  if (!entry) return undefined;
  if (entry.expiresAt <= at.getTime()) {
    cache.delete(vatId);
    return undefined;
  }
  return entry.check;
}

function write(vatId: string, check: VatIdCheck, at: Date): void {
  const ttl = check.valid ? VAT_ID_POSITIVE_TTL_MS : VAT_ID_NEGATIVE_TTL_MS;
  cache.set(vatId, { check, expiresAt: at.getTime() + ttl });
}
