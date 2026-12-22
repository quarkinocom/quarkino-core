import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import {
  listSupportVisits,
  supportVisit,
  type ListSupportVisitsQuery,
} from "../../services/security/support-visit.service.js";

/**
 * Reviewing what support did (M64 T64.2, #171).
 *
 * 🔒 Both routes sit behind `audit.list` / `audit.view`, and that is a decision
 * rather than the nearest available gate. What comes back IS audit rows —
 * nothing else — so a second permission that opened them would be a second
 * door into the audit log, and the weaker of the two would then be the one that
 * mattered. `supervision:read` is the right grant for "show me everything this
 * operator did across resources"; it is not the right grant for reading the
 * audit table through a differently-shaped window.
 */

export async function getSupportVisits(
  request: FastifyRequest<{ Querystring: ListSupportVisitsQuery }>,
  reply: FastifyReply,
) {
  // `request.query` whole, never a destructured subset: the contract declares
  // a sort and a date range, and a handler that picked out three fields would
  // advertise both and honour neither.
  return reply
    .code(200)
    .send(await listSupportVisits(request.query, await resolveRequestLocale(request)));
}

export async function getSupportVisit(
  request: FastifyRequest<{
    Params: { visitId: string };
    Querystring: { page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await supportVisit(
        request.params.visitId,
        request.query,
        await resolveRequestLocale(request),
      ),
    );
}
