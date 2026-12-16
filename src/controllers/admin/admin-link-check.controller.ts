import type { FastifyReply, FastifyRequest } from "fastify";
import { orgScopeFor } from "../../services/authz/scope.js";
import {
  getLinkCheckRun,
  listLinkCheckResults,
  listLinkCheckRuns,
  startLinkCheck,
  type LinkCheckContext,
  type LinkCheckOutcome,
} from "../../services/seo/link-check.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * What the run covered, said in the report rather than assumed (AC 9, AC 12).
 *
 * An operator reading "0 broken" has to know what was looked at. This sentence
 * is the difference between a useful report and a misleading one, and it is
 * built here rather than stored so it cannot go stale against the code.
 */
const COVERAGE =
  "Entry bodies only. Menus, layout blocks, taxonomy descriptions and settings are not checked. " +
  "Links to this instance's configured storefront address are reported as internal and not " +
  "fetched; an instance serving more than one storefront sees only the configured one as its own.";

function contextOf(request: FastifyRequest): LinkCheckContext {
  const admin = request.adminUser!;
  return {
    // The acting organisation travels with the actor: a run reads `Entry`,
    // which is scoped, and a check must not become a way to learn what another
    // organisation has published.
    organizationId: admin.organization?.id ?? "org_root",
    orgScope: orgScopeFor(admin.grants, "content.view"),
    userId: admin.id,
  };
}

export async function postLinkCheck(request: FastifyRequest, reply: FastifyReply) {
  const run = await startLinkCheck(contextOf(request));
  return reply.code(202).send({ data: { id: run.id, status: "PENDING" } });
}

export async function getLinkChecks(
  request: FastifyRequest<{ Querystring: { page?: number; pageSize?: number } }>,
) {
  return listLinkCheckRuns(contextOf(request), request.query);
}

export async function getLinkCheckById(request: FastifyRequest<{ Params: { id: string } }>) {
  const run = await getLinkCheckRun(request.params.id, contextOf(request));
  return { data: { ...run, coverage: COVERAGE } };
}

export async function getLinkCheckResults(
  request: FastifyRequest<{
    Params: { id: string };
    Querystring: ListQueryInput & { outcome?: LinkCheckOutcome };
  }>,
) {
  return listLinkCheckResults(request.params.id, contextOf(request), request.query);
}
