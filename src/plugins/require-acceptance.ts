import type { FastifyReply, FastifyRequest } from "fastify";
import { AcceptanceRequiredError, acceptanceOwed } from "../services/documents/terms.service.js";

/**
 * A wall a route or a module opts into (M80 T80.15): refuse with 403
 * `documents.acceptance_required` until the person has accepted the current
 * version of the document `key`.
 *
 *     preHandler: requiresAcceptance("terms"),
 *
 * It runs after the route's own `authenticate`, and a request with no session
 * is the auth guard's to answer. The error carries `details: { key, version }`:
 * the client reads `GET /documents/{key}`, shows it, and calls
 * `POST /me/documents/{key}/accept`.
 *
 * A new version taking effect closes the wall again for everybody, at the
 * moment of its effective date and with no deploy.
 */
export function requiresAcceptance(key: string) {
  return async function requireAcceptance(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const userId = (request.user as { userId?: string } | undefined)?.userId;
    if (!userId) return;
    const owed = await acceptanceOwed(userId, key);
    if (owed) {
      throw new AcceptanceRequiredError(owed, { messageKey: "documents.acceptance_required" });
    }
  };
}
