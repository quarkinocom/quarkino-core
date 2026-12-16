import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { httpDuration, installMetrics, statusClass } from "../lib/metrics/registry.js";

/**
 * Time every request for `GET /metrics` (B7) — and only when the instance has
 * turned metrics on with `METRICS_TOKEN`. Off, it adds no hook, builds no
 * gauge and opens no Redis connection: the feature costs nothing until asked.
 *
 * The label is the route TEMPLATE Fastify matched, never the URL. A request that
 * matched no route is one series, `unmatched`, so a scanner walking paths cannot
 * mint series.
 */
const MIN_TOKEN_LENGTH = 24;

export default fp(function metricsPlugin(fastify: FastifyInstance, _options, done) {
  const token = fastify.config.METRICS_TOKEN;
  if (token === undefined || token === "") {
    done();
    return;
  }
  // A guessable token guards nothing: refuse it where the operator is looking.
  if (token.length < MIN_TOKEN_LENGTH) {
    done(
      new Error(
        `METRICS_TOKEN is shorter than ${MIN_TOKEN_LENGTH} characters: set a longer one (openssl rand -hex 24) or leave it unset to keep /metrics off.`,
      ),
    );
    return;
  }
  installMetrics();
  fastify.addHook("onResponse", (request, reply, next) => {
    httpDuration.observe(
      {
        route: request.routeOptions.url ?? "unmatched",
        method: request.method,
        status_class: statusClass(reply.statusCode),
      },
      reply.elapsedTime / 1000,
    );
    next();
  });
  done();
});
