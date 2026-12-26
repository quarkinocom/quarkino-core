import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  loginAttemptsQuerySchema,
  loginAttemptsResponseSchema,
} from "../../models/security/security.schemas.js";
import { getLoginAttempts } from "../../controllers/auth/admin-security.controller.js";
import {
  getIpBlockOverview,
  getIpBlocks,
  getSensitiveActions,
  postIpBlock,
  postIpBlockLift,
} from "../../controllers/admin/admin-ip-block.controller.js";
import {
  createIpBlockBodySchema,
  ipBlockIdParamsSchema,
  ipBlockListQuerySchema,
  ipBlockListResponseSchema,
  ipBlockOverviewResponseSchema,
  ipBlockResponseSchema,
  liftIpBlockBodySchema,
  sensitiveActionsResponseSchema,
} from "../../models/security/ip-block.schemas.js";
import type {
  IpBlockListQuery,
  ManualBlockInput,
} from "../../services/security/ip-block.service.js";

/**
 * Every route here is the instance's (#222): an attempt to sign in names an
 * account and an address and belongs to no organisation, and a block stops an
 * address for everybody. So whoever acts for one organisation may neither read
 * nor write any of it, whatever their role there grants, as with the delivery
 * log. The menu leaves the page out for them (`system.security`).
 */
const forTheInstance = (permission: string) => instanceOnly(permission, "security.instance_only");

/**
 * The instance's account-security surface (M20): the sign-in attempts, the
 * address blocks and the sensitive actions. Self-service 2FA / sessions /
 * login-history live under `/me/security` instead.
 */
export default function adminSecurityRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = [
    fastify.requirePermission("security.list", "security.list"),
    forTheInstance("security.list"),
  ];
  const can_edit = [
    fastify.requirePermission("security.edit", "security.edit"),
    forTheInstance("security.edit"),
  ];

  fastify.get<{ Querystring: Record<string, unknown> }>(
    "/login-attempts",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-security"],
        summary: "The instance's sign-in attempt log (success + failure)",
        operationId: "listLoginAttempts",
        security: [{ cookieAuth: [] }],
        querystring: loginAttemptsQuerySchema,
        response: { 200: loginAttemptsResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getLoginAttempts,
  );
  // --- abuse control (M47 T47.3d) -------------------------------------------
  //
  // False positives here are CERTAIN rather than possible — corporate NAT and
  // mobile carriers share addresses — so this surface is designed around
  // lifting rather than around blocking: every block is visible with its full
  // context, a lift takes effect on the next request, and no block can be
  // permanent because the column is not nullable.
  //
  // The address is shown as its HASH. An operator can correlate two rows with
  // it; nobody gets an address book out of a list view or an export.

  fastify.get<{ Querystring: IpBlockListQuery }>(
    "/ip-blocks",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-security"],
        summary: "Active blocks, with the reason, the creator and the expiry",
        operationId: "listIpBlocks",
        security: [{ cookieAuth: [] }],
        querystring: ipBlockListQuerySchema,
        response: { 200: ipBlockListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getIpBlocks,
  );

  fastify.post<{ Body: ManualBlockInput }>(
    "/ip-blocks",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-security"],
        summary: "Block an address or a range by hand",
        operationId: "createIpBlock",
        description:
          "An expiry is REQUIRED — there is no permanent block, and the column is not nullable, " +
          "so one cannot be written even out of band. A permanent block is a support ticket " +
          "that arrives months later with no context. A block that holds the caller's own address " +
          "(`own_address`), or a range wider than /16 of IPv4 or /32 of IPv6 (`very_wide`), is 409 " +
          "`ip_block.must_confirm` with `details.reasons`, and made when repeated with `confirm: true`.",
        security: [{ cookieAuth: [] }],
        body: createIpBlockBodySchema,
        response: {
          201: ipBlockResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postIpBlock,
  );

  fastify.post<{ Params: { id: string }; Body: { note?: string | null } }>(
    "/ip-blocks/:id/lift",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-security"],
        summary: "Lift a block",
        operationId: "liftIpBlock",
        description:
          "Takes effect on the next request rather than at the end of the cache window. The row " +
          "survives, so the escalation history — which makes a repeat offender's next block " +
          "longer — is not rewritten by an act of mercy.",
        security: [{ cookieAuth: [] }],
        params: ipBlockIdParamsSchema,
        body: liftIpBlockBodySchema,
        response: {
          200: ipBlockResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postIpBlockLift,
  );

  fastify.get(
    "/ip-blocks/overview",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-security"],
        summary: "How many blocks are active, and the trend",
        operationId: "getIpBlockOverview",
        description:
          "A steady handful is normal; a step change means either a campaign or a policy that " +
          "has just started catching innocent people, and both need somebody to look.",
        security: [{ cookieAuth: [] }],
        response: { 200: ipBlockOverviewResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getIpBlockOverview,
  );

  fastify.get(
    "/sensitive-actions",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-security"],
        summary: "The declared sensitive actions and their policies",
        operationId: "listSensitiveActions",
        description:
          "Includes whether the counters are DEGRADED right now — the one piece of state that " +
          "changes what every threshold on this page actually means.",
        security: [{ cookieAuth: [] }],
        response: { 200: sensitiveActionsResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getSensitiveActions,
  );
}
