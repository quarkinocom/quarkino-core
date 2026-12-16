import { createHmac } from "node:crypto";

/**
 * Sign an outbound webhook body with HMAC-SHA256 (M16 revalidation). The mirror
 * of our inbound Stripe verification: the frontend recomputes this over the raw
 * body with the shared secret to authenticate us. Returns the hex digest (the
 * caller sends it as `x-revalidate-signature: sha256=<digest>`).
 */
export function signWebhookBody(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}
