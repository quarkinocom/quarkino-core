import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { registry } from "../../lib/metrics/registry.js";
import { NotFoundError, UnauthorizedError } from "../../utils/app-error.js";

const digest = (value: string): Buffer => createHash("sha256").update(value).digest();

/** The token of an `Authorization: Bearer …` header, or `""`. */
function bearerOf(header: string | undefined): string {
  const match = /^Bearer (.+)$/i.exec(header ?? "");
  return match?.[1] ?? "";
}

/**
 * The metrics, in Prometheus' text format (B7). Off unless the instance sets
 * `METRICS_TOKEN`: with it unset the route answers the 404 a route that does
 * not exist would, so a scanner learns nothing. With it set, the caller proves
 * it with `Authorization: Bearer <token>`, compared as two digests in constant
 * time so neither the token's content nor its length is measurable.
 */
export async function getMetrics(request: FastifyRequest, reply: FastifyReply) {
  const token = request.server.config.METRICS_TOKEN;
  if (token === undefined || token === "") throw new NotFoundError();
  const offered = bearerOf(request.headers.authorization);
  if (!timingSafeEqual(digest(offered), digest(token)) || offered === "") {
    throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
  }
  return reply
    .code(200)
    .header("content-type", registry.contentType)
    .header("cache-control", "no-store")
    .send(await registry.metrics());
}
