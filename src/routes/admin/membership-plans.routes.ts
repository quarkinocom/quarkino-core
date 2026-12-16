import type { FastifyInstance } from "fastify";
import {
  deletePlanById,
  deletePlanCategoryById,
  getEntitlements,
  getPlanById,
  getPlanCategories,
  getPlans,
  patchPlan,
  postPlan,
  postPlanCategory,
} from "../../controllers/admin/admin-membership-plan.controller.js";
import {
  createPlanBodySchema,
  createPlanCategoryBodySchema,
  entitlementListResponseSchema,
  planCategoryListResponseSchema,
  planCategoryEnvelopeSchema,
  planIdParamsSchema,
  planListQuerySchema,
  planListResponseSchema,
  planEnvelopeSchema,
  updatePlanBodySchema,
} from "../../models/membership/plan.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  MembershipPlanCategoryInput,
  MembershipPlanInput,
  PlanListQuery,
} from "../../services/membership/plan.service.js";

/**
 * What a membership IS, as an operator configures it (M48 T48.1a).
 *
 * Plans and their categories on one surface, because they are one operator's
 * job: a category exists only so that "at most one active membership per
 * category" has something to be checked against, and splitting them would make
 * creating the first plan cross a permission boundary for no reason.
 *
 * Granting a membership to a named customer is deliberately NOT here — it is
 * `subscriptions.process` on another surface (T48.1d), because defining the
 * price list and handing somebody the top tier for nothing are different
 * powers.
 */
export default function adminMembershipPlanRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("membership_plans.list", "membership_plans.list");
  const can_view = fastify.requirePermission("membership_plans.view", "membership_plans.view");
  const can_create = fastify.requirePermission(
    "membership_plans.create",
    "membership_plans.create",
  );
  const can_edit = fastify.requirePermission("membership_plans.edit", "membership_plans.edit");
  const can_destroy = fastify.requirePermission(
    "membership_plans.destroy",
    "membership_plans.destroy",
  );

  // --- categories -----------------------------------------------------------

  fastify.get(
    "/categories",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-membership-plans"],
        summary: "The plan categories a customer may hold one membership from",
        operationId: "listMembershipPlanCategories",
        security: [{ cookieAuth: [] }],
        response: { 200: planCategoryListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getPlanCategories,
  );

  fastify.post<{ Body: MembershipPlanCategoryInput }>(
    "/categories",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-membership-plans"],
        summary: "Create a plan category",
        operationId: "createMembershipPlanCategory",
        description:
          "A category is the unit the one-active-membership-per-category rule is enforced against, " +
          "so it exists as a row rather than as free text on a plan — a typo must not be able to " +
          "invent a category and let a customer hold two memberships that were meant to exclude " +
          "each other.",
        security: [{ cookieAuth: [] }],
        body: createPlanCategoryBodySchema,
        response: {
          201: planCategoryEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postPlanCategory,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/categories/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-membership-plans"],
        summary: "Delete an empty plan category",
        operationId: "deleteMembershipPlanCategory",
        security: [{ cookieAuth: [] }],
        params: planIdParamsSchema,
        response: {
          // §6.5 answered it: the entity that was removed, which for a hard
          // delete is its last state (#895). It used to send `{ deleted: true }`
          // into a schema with no `properties`, so `{}` arrived and a caller
          // could not tell "deleted" from "the body was empty".
          200: planCategoryEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deletePlanCategoryById,
  );

  // --- the declared entitlements -------------------------------------------

  fastify.get(
    "/entitlements",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-membership-plans"],
        summary: "The entitlements a plan may confer",
        operationId: "listMembershipPlanEntitlements",
        description:
          "Declared in code, not stored — an entitlement that no read path checks is a promise the " +
          "server never keeps, so the set is closed and a plan naming an unknown key is refused.",
        security: [{ cookieAuth: [] }],
        response: { 200: entitlementListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getEntitlements,
  );

  // --- plans ----------------------------------------------------------------

  fastify.get<{ Querystring: PlanListQuery }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-membership-plans"],
        summary: "The plans this organisation offers",
        operationId: "listMembershipPlans",
        description:
          "Every plan, including the invite-only ones a customer never sees. There is no price " +
          "field: a plan's price is its product's price, resolved for the reader by the ordinary " +
          "price machinery.",
        security: [{ cookieAuth: [] }],
        querystring: planListQuerySchema,
        response: { 200: planListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getPlans,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-membership-plans"],
        summary: "One plan",
        operationId: "getMembershipPlan",
        security: [{ cookieAuth: [] }],
        params: planIdParamsSchema,
        response: {
          200: planEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getPlanById,
  );

  fastify.post<{ Body: MembershipPlanInput }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-membership-plans"],
        summary: "Create a plan",
        operationId: "createMembershipPlan",
        description:
          "The volume model is explicit: a TIME plan carries a term and no allowance, a QUOTA plan " +
          "an allowance and no term, and a BOTH plan carries both and ends at whichever is reached " +
          "first. The allowance is a whole number in a unit you declare.",
        security: [{ cookieAuth: [] }],
        body: createPlanBodySchema,
        response: {
          201: planEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postPlan,
  );

  fastify.patch<{ Params: { id: string }; Body: MembershipPlanInput }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-membership-plans"],
        summary: "Change a plan",
        operationId: "updateMembershipPlan",
        description:
          "The volume model is validated as a whole against the stored row, so a plan cannot be " +
          "moved from BOTH to TIME while its allowance stays behind.",
        security: [{ cookieAuth: [] }],
        params: planIdParamsSchema,
        body: updatePlanBodySchema,
        response: {
          200: planEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchPlan,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-membership-plans"],
        summary: "Delete a plan nobody holds",
        operationId: "deleteMembershipPlan",
        description:
          "A plan somebody holds is withdrawn by clearing `active` instead — their subscription is " +
          "the evidence behind an invoice and has to keep saying what was bought.",
        security: [{ cookieAuth: [] }],
        params: planIdParamsSchema,
        response: {
          // §6.5 answered it: the entity that was removed, which for a hard
          // delete is its last state (#895). It used to send `{ deleted: true }`
          // into a schema with no `properties`, so `{}` arrived and a caller
          // could not tell "deleted" from "the body was empty".
          200: planEnvelopeSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deletePlanById,
  );
}
