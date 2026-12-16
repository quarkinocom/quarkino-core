import type { FastifyInstance } from "fastify";
import { listPublicPlans } from "../../services/membership/plan.service.js";
import { publicPlanListResponseSchema } from "../../models/membership/plan.schemas.js";
import { storefrontOrganization } from "../../services/organization/storefront-key.service.js";

/**
 * The membership shelf (#1043, M48 T48.1a AC6).
 *
 * `listPublicPlans` had **no caller anywhere in `src/`**. It filters to
 * `active: true, visibility: "PUBLIC"` in the QUERY rather than after it — so an
 * invite-only plan is absent rather than removed downstream — and that
 * filtering had never run outside a test. There was no surface on which a
 * regression in it could be noticed, and a storefront needing the list would
 * have had to decide the query-versus-post-filter question again from scratch.
 *
 * ## Anonymous, and that is a decision
 *
 * There is no `authenticateOptional` hook here, unlike `/catalog`. The response
 * is identical for every caller **by construction**: `listPublicPlans` takes an
 * organisation and nothing else, so a token would be parsed on every request
 * and never read. It also lets the response be cached publicly, which a
 * viewer-varying one could not be without a `Vary` — and a `Cache-Control:
 * public` on a route that quietly starts varying by viewer is a cache-poisoning
 * bug that looks like a performance improvement.
 *
 * If per-group plan visibility ever arrives, the hook, the `Vary` and the
 * cache header change together. Splitting them is what makes the leak.
 *
 * ## Which organisation a public request is asking about
 *
 * The root one. A storefront request carries no organisation, and this product
 * serves one shop per instance — organisations are an internal structure for
 * who may administer what, not a set of separate shopfronts. If host-based
 * tenancy ever arrives this is the one line that changes, which is why it is a
 * named constant here rather than a default buried in the service.
 */
export default function publicMembershipPlanRoutes(fastify: FastifyInstance) {
  fastify.addHook("onSend", (_request, reply, payload, done) => {
    reply.header("Cache-Control", "public, max-age=60");
    done(null, payload);
  });

  fastify.get(
    "/plans",
    {
      schema: {
        tags: ["membership"],
        summary: "The membership plans a customer may buy",
        operationId: "listPublicMembershipPlans",
        description:
          "Active, publicly visible plans, oldest key first. An invite-only plan is ABSENT — it " +
          "exists, it can be granted, and it is not on the shelf. A plan carries the catalogue " +
          "entry that prices it (`productEntryId`), not a price: what a plan costs belongs to the " +
          "entry, resolved against a currency, a customer group and the shop's tax behaviour, " +
          "and `/catalog` answers that with the whole context. `productEntryId: null` is a plan " +
          "that exists only to be granted.",
        response: { 200: publicPlanListResponseSchema },
      },
    },
    // The storefront's shelf (#1106); root's when the request named no shop.
    async (request, reply) =>
      reply.code(200).send(await listPublicPlans(storefrontOrganization(request))),
  );
}
