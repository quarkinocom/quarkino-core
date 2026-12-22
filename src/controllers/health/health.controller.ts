import type { FastifyReply, FastifyRequest } from "fastify";
import { getReadiness } from "../../services/health/readiness.js";
import { buildVersion } from "../../version.js";

/**
 * Liveness. The version is added only when `EXPOSE_VERSION` is true (M74
 * T74.5), and the commit never: an anonymous caller is told what it needs to
 * pick a client, not what fingerprints the build.
 */
export async function getHealth(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send({
    status: "ok",
    timestamp: new Date().toISOString(),
    ...(request.server.config.EXPOSE_VERSION ? { version: buildVersion() } : {}),
  });
}

/**
 * Readiness probe for orchestration/uptime checks: 200 only when both hard
 * dependencies (Postgres + Redis) respond, otherwise 503 with which check
 * failed. Status booleans only — no connection detail is exposed.
 */
export async function getReady(_request: FastifyRequest, reply: FastifyReply) {
  const { db, redis, storage, ok } = await getReadiness();
  return reply.code(ok ? 200 : 503).send({
    status: ok ? "ok" : "unavailable",
    db,
    redis,
    storage,
  });
}

/**
 * Root liveness banner. Hitting `/` used to 404, which reads like the whole
 * service is down when someone eyeballs the base URL. This returns a tiny,
 * non-sensitive "I'm alive" payload and points at the docs — nothing about
 * internals or config is exposed.
 */
export async function getRoot(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send({
    name: "Quarkino Core API",
    status: "ok",
    docs: request.server.config.DOCS_ENABLED ? "/docs" : null,
  });
}
