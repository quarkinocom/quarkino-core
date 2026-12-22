import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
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
 * An operator reading "0 broken" has to know what was looked at. The sentence
 * lives in the message catalogue (F-619) and is resolved per request, so it
 * is not English-only and cannot go stale against the code.
 */
const COVERAGE_KEY = "link_check.coverage";

function contextOf(request: FastifyRequest, permission: string): LinkCheckContext {
  const admin = request.adminUser!;
  return {
    // The acting organisation travels with the actor: a run reads `Entry`,
    // which is scoped, and a check must not become a way to learn what another
    // organisation has published. The reach is the one the ROUTE's own
    // permission grants (F-404), not the one a different resource would.
    organizationId: admin.organization?.id ?? "org_root",
    orgScope: orgScopeFor(admin.grants, permission),
    userId: admin.id,
  };
}

export async function postLinkCheck(request: FastifyRequest, reply: FastifyReply) {
  const run = await startLinkCheck(contextOf(request, "links.create"));
  return reply.code(202).send({ data: { id: run.id, status: "PENDING" } });
}

export async function getLinkChecks(
  request: FastifyRequest<{ Querystring: { page?: number; pageSize?: number } }>,
) {
  return listLinkCheckRuns(contextOf(request, "links.list"), request.query);
}

export async function getLinkCheckById(request: FastifyRequest<{ Params: { id: string } }>) {
  const run = await getLinkCheckRun(request.params.id, contextOf(request, "links.view"));
  const locale = await resolveRequestLocale(request);
  return { data: { ...run, coverage: resolveMessage(COVERAGE_KEY, locale) } };
}

export async function getLinkCheckResults(
  request: FastifyRequest<{
    Params: { id: string };
    Querystring: ListQueryInput & { outcome?: LinkCheckOutcome };
  }>,
) {
  return listLinkCheckResults(request.params.id, contextOf(request, "links.view"), request.query);
}
