import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptSecret, isSecretEnvelope } from "../../lib/crypto/secret-box.js";
import {
  generateWebhookSecret,
  newSecret,
  ROTATION_OVERLAP_MS,
  rotatedSecrets,
  signingSecrets,
  signWebhook,
  verifyWebhook,
  webhookBody,
  webhookHeaders,
} from "./signing.js";

/**
 * The Standard Webhooks reference vector: the JavaScript library's own sign
 * test (`libraries/javascript/src/webhook.test.ts` in
 * github.com/standard-webhooks/standard-webhooks). A receiver using any
 * library of the specification verifies what this signs.
 */
const VECTOR = {
  secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  timestamp: 1614265330,
  body: '{"test": 2432232314}',
  signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
};

describe("signing an outbound webhook (#1246 T2)", () => {
  it("signs the specification's reference vector exactly", () => {
    expect(signWebhook(VECTOR, [VECTOR.secret])).toBe(VECTOR.signature);
  });

  it("signs `<id>.<timestamp>.<body>` keyed by the secret's bytes, not its text", () => {
    const secret = generateWebhookSecret();
    const request = { id: "evt_1", timestamp: 1_700_000_000, body: '{"a":1}' };
    const bytes = Buffer.from(secret.slice("whsec_".length), "base64");
    const expected = createHmac("sha256", bytes)
      .update('evt_1.1700000000.{"a":1}')
      .digest("base64");
    expect(signWebhook(request, [secret])).toBe(`v1,${expected}`);
  });

  it("puts one signature per secret in the header, space-separated, the current one first", () => {
    const current = generateWebhookSecret();
    const previous = generateWebhookSecret();
    const header = signWebhook(VECTOR, [current, previous]);
    const parts = header.split(" ");
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(signWebhook(VECTOR, [current]));
    expect(parts[1]).toBe(signWebhook(VECTOR, [previous]));
  });

  it("refuses a secret without its prefix, and a request with no secret", () => {
    expect(() => signWebhook(VECTOR, ["MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"])).toThrow(/whsec_/);
    expect(() => signWebhook(VECTOR, [])).toThrow(/at least one secret/);
  });

  it("a secret is `whsec_` and 32 random bytes, and no two are alike", () => {
    const secret = generateWebhookSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(Buffer.from(secret.slice(6), "base64")).toHaveLength(32);
    expect(generateWebhookSecret()).not.toBe(secret);
  });

  it("the headers carry the id, the timestamp in seconds and the signature, and the body is the envelope", () => {
    const body = webhookBody({
      type: "commerce.order.placed",
      timestamp: "2026-10-14T10:00:00.000Z",
      data: { orderId: "o1", organizationId: "org_root" },
    });
    expect(JSON.parse(body)).toEqual({
      type: "commerce.order.placed",
      timestamp: "2026-10-14T10:00:00.000Z",
      data: { orderId: "o1", organizationId: "org_root" },
    });
    const headers = webhookHeaders({ id: "evt_1", timestamp: 1_700_000_000, body }, [
      VECTOR.secret,
    ]);
    expect(headers).toEqual({
      "content-type": "application/json",
      "webhook-id": "evt_1",
      "webhook-timestamp": "1700000000",
      "webhook-signature": signWebhook({ id: "evt_1", timestamp: 1_700_000_000, body }, [
        VECTOR.secret,
      ]),
    });
  });
});

describe("verifying, as a receiver does", () => {
  const headers = {
    id: VECTOR.id,
    timestamp: String(VECTOR.timestamp),
    signature: VECTOR.signature,
  };

  it("accepts the vector within five minutes of its timestamp, and not outside them", () => {
    expect(verifyWebhook(headers, VECTOR.body, [VECTOR.secret], VECTOR.timestamp + 300)).toBe(true);
    expect(verifyWebhook(headers, VECTOR.body, [VECTOR.secret], VECTOR.timestamp + 301)).toBe(
      false,
    );
    expect(verifyWebhook(headers, VECTOR.body, [VECTOR.secret], VECTOR.timestamp - 301)).toBe(
      false,
    );
  });

  it("refuses a changed body, id or timestamp, and another secret", () => {
    const now = VECTOR.timestamp;
    expect(verifyWebhook(headers, '{"test": 2432232315}', [VECTOR.secret], now)).toBe(false);
    expect(verifyWebhook({ ...headers, id: "msg_other" }, VECTOR.body, [VECTOR.secret], now)).toBe(
      false,
    );
    expect(
      verifyWebhook({ ...headers, timestamp: String(now + 1) }, VECTOR.body, [VECTOR.secret], now),
    ).toBe(false);
    expect(verifyWebhook(headers, VECTOR.body, [generateWebhookSecret()], now)).toBe(false);
  });

  it("accepts when any signature in the header verifies, and ignores a scheme that is not v1", () => {
    const now = VECTOR.timestamp;
    const other = signWebhook(VECTOR, [generateWebhookSecret()]);
    const both = { ...headers, signature: `${other} ${VECTOR.signature}` };
    expect(verifyWebhook(both, VECTOR.body, [VECTOR.secret], now)).toBe(true);
    const v0 = { ...headers, signature: VECTOR.signature.replace("v1,", "v0,") };
    expect(verifyWebhook(v0, VECTOR.body, [VECTOR.secret], now)).toBe(false);
  });
});

describe("the stored secret and its rotation (W8)", () => {
  it("a new secret is shown in the clear once and stored sealed", () => {
    const { plaintext, sealed } = newSecret();
    expect(plaintext.startsWith("whsec_")).toBe(true);
    expect(isSecretEnvelope(sealed)).toBe(true);
    expect(sealed).not.toContain(plaintext.slice(6));
    expect(decryptSecret(sealed)).toBe(plaintext);
  });

  it("a rotation signs with the new secret and the old one for 24 hours, then the new one alone", () => {
    const now = new Date("2026-10-14T10:00:00Z");
    const first = newSecret();
    const { plaintext, columns } = rotatedSecrets({ secret: first.sealed }, { now });
    expect(columns.previousSecret).toBe(first.sealed);
    expect(columns.previousSecretExpiresAt).toEqual(new Date(now.getTime() + ROTATION_OVERLAP_MS));
    expect(signingSecrets(columns, now)).toEqual([plaintext, first.plaintext]);
    const later = new Date(now.getTime() + ROTATION_OVERLAP_MS);
    expect(signingSecrets(columns, later)).toEqual([plaintext]);
  });

  it("a rotation that expires the old secret at once signs with the new one alone", () => {
    const first = newSecret();
    const { plaintext, columns } = rotatedSecrets({ secret: first.sealed }, { expireNow: true });
    expect(columns).toMatchObject({ previousSecret: null, previousSecretExpiresAt: null });
    expect(signingSecrets(columns)).toEqual([plaintext]);
  });
});
