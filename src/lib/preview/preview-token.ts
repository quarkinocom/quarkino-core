import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed, expiring preview tokens (M16, revocable in M46 T46.3c). A token binds
 * an entry id + slug + a preview generation + an expiry, HMAC-signed with the
 * content preview secret (from Settings). Pure — the secret is injected — so
 * it's unit-testable and free of I/O. Constant-time signature comparison; an
 * expired or tampered token verifies to `null`.
 *
 * Every claim is inside the signed body, which is what makes the entry binding
 * and the generation both unforgeable: changing either breaks the signature, so
 * a token cannot be edited to reach another entry or to undo a revocation.
 */

export interface PreviewClaims {
  entryId: string;
  slug: string;
  exp: number; // epoch ms
  /**
   * The entry's preview generation at mint time (M46 T46.3c).
   *
   * Compared against the row on every read, so bumping the entry's version
   * invalidates every outstanding link for it. Tokens minted before this
   * existed carry no `v` and read as generation 0, which is what every existing
   * row defaults to — so a deploy revokes nothing.
   */
  version: number;
}

interface StoredPayload {
  e: string;
  s: string;
  exp: number;
  v?: number;
}

export function signPreviewToken(
  claims: { entryId: string; slug: string; ttlMs: number; version?: number },
  secret: string,
): string {
  const payload: StoredPayload = {
    e: claims.entryId,
    s: claims.slug,
    exp: Date.now() + claims.ttlMs,
    v: claims.version ?? 0,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyPreviewToken(
  token: string,
  secret: string,
  now = Date.now(),
): PreviewClaims | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);

  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let payload: StoredPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as StoredPayload;
  } catch {
    return null;
  }
  if (
    typeof payload.e !== "string" ||
    typeof payload.s !== "string" ||
    typeof payload.exp !== "number"
  ) {
    return null;
  }
  if (payload.exp <= now) return null;
  // `v` is inside the SIGNED body, so a holder cannot lower their own
  // generation to walk past a revocation — altering it breaks the signature.
  return {
    entryId: payload.e,
    slug: payload.s,
    exp: payload.exp,
    version: typeof payload.v === "number" ? payload.v : 0,
  };
}
