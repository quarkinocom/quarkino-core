import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { getShippingProvider } from "../../services/shipping/carriers/registry.js";

/**
 * The carrier tracking-callback surface (M29 T29.23). It is DECLARED even though
 * no provider uses it yet: the seam includes the inbound side, so a real carrier
 * can push tracking updates without new routing.
 *
 * 🔒 AC8: the signature is verified BEFORE anything reads or writes an order —
 * the Stripe webhook's posture. A missing secret means the surface is not armed
 * (503); an unknown provider is a 404; a bad signature is a 401. Only a verified
 * payload would ever be dispatched, and today none is (202, no-op).
 */
export async function postCarrierWebhook(
  request: FastifyRequest<{ Params: { providerKey: string }; Headers: { "x-signature"?: string } }>,
  reply: FastifyReply,
) {
  const provider = getShippingProvider(request.params.providerKey);
  if (!provider) return reply.code(404).send({ error: "unknown_provider" });

  const secret = process.env.SHIPPING_WEBHOOK_SECRET;
  if (!secret) return reply.code(503).send({ error: "webhook_not_configured" });

  const raw = typeof request.body === "string" ? request.body : "";
  const provided = request.headers["x-signature"];
  if (!provided || !verifySignature(raw, provided, secret)) {
    return reply.code(401).send({ error: "invalid_signature" });
  }

  // Verified — but no provider consumes an inbound callback yet. Accept and do
  // nothing, so the seam is real without inventing an integration (DoD: no
  // provider implemented on purpose).
  return reply.code(202).send({ accepted: true });
}

/** Constant-time HMAC-SHA256 comparison over the raw body (hex signature). */
function verifySignature(raw: string, provided: string, secret: string): boolean {
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}
