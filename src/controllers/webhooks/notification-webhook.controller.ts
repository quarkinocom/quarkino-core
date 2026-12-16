import type { FastifyReply, FastifyRequest } from "fastify";
import { logger } from "../../lib/logger.js";
import { listActiveChannelsOfTypes } from "../../repositories/notifications/notification.repository.js";
import {
  providerAcceptsReceipts,
  readReceipt,
  recordReceipt,
  verifiedChannelFor,
} from "../../services/notifications/receipts.service.js";

/**
 * A provider's delivery callback (M51 T51.4b, #342).
 *
 * The order of the four checks is the security property, not a style:
 *
 *  1. **Unknown provider → 404**, before any secret is read.
 *  2. **No channel of that type carries a webhook secret → 503.** The surface
 *     exists and is not armed, which is a different fact from a bad signature
 *     and the operator needs to be able to tell them apart.
 *  3. **Signature over the RAW body → 401.** Verified BEFORE the payload is
 *     parsed: a parser is code, and running it on an unauthenticated body is
 *     the surface. This is why the route keeps the raw string.
 *  4. Only then is anything read.
 *
 * 🔒 And past step 3 the answer never varies. A known attempt, an unknown
 * attempt, a duplicate and a payload this provider cannot read all produce the
 * same `202 {"accepted":true}` — byte for byte. Anything else makes a signed
 * endpoint a way to ask whether we sent a particular message, which is the
 * oracle #342 AC3 forbids. Asserted by comparing two responses in
 * `test/integration/notification-receipt-webhook.test.ts`, because a security
 * property stated in a comment has no checker.
 */
export async function postNotificationWebhook(
  request: FastifyRequest<{
    Params: { providerKey: string };
    Headers: { "x-signature"?: string };
  }>,
  reply: FastifyReply,
) {
  const { providerKey } = request.params;
  if (!providerAcceptsReceipts(providerKey)) {
    return reply.code(404).send({ error: "unknown_provider" });
  }

  const raw = typeof request.body === "string" ? request.body : "";
  const channel = await verifiedChannelFor(providerKey, raw, request.headers["x-signature"]);
  if (!channel) {
    // 503 when NO channel of this type is armed at all, 401 when one is and
    // this signature is not it. The distinction is about our configuration and
    // says nothing about the payload.
    const armed = await verifiedChannelFor(providerKey, raw, undefined);
    return armed === null && (await noChannelIsArmed(providerKey))
      ? reply.code(503).send({ error: "webhook_not_configured" })
      : reply.code(401).send({ error: "invalid_signature" });
  }

  // Verified. Everything from here answers 202, whatever it finds.
  const receipt = readReceipt(providerKey, parseOrNull(raw));
  if (receipt) {
    try {
      const outcome = await recordReceipt(providerKey, receipt);
      request.log.info({ providerKey, outcome }, "notification delivery receipt");
    } catch (err) {
      // Logged and swallowed: the provider cannot fix our storage, and a 5xx
      // here buys a retry storm rather than a repair.
      logger.error({ err, providerKey }, "notification delivery receipt could not be stored");
    }
  }

  return reply.code(202).send({ accepted: true });
}

/**
 * The body, or null.
 *
 * A body that will not parse is a 202 and a no-op, like every other outcome
 * past the signature check: telling a provider its payload was malformed both
 * starts a retry storm and answers a question we do not want asked.
 */
function parseOrNull(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Is any active channel of this type carrying a webhook secret? */
async function noChannelIsArmed(providerKey: string): Promise<boolean> {
  const channels = await listActiveChannelsOfTypes([providerKey]);
  return !channels.some((channel) => {
    const secret = (channel.config as Record<string, unknown> | null)?.webhookSecret;
    return typeof secret === "string" && secret.length > 0;
  });
}
