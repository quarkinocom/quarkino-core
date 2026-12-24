import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createPlan,
  createPlanCategory,
  deletePlan,
  deletePlanCategory,
  getPlan,
  listPlanCategories,
  listPlans,
  updatePlan,
  type MembershipPlanCategoryInput,
  type MembershipPlanInput,
  type PlanListQuery,
} from "../../services/membership/plan.service.js";
import { ENTITLEMENTS } from "../../services/membership/entitlement-registry.js";
import { orgScopeFor } from "../../services/authz/scope.js";
import { viewerForAdmin } from "../../services/authz/visibility.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";

/** Membership-plan administration (M48 T48.1a). */
function actor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    // A plan is organisation-scoped and so is the product that prices it, so
    // the acting organisation travels with the actor — without it an operator
    // in one organisation could price a plan with another's product, and would
    // learn that product exists from whether the write was refused.
    organizationId: admin.organization?.id ?? ROOT_ORGANIZATION_ID,
    // The ORGANISATION reach, not the record scope: an operator holding
    // `membership_plans.view:all_orgs` legitimately reads every tenant's plans.
    orgScope: orgScopeFor(admin.grants, "membership_plans.view"),
    viewer: viewerForAdmin(admin),
  };
}

export async function getPlanCategories(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(await listPlanCategories(actor(request)));
}

export async function postPlanCategory(
  request: FastifyRequest<{ Body: MembershipPlanCategoryInput }>,
  reply: FastifyReply,
) {
  return reply.code(201).send(await createPlanCategory(actor(request), request.body));
}

export async function deletePlanCategoryById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await deletePlanCategory(actor(request), request.params.id));
}

export async function getPlans(
  request: FastifyRequest<{ Querystring: PlanListQuery }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listPlans(actor(request), request.query));
}

export async function getPlanById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getPlan(actor(request), request.params.id));
}

export async function postPlan(
  request: FastifyRequest<{ Body: MembershipPlanInput }>,
  reply: FastifyReply,
) {
  return reply.code(201).send(await createPlan(actor(request), request.body));
}

export async function patchPlan(
  request: FastifyRequest<{ Params: { id: string }; Body: MembershipPlanInput }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await updatePlan(actor(request), request.params.id, request.body));
}

export async function deletePlanById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await deletePlan(actor(request), request.params.id));
}

/**
 * The declared entitlements, so the panel offers a picker rather than a text
 * box.
 *
 * Read from the code registry rather than a table, which is the whole point of
 * T48.2a: an operator cannot invent an entitlement, because an entitlement
 * nothing enforces is a promise the server never checks.
 */
export async function getEntitlements(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send({ entitlements: Object.values(ENTITLEMENTS) });
}
