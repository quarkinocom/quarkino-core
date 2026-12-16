import type { FastifyReply, FastifyRequest } from "fastify";
import { listAttempts } from "../../services/security/login-attempt.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

type LoginAttemptsQuery = ListQueryInput & {
  email?: string;
  success?: boolean;
  context?: string;
};

/** GET /admin/security/login-attempts — the org-wide attempt log (`audit:read`). */
export async function getLoginAttempts(
  request: FastifyRequest<{ Querystring: LoginAttemptsQuery }>,
  reply: FastifyReply,
) {
  const result = await listAttempts(request.query);
  reply.header("cache-control", "private, no-store");
  return reply.code(200).send(result);
}
