import { randomBytes } from "node:crypto";
import { encryptSecret } from "../../../lib/crypto/secret-box.js";
import { storeWidgetJwtSecret } from "../../../repositories/helpdesk/chat.repository.js";

/** 256 bits: an HS256 key is as strong as its length, and no stronger. */
const SECRET_BYTES = 32;

/**
 * Give a widget a new signing secret for its `jwt` identity mode (#183,
 * shared-foundations §6), and return it the one time it is shown.
 *
 * The host application signs its visitors' tokens with it, so the core must
 * read it back to verify a signature: it is sealed by the secret box, not
 * hashed. Only the envelope reaches the row. A new one replaces the old at
 * once; null when the organisation has no such widget.
 */
export async function rotateWidgetJwtSecret(
  organizationId: string,
  widgetId: string,
  now: Date = new Date(),
): Promise<string | null> {
  const secret = randomBytes(SECRET_BYTES).toString("base64url");
  const stored = await storeWidgetJwtSecret(organizationId, widgetId, encryptSecret(secret), now);
  return stored ? secret : null;
}
