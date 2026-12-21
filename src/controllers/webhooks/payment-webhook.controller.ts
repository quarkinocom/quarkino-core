import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { getPaymentProvider } from "../../services/payments/providers/registry.js";
import { settlePaymentByProviderRef } from "../../services/payments/payment-settlement.service.js";
import { logger } from "../../lib/logger.js";

/**
 * The generic payment callback surface (M29 T29.25c) — the inbound half of the
 * provider seam, the Stripe webhook's gateway-agnostic twin. A redirect/async
 * gateway (PayPal, a domestic bank) posts here to confirm or fail a payment it
 * already knows by our `providerRef`.
 *
 * 🔒 The signature is verified BEFORE anything reads or writes a payment or an
 * order — the Stripe webhook's posture. An unknown/unregistered provider is a
 * 404; a missing `PAYMENT_WEBHOOK_SECRET` means the surface is not armed (503);
 * a bad signature is a 401. Only a verified payload settles anything, and it does
 * so idempotently by `providerRef`, so a redelivery never double-settles. A
 * confirmation carries `amountMinor` and `currencyCode`, and settles only where
 * they are the attempt's (M81 T81.8).
 *
 * 🔒 The attempt it names must be the URL's provider's (review P5). One secret
 * arms this surface for every provider, so the provider in the URL is the
 * only thing that says whose word a payload is; an attempt started through
 * another provider is not settled by it, in either direction, and the answer
 * is the 202 an unknown reference gets.
 */
export async function postPaymentWebhook(
  request: FastifyRequest<{ Params: { providerKey: string }; Headers: { "x-signature"?: string } }>,
  reply: FastifyReply,
) {
  const provider = getPaymentProvider(request.params.providerKey);
  if (!provider) return reply.code(404).send({ error: "unknown_provider" });

  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (!secret) return reply.code(503).send({ error: "webhook_not_configured" });

  const raw = typeof request.body === "string" ? request.body : "";
  const provided = request.headers["x-signature"];
  if (!provided || !verifySignature(raw, provided, secret)) {
    return reply.code(401).send({ error: "invalid_signature" });
  }

  // Verified. Parse the payload and settle the attempt it names, if any. An
  // unknown ref or an unmapped status is accepted and ignored — a gateway's
  // retry must never see an error for something already handled or irrelevant.
  const payload = parsePayload(raw);
  const status = mapStatus(payload?.status);
  // A reference or a reference number that is not text is no reference (F-164):
  // the delivery is still accepted, so a sender that cannot be understood does
  // not repeat itself.
  const providerRef =
    typeof payload?.providerRef === "string" && payload.providerRef ? payload.providerRef : null;
  // Absent is not null (F-165): a notice that names no reference number leaves
  // what the payer gave where it was.
  const bankRef =
    typeof payload?.bankRef === "string" && payload.bankRef.trim() ? payload.bankRef : undefined;
  if (providerRef && status) {
    const source = `payment-webhook:${provider.key}`;
    if (status === "CONFIRMED") {
      // 🔒 The amount the gateway says it took travels with its confirmation
      // and is compared with the attempt (M81 T81.8, D81.6). A confirmation
      // that names none is not believed: the attempt stays open and an
      // operator is told. Still a 202, because the delivery was received.
      await settlePaymentByProviderRef(
        providerRef,
        status,
        {
          by: { kind: "gateway" },
          amountMinor: wholeNumber(payload?.amountMinor),
          currencyCode: typeof payload?.currencyCode === "string" ? payload.currencyCode : null,
          bankRef,
          source,
        },
        provider.key,
      );
    } else {
      await settlePaymentByProviderRef(providerRef, status, { bankRef, source }, provider.key);
    }
  }
  return reply.code(202).send({ accepted: true });
}

interface WebhookPayload {
  providerRef?: unknown;
  status?: unknown;
  bankRef?: unknown;
  /** What was paid, in the currency's minor units: required of a confirmation. */
  amountMinor?: unknown;
  currencyCode?: unknown;
}

const wholeNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : null;

function parsePayload(raw: string): WebhookPayload | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch (error) {
    logger.warn({ err: error }, "payment webhook: unparseable body");
    return null;
  }
}

/** Map a gateway's status word onto our terminal state; unknown ⇒ null (ignore). */
function mapStatus(status: unknown): "CONFIRMED" | "FAILED" | "CANCELLED" | null {
  if (typeof status !== "string") return null;
  switch (status.toLowerCase()) {
    case "confirmed":
    case "succeeded":
    case "paid":
      return "CONFIRMED";
    case "failed":
    case "declined":
      return "FAILED";
    case "cancelled":
    case "canceled":
      return "CANCELLED";
    default:
      return null;
  }
}

/** Constant-time HMAC-SHA256 comparison over the raw body (hex signature). */
function verifySignature(raw: string, provided: string, secret: string): boolean {
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}
