import type { FastifyInstance } from "fastify";
import { getMetrics } from "../../controllers/health/metrics.controller.js";

export default function metricsRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/metrics",
    {
      schema: {
        tags: ["health"],
        summary: "Prometheus metrics",
        operationId: "getMetrics",
        description:
          "Prometheus text format: request duration by route template, method and status class, " +
          "process figures and queue depths. Answers 404 unless the instance sets `METRICS_TOKEN`; " +
          "then it needs `Authorization: Bearer <token>`.",
        response: {
          200: { type: "string", description: "Prometheus text exposition format." },
        },
      },
    },
    getMetrics,
  );
}
