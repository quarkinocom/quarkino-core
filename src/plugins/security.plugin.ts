import fastifyHelmet from "@fastify/helmet";
import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";

/**
 * Security headers via Helmet, applied in ALL environments (previously the
 * Content-Security-Policy was disabled outside production, which left the docs
 * route unprotected). Helmet's defaults give us a strict CSP, HSTS,
 * `X-Content-Type-Options: nosniff`, frameguard, referrer policy, and hidden
 * `X-Powered-By`.
 *
 * The Swagger UI at /docs needs inline scripts/styles that this strict CSP
 * would block — that route sets its OWN compatible CSP via swagger-ui's
 * `staticCSP` option (see swagger.plugin.ts), so the global policy can stay
 * tight for the JSON API.
 */
export default fp(async function securityPlugin(fastify: FastifyInstance) {
  await fastify.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "https:", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
      },
    },
  });
});
