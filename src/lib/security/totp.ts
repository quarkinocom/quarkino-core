import * as OTPAuth from "otpauth";

/**
 * Time-based one-time passwords (TOTP, RFC 6238) — the authenticator-app second
 * factor. This is a thin wrapper over `otpauth`, which we lean on deliberately:
 * verifying a code is an account-gating primitive where a hand-rolled HMAC-SHA1
 * loop (constant-time compare, base32, drift window) is easy to get subtly wrong.
 * The library handles the crypto; this module fixes the parameters, adds the
 * replay guard, and keeps the surface small and typed.
 *
 * Fixed parameters (the interoperable default every authenticator app assumes):
 * HMAC-SHA1, 6 digits, a 30-second period, and a 160-bit secret (RFC 4226/6238
 * recommend a key at least as long as the HMAC output). The secret is stored
 * encrypted at rest via the M10 secret-box; only the base32 form is handled here.
 */

const ALGORITHM = "SHA1";
const DIGITS = 6;
const PERIOD_SECONDS = 30;
const SECRET_BYTES = 20; // 160-bit — RFC-recommended for HMAC-SHA1

export interface TotpVerifyOptions {
  /** Time-steps of clock skew tolerated on each side (default 1 = ±30s). */
  window?: number;
  /**
   * The highest time-step already consumed for this secret. Any code whose step
   * is `<= lastStep` is rejected — so a code (or an earlier one) can't be
   * replayed within its validity window. Omit to skip the replay check.
   */
  lastStep?: number;
  /** Override the clock (ms since epoch); lets tests drive a fixed time. */
  timestamp?: number;
}

export type TotpVerifyResult =
  | {
      ok: true;
      /** The absolute time-step matched — persist as the new `lastStep`. */ step: number;
    }
  | { ok: false };

function totpFor(secret: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    algorithm: ALGORITHM,
    digits: DIGITS,
    period: PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
}

/** A fresh, random base32 TOTP secret (160-bit, from the platform CSPRNG). */
export function generateTotpSecret(): string {
  return new OTPAuth.Secret({ size: SECRET_BYTES }).base32;
}

/**
 * The `otpauth://totp/...` provisioning URI. The frontend renders it as a QR
 * code (we intentionally take no `qrcode` dependency); the `issuer` names the
 * white-label instance and `accountName` labels the entry in the user's app.
 */
export function otpauthUri(params: {
  secret: string;
  accountName: string;
  issuer: string;
}): string {
  return new OTPAuth.TOTP({
    issuer: params.issuer,
    label: params.accountName,
    algorithm: ALGORITHM,
    digits: DIGITS,
    period: PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(params.secret),
  }).toString();
}

/**
 * The current code for a secret. Exposed mainly so tests (and later tasks) can
 * drive a deterministic clock; the login flow only ever *verifies* codes.
 */
export function generateTotp(secret: string, timestamp?: number): string {
  return totpFor(secret).generate(timestamp === undefined ? undefined : { timestamp });
}

/**
 * Verifies `code` against `secret`, tolerating a small clock skew and — when
 * `lastStep` is supplied — rejecting any already-used step so a code can't be
 * replayed. On success returns the matched absolute step for the caller to
 * persist as the next `lastStep`.
 */
export function verifyTotp(
  secret: string,
  code: string,
  options: TotpVerifyOptions = {},
): TotpVerifyResult {
  const window = options.window ?? 1;
  const timestamp = options.timestamp ?? Date.now();

  const delta = totpFor(secret).validate({ token: code, timestamp, window });
  if (delta === null) {
    return { ok: false };
  }

  // `validate` returns the step offset relative to now; the absolute step is
  // therefore currentStep + delta.
  const currentStep = Math.floor(timestamp / 1000 / PERIOD_SECONDS);
  const step = currentStep + delta;

  if (options.lastStep !== undefined && step <= options.lastStep) {
    return { ok: false };
  }
  return { ok: true, step };
}
