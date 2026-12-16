import type { VatIdCheck, VatIdProvider } from "./vat-id-validator.js";

/**
 * VIES — the European Commission's VAT Information Exchange System (M29 T29.8).
 *
 * Opt-in: an instance uses it only by setting `vat_id_provider` to `vies`. It is
 * a free public service with no key, and it is also **frequently unavailable** —
 * individual member states take their registries offline, and the whole service
 * rate-limits. That is designed for here rather than around: an unreachable
 * registry throws, the validator records `unverified`, and the sale proceeds
 * taxed (never reverse-charged).
 *
 * The REST endpoint is used in preference to the legacy SOAP one: same data,
 * no XML dependency.
 */

const BASE_URL = "https://ec.europa.eu/taxation_customs/vies/rest-api/ms";
const TIMEOUT_MS = 8000;

/** Parse the REST payload. Anything unexpected is an error, never a "false". */
export function parseViesResponse(payload: unknown): VatIdCheck {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("VIES returned an unexpected payload");
  }
  const body = payload as Record<string, unknown>;
  if (typeof body.userError === "string" && body.userError !== "VALID") {
    // INVALID_INPUT, SERVICE_UNAVAILABLE, MS_UNAVAILABLE, TIMEOUT, …
    if (body.userError === "INVALID") return { valid: false };
    throw new Error(`VIES: ${body.userError}`);
  }
  if (typeof body.isValid !== "boolean") throw new Error("VIES omitted isValid");
  return {
    valid: body.isValid,
    name: typeof body.name === "string" && body.name !== "---" ? body.name : null,
    address: typeof body.address === "string" && body.address !== "---" ? body.address : null,
  };
}

export const viesVatIdProvider: VatIdProvider = {
  key: "vies",
  async check(countryCode: string, number: string): Promise<VatIdCheck> {
    const response = await fetch(`${BASE_URL}/${countryCode}/vat/${number}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`VIES responded ${response.status}`);
    return parseViesResponse(await response.json());
  },
};
