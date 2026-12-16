import type { FastifyReply, FastifyRequest } from "fastify";
import {
  readClickToken,
  readOpenToken,
  recordTrackingEvent,
  storedDestination,
  trackingBaseUrl,
} from "../../services/notifications/tracking/index.js";

/**
 * The two public tracking endpoints (M51 T51.4c, D51.3.4, D51.3.5).
 *
 * 🔒 Neither is an oracle. An unknown, forged or expired token gets exactly the
 * response a valid one gets: the pixel returns the same image, and the
 * redirector redirects to the instance's own base URL. Anything else — a 404, a
 * different body, a different header — turns a public endpoint into a way to
 * ask whether a particular message was sent to a particular person.
 * `test/integration/notification-tracking.test.ts` asserts that by comparing
 * two responses, not by reading each and judging them similar.
 *
 * 🔒 And the redirector cannot be aimed. A token names a delivery and an INDEX;
 * the destination is read from the array the SEND wrote. There is no query
 * parameter, no fragment and no extra path segment that reaches the redirect —
 * a caller-supplied target is not refused by a validator, it has nowhere to
 * enter. That is asserted too, per target shape.
 */

/**
 * A 1×1 transparent GIF, 43 bytes.
 *
 * Inline rather than read from disk: it must be returned identically for a
 * valid and an invalid token, and a file that might be missing is a difference
 * between the two answers waiting to happen.
 */
const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

function sendPixel(reply: FastifyReply) {
  return reply
    .code(200)
    .header("content-type", "image/gif")
    .header("cache-control", "no-store, no-cache, must-revalidate, private")
    .header("content-length", String(PIXEL.length))
    .send(PIXEL);
}

export async function trackOpen(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  const deliveryId = readOpenToken(request.params.token);
  if (deliveryId) {
    // Best effort, and deliberately awaited: the pixel is cheap and a write
    // that outlives the response is a write nobody can prove happened.
    await recordTrackingEvent(deliveryId, "open").catch((err: unknown) => {
      request.log.warn({ err }, "notification open could not be recorded");
    });
  }
  // Identical either way. This is the whole of D51.3.5.
  return sendPixel(reply);
}

export async function trackClick(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  const fallback = (await trackingBaseUrl()) ?? "/";
  const parsed = readClickToken(request.params.token);
  if (!parsed) return redirect(reply, fallback);

  const destination = await storedDestination(parsed.deliveryId, parsed.linkIndex);
  if (!destination) return redirect(reply, fallback);

  await recordTrackingEvent(parsed.deliveryId, "click", String(parsed.linkIndex)).catch(
    (err: unknown) => {
      request.log.warn({ err }, "notification click could not be recorded");
    },
  );
  return redirect(reply, destination);
}

/** One shape for every redirect, so the valid and invalid cases cannot diverge. */
function redirect(reply: FastifyReply, location: string) {
  return reply
    .code(302)
    .header("location", location)
    .header("cache-control", "no-store, no-cache, must-revalidate, private")
    .send();
}
