import type { FastifyInstance } from "fastify";
import {
  deleteClaimReasonByKey,
  getAdminClaimReasons,
  getClaimForAdmin,
  getClaimQueue,
  patchClaimReason,
  postClaimReason,
  postDecideClaimItem,
  postInspectClaimItem,
  postRaiseClaimAtDesk,
  postTransitionClaim,
} from "../../controllers/claim/admin-claims.controller.js";
import type { ClaimQueueQuery } from "../../controllers/claim/admin-claims.controller.js";
import type { ClaimReasonBody } from "../../services/order/claim/claim-reason-admin.service.js";
import type { RaiseClaimInput } from "../../services/order/claim/claim.service.js";
import {
  adminClaimDetailResponseSchema,
  adminClaimReasonListResponseSchema,
  adminClaimReasonResponseSchema,
  claimIdParamsSchema,
  claimReasonParamsSchema,
  createClaimReasonBodySchema,
  raiseClaimAtDeskBodySchema,
  updateClaimReasonBodySchema,
  claimQueueQuerySchema,
  claimQueueResponseSchema,
  adminClaimResponseSchema,
  claimTransitionBodySchema,
  decideClaimItemBodySchema,
  inspectClaimItemBodySchema,
} from "../../models/claim/claim.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The operator's return queue (M40 T40.1d).
 *
 * Gated on `claims.*` rather than on `orders.*`: receiving a return, inspecting
 * it and deciding per item is a different job from fulfilling an order, and
 * collapsing the two would mean anyone who may dispatch a parcel can also
 * decide to refund one.
 *
 * The MOVES are not gated here at all. Each transition carries its own
 * `requiredCapability` in the workflow data, and the transition runner checks
 * it — so an owner who wants finalisation to need a different right than
 * receiving changes a row rather than this file.
 */
