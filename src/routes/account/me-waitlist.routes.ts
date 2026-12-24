import type { FastifyInstance } from "fastify";
import {
  deleteOwnWaitlistEntry,
  getOwnWaitlist,
} from "../../controllers/inventory/waitlist.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  ownWaitlistParamsSchema,
  ownWaitlistResponseSchema,
} from "../../models/inventory/inventory.schemas.js";

/**
 * The back-in-stock requests of the signed-in account.
 *
 * 🔒 The owner is the session and nothing else: no parameter names an account,
 * and a unit the account is not waiting for is the same 204 as one it is, so
 * the leave says nothing about another person's list.
 */
export default function meWaitlistRoutes(fastify: FastifyInstance) {
  const sec = [{ cookieAuth: [] }];

  fastify.get(
    "/waitlist",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "The products this account asked to be told about",
        operationId: "listMyWaitlist",
        description:
          "The account's open requests (not bought, not left), newest first, at most 200. A " +
          "request an address made before signing in is not here: nothing ties it to the " +
          "account but the address, and it is left by the link in its mail.",
        security: sec,
        response: { 200: ownWaitlistResponseSchema, 401: errorRef },
      },
    },
    getOwnWaitlist,
  );

  fastify.delete<{ Params: { productUnitId: string } }>(
    "/waitlist/:productUnitId",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Stop waiting for a product",
        operationId: "leaveMyWaitlist",
        description:
          "Every open request of the account for that unit, whatever address it holds, is left. " +
          "Idempotent: a unit the account was not waiting for is the same 204.",
        security: sec,
        params: ownWaitlistParamsSchema,
        response: { 204: { type: "null" }, 400: errorRef, 401: errorRef },
      },
    },
    deleteOwnWaitlistEntry,
  );
}
