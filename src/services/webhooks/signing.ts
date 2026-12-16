import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";

/**
 * How an outbound webhook is signed (#1246 T2; W1, W2, W8 of
 * `docs/milestones/1246-outbound-webhooks.md`).
 *
 * The Standard Webhooks specification, version `v1`
 * (github.com/standard-webhooks/standard-webhooks, `spec/standard-webhooks.md`):
 *
 * - three headers: `webhook-id` (the event, the same on every retry and
 *   re-send), `webhook-timestamp` (whole seconds, new on every attempt) and
 *   `webhook-signature`;
 * - the signature is `v1,` and the base64 of an HMAC-SHA256, keyed by the
 *   secret's bytes, over `<id>.<timestamp>.<body>`, the body exactly as sent;
 * - several signatures, space-separated, while a rotation's overlap lasts: the
 *   receiver accepts the request when any one of them verifies.
 *
 * A secret is `whsec_` and the base64 of 32 random bytes (the specification
 * asks for 24 to 64). It is sealed by the secret box where it is stored and
 * shown once, in the answer that made it.
 *
 * A receiver verifies with any Standard Webhooks library; `verifyWebhook` is
 * the same check, for this repository's tests and as the reference in
 * `docs/webhooks.md`.
 */

export const WEBHOOK_SECRET_PREFIX = "whsec_";

/** Random bytes in a secret. */
export const WEBHOOK_SECRET_BYTES = 32;

/** How long the secret before a rotation keeps signing beside the new one, as Stripe allows. */
export const ROTATION_OVERLAP_MS = 24 * 60 * 60 * 1000;

/** How far a timestamp may be from the receiver's clock, as the reference libraries default. */
export const VERIFY_TOLERANCE_SECONDS = 5 * 60;

/** A new secret, in the clear: shown once, then sealed. */
export function generateWebhookSecret(): string {
  return WEBHOOK_SECRET_PREFIX + randomBytes(WEBHOOK_SECRET_BYTES).toString("base64");
}

/** The bytes a secret keys the HMAC with. */
function keyOf(secret: string): Buffer {
  if (!secret.startsWith(WEBHOOK_SECRET_PREFIX)) {
    throw new Error("A webhook secret begins with whsec_.");
  }
  return Buffer.from(secret.slice(WEBHOOK_SECRET_PREFIX.length), "base64");
}

/** The `v1` signature of one secret over one message. */
function signatureOf(secret: string, id: string, timestamp: number, body: string): string {
  const digest = createHmac("sha256", keyOf(secret))
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return `v1,${digest}`;
}

export interface SignedRequest {
  /** The event's id: the outbox row, or a test event's own. */
  readonly id: string;
  /** Whole seconds since the epoch. */
  readonly timestamp: number;
  /** The body exactly as it is sent. */
  readonly body: string;
}

/** The `webhook-signature` header: one signature per secret, in the order given. */
export function signWebhook(request: SignedRequest, secrets: readonly string[]): string {
  if (secrets.length === 0) throw new Error("A webhook is signed by at least one secret.");
  return secrets
    .map((secret) => signatureOf(secret, request.id, request.timestamp, request.body))
    .join(" ");
}

/** The three headers of a request, and its content type. */
export function webhookHeaders(
  request: SignedRequest,
  secrets: readonly string[],
): Record<string, string> {
  return {
    "content-type": "application/json",
    "webhook-id": request.id,
    "webhook-timestamp": String(request.timestamp),
    "webhook-signature": signWebhook(request, secrets),
  };
}

/** What a webhook says: the event's key, when it happened, and its payload (W1, W3). */
export interface WebhookEnvelope {
  readonly type: string;
  /** ISO 8601: when the event happened, which is not when it is sent. */
  readonly timestamp: string;
  readonly data: unknown;
}

/** The body of a request. Serialised once, and signed and sent as this string. */
export function webhookBody(envelope: WebhookEnvelope): string {
  return JSON.stringify({
    type: envelope.type,
    timestamp: envelope.timestamp,
    data: envelope.data,
  });
}

/**
 * Whether a request verifies: a `v1` signature in the header that one of the
 * secrets made over this id, timestamp and body, and a timestamp within the
 * tolerance of `nowSeconds`. Compared in constant time.
 */
export function verifyWebhook(
  headers: { id: string; timestamp: string; signature: string },
  body: string,
  secrets: readonly string[],
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  const timestamp = Number(headers.timestamp);
  if (!/^\d+$/.test(headers.timestamp) || !Number.isSafeInteger(timestamp)) return false;
  if (Math.abs(nowSeconds - timestamp) > VERIFY_TOLERANCE_SECONDS) return false;
  const presented = headers.signature
    .split(" ")
    .filter((part) => part.startsWith("v1,"))
    .map((part) => Buffer.from(part));
  return secrets.some((secret) => {
    const expected = Buffer.from(signatureOf(secret, headers.id, timestamp, body));
    return presented.some(
      (candidate) => candidate.length === expected.length && timingSafeEqual(candidate, expected),
    );
  });
}

// --- the stored secrets ---------------------------------------------------------

/** The secret columns of a subscription, as stored. */
export interface StoredSecrets {
  readonly secret: string;
  readonly previousSecret: string | null;
  readonly previousSecretExpiresAt: Date | null;
}

/** A new subscription's secret: in the clear, to show once, and sealed, to store. */
export function newSecret(): { plaintext: string; sealed: string } {
  const plaintext = generateWebhookSecret();
  return { plaintext, sealed: encryptSecret(plaintext) };
}

/**
 * The secrets a request is signed with at `now`: the current one, and the one
 * before a rotation while its overlap lasts.
 */
export function signingSecrets(stored: StoredSecrets, now: Date = new Date()): string[] {
  const secrets = [decryptSecret(stored.secret)];
  if (
    stored.previousSecret &&
    stored.previousSecretExpiresAt &&
    stored.previousSecretExpiresAt.getTime() > now.getTime()
  ) {
    secrets.push(decryptSecret(stored.previousSecret));
  }
  return secrets;
}

/**
 * A rotation: a new secret, and the current one kept signing for
 * {@link ROTATION_OVERLAP_MS}. `expireNow` drops the current one at once, for
 * a secret that leaked. A previous secret still in its overlap is replaced:
 * two secrets sign at most.
 */
export function rotatedSecrets(
  stored: Pick<StoredSecrets, "secret">,
  options: { now?: Date; expireNow?: boolean } = {},
): {
  plaintext: string;
  columns: { secret: string; previousSecret: string | null; previousSecretExpiresAt: Date | null };
} {
  const now = options.now ?? new Date();
  const { plaintext, sealed } = newSecret();
  return {
    plaintext,
    columns: options.expireNow
      ? { secret: sealed, previousSecret: null, previousSecretExpiresAt: null }
      : {
          secret: sealed,
          previousSecret: stored.secret,
          previousSecretExpiresAt: new Date(now.getTime() + ROTATION_OVERLAP_MS),
        },
  };
}