export default function adminClaimRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const tag = "admin-claims";
  const sec = [{ cookieAuth: [] }];
  // Split by what a route can produce (#1095): reads answer neither 409 nor 422,
  // and the inspection refuses a closed claim (409) but validates nothing the
  // body schema has not already.
  const reads = { 401: errorRef, 403: errorRef, 404: errorRef };
  const writes = { ...reads, 409: errorRef, 422: errorRef };
  const read = fastify.requirePermission("claims.list", "admin/claims");
  const process = fastify.requirePermission("claims.process", "admin/claims/:id/items");

  // `ClaimQueueQuery`, not a second copy written out here. The copy that used to
  // sit in this position named `raisedAtFrom`/`raisedAtTo`, two parameters the
  // schema has never accepted — it is the only place in the repository that
  // named them, and it named them wrongly (#1031).
  fastify.get<{ Querystring: ClaimQueueQuery }>(
    "/",
    {
      onRequest: read,
      config: { listCounts: { open: { status: "open" }, closed: { status: "closed" } } },
      schema: {
        tags: [tag],
        summary: "The return queue",
        operationId: "listClaims",
        description:
          "Oldest first by default, because a return queue is worked from the top and the claim " +
          "at risk is the one that has been sitting longest. Filterable by state, reason and AGE.",
        security: sec,
        querystring: claimQueueQuerySchema,
        response: { 200: claimQueueResponseSchema, 400: errorRef, ...reads },
      },
    },
    getClaimQueue,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "One return, with its items and every reason recorded about them",
        operationId: "getClaim",
        security: sec,
        params: claimIdParamsSchema,
        response: { 200: adminClaimDetailResponseSchema, 400: errorRef, ...reads },
      },
    },
    getClaimForAdmin,
  );

  fastify.post<{
    Params: { id: string };
    Body: {
      claimItemId: string;
      inspectedReason?: string | null;
      damaged?: boolean;
      condition?: string | null;
    };
  }>(
    "/:id/inspect",
    {
      onRequest: process,
      schema: {
        tags: [tag],
        summary: "Record what the inspector found on one item",
        operationId: "inspectClaimItem",
        description:
          "Stored in its own columns and never overwriting what the customer said. Both are " +
          "readable after finalisation, which is the only thing that can settle a dispute.",
        security: sec,
        params: claimIdParamsSchema,
        body: inspectClaimItemBodySchema,
        response: { 200: adminClaimResponseSchema, 400: errorRef, ...reads, 409: errorRef },
      },
    },
    postInspectClaimItem,
  );

  fastify.post<{
    Params: { id: string };
    Body: {
      claimItemId: string;
      outcome: "ACCEPTED" | "REJECTED";
      acceptedQty?: number;
      rejectedReason?: string | null;
    };
  }>(
    "/:id/decide",
    {
      onRequest: [fastify.authenticateAdmin, process],
      // A repeat after a lost answer is the first answer again (#172).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Accept or reject one item",
        operationId: "decideClaimItem",
        description:
          "A decision on an already-decided item is REFUSED rather than overwritten: re-deciding " +
          "after the effects have run would restock or refund twice.",
        security: sec,
        params: claimIdParamsSchema,
        body: decideClaimItemBodySchema,
        response: { 200: adminClaimResponseSchema, 400: errorRef, ...writes },
      },
    },
    postDecideClaimItem,
  );

  fastify.post<{
    Params: { id: string };
    Body: { toStateKey: string; note?: string | null; notifyUser?: boolean };
  }>(
    "/:id/transition",
    {
      onRequest: [fastify.authenticateAdmin, process],
      // A repeat after a lost answer is the first answer again (#172).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Move the return to another state",
        operationId: "transitionClaim",
        description:
          "Which moves exist, who may make them and what they do all come from the workflow " +
          "rows. Finalising is guarded on every item having an outcome, and the refusal names " +
          "the item that does not.",
        security: sec,
        params: claimIdParamsSchema,
        body: claimTransitionBodySchema,
        response: { 200: adminClaimResponseSchema, 400: errorRef, ...writes, 502: errorRef },
      },
    },
    postTransitionClaim,
  );

  fastify.post<{ Body: Omit<RaiseClaimInput, "evidenceAssetIds" | "locale"> }>(
    "/",
    {
      onRequest: fastify.requirePermission("claims.create", "POST /admin/claims"),
      schema: {
        tags: [tag],
        "x-stability": "experimental",
        summary: "Open a return for a customer",
        operationId: "raiseClaimAtDesk",
        description:
          "For a customer who called or wrote. The reason's window, the quantities and one claim " +
          "per piece are checked as for the customer's own; evidence is not asked for. The " +
          "customer is told in the order's language, as if they had raised it.",
        security: sec,
        body: raiseClaimAtDeskBodySchema,
        response: { 201: adminClaimResponseSchema, 400: errorRef, ...writes },
      },
    },
    postRaiseClaimAtDesk,
  );

  fastify.get(
    "/reasons",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        "x-stability": "experimental",
        summary: "The reasons a return is raised for, with their rules",
        operationId: "listClaimReasonsForAdmin",
        description: "Every reason, the switched-off ones among them, in the customer's order.",
        security: sec,
        response: { 200: adminClaimReasonListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getAdminClaimReasons,
  );

  fastify.post<{ Body: ClaimReasonBody }>(
    "/reasons",
    {
      onRequest: fastify.requirePermission("claims.config", "POST /admin/claims/reasons"),
      schema: {
        tags: [tag],
        "x-stability": "experimental",
        summary: "Add a reason",
        operationId: "createClaimReason",
        "x-instance-only": "all_orgs",
        description: "The key is for good: claims are filed under it.",
        security: sec,
        body: createClaimReasonBodySchema,
        response: {
          201: adminClaimReasonResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postClaimReason,
  );

  fastify.patch<{ Params: { key: string }; Body: Partial<Omit<ClaimReasonBody, "key">> }>(
    "/reasons/:key",
    {
      onRequest: fastify.requirePermission("claims.config", "PATCH /admin/claims/reasons/:key"),
      schema: {
        tags: [tag],
        "x-stability": "experimental",
        summary: "Change a reason's name or rules",
        operationId: "updateClaimReason",
        "x-instance-only": "all_orgs",
        description:
          "A claim keeps the deadline it was raised under; whether it restocks is read when it is " +
          "worked, so a change reaches the open claims. The reasons are the instance's: 403 " +
          "`claim.reasons_are_the_instances` for an operator acting in another organisation. A shipped reason's name stops being " +
          "translated once it is changed.",
        security: sec,
        params: claimReasonParamsSchema,
        body: updateClaimReasonBodySchema,
        response: { 200: adminClaimReasonResponseSchema, 400: errorRef, ...reads },
      },
    },
    patchClaimReason,
  );

  fastify.delete<{ Params: { key: string } }>(
    "/reasons/:key",
    {
      onRequest: fastify.requirePermission("claims.config", "DELETE /admin/claims/reasons/:key"),
      schema: {
        tags: [tag],
        "x-stability": "experimental",
        summary: "Delete a reason no claim names",
        operationId: "deleteClaimReason",
        "x-instance-only": "all_orgs",
        description:
          "409 for a reason a claim names, and for one the core ships: switch those off instead.",
        security: sec,
        params: claimReasonParamsSchema,
        response: {
          204: { type: "null", description: "The reason is gone." },
          400: errorRef,
          ...reads,
          409: errorRef,
        },
      },
    },
    deleteClaimReasonByKey,
  );
}
