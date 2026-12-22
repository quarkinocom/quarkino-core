import type { FastifyInstance } from "fastify";
import { getHealth, getReady, getRoot } from "../../controllers/health/health.controller.js";

export default function healthRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/",
    {
      schema: {
        tags: ["health"],
        summary: "Service liveness banner",
        operationId: "getServiceBanner",
        description:
          "Returns a small non-sensitive payload confirming the API is up. Replaces the bare 404 " +
          "on the base URL. No auth required.",
        response: {
          200: {
            type: "object",
            properties: {
              name: { type: "string" },
              status: { type: "string" },
              docs: { type: ["string", "null"] },
            },
          },
        },
      },
    },
    getRoot,
  );

  fastify.get(
    "/health",
    {
      schema: {
        tags: ["health"],
        summary: "Liveness check",
        operationId: "getHealth",
        description:
          "Returns 200 with a timestamp while the API process is up. No auth required. " +
          "`version` is present only when the instance sets `EXPOSE_VERSION=true`; the commit " +
          "is never here.",
        response: {
          200: {
            type: "object",
            properties: {
              status: { type: "string" },
              timestamp: { type: "string" },
              version: {
                type: "string",
                description: "The running release. Absent unless `EXPOSE_VERSION=true`.",
              },
            },
          },
        },
      },
    },
    getHealth,
  );

  fastify.get(
    "/health/ready",
    {
      config: { rateLimit: false },
      schema: {
        tags: ["health"],
        summary: "Readiness check (database + Redis)",
        operationId: "getReadiness",
        description:
          "Returns 200 only when Postgres and Redis both respond; 503 otherwise, naming which " +
          "dependency failed. Status booleans only — no connection detail. No auth required.",
        response: {
          200: {
            type: "object",
            properties: {
              status: { type: "string" },
              db: { type: "boolean" },
              redis: { type: "boolean" },
              storage: {
                type: "boolean",
                description:
                  "Whether object storage answered its last probe (cached for a minute). Reported, not part of readiness.",
              },
            },
          },
          503: {
            type: "object",
            properties: {
              status: { type: "string" },
              db: { type: "boolean" },
              redis: { type: "boolean" },
              storage: {
                type: "boolean",
                description:
                  "Whether object storage answered its last probe (cached for a minute). Reported, not part of readiness.",
              },
            },
          },
        },
      },
    },
    getReady,
  );
}
