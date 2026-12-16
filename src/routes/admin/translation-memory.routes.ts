import type { FastifyInstance } from "fastify";
import {
  getMemorySavings,
  getMemoryUnits,
} from "../../controllers/content/translation-memory.controller.js";
import {
  memoryListQuerySchema,
  memoryListResponseSchema,
  memorySavingsQuerySchema,
  memorySavingsResponseSchema,
} from "../../models/content/translation-memory.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The translation-memory reads (M61 T61.1, #451).
 *
 * Two GETs and deliberately nothing else: the memory is populated by
 * APPROVALS — a person correcting a machine field, or (T61.7) a review — and
 * an endpoint that wrote units directly would be a way to approve a thousand
 * translations nobody read. A wrong unit is fixed the way it was made: edit
 * the field again, and the new approval overwrites the old.
 *
 * Gated by `content.*.view` — the memory is content vocabulary, and the
 * savings figure is the economics of content translation; neither is more
 * sensitive than the entries the same operator can already read. Plain
 * authenticated reads, nothing metered: no path from here causes a provider
 * call.
 */
export default function adminTranslationMemoryRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_read = fastify.requirePermission("content.*.view", "content.*.view");

  fastify.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/",
    {
      onRequest: can_read,
      schema: {
        tags: ["admin-translation-memory"],
        "x-stability": "experimental",
        summary: "The approved translation units this organisation's memory holds",
        operationId: "listTranslationMemory",
        description:
          "The operator's own organisation's units, newest change first. A tenant's language " +
          "choices are its own data (AC 7): there is no parameter that reads another's.",
        security: [{ cookieAuth: [] }],
        querystring: memoryListQuerySchema,
        response: { 200: memoryListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getMemoryUnits,
  );

  fastify.get<{ Querystring: { days?: number } }>(
    "/savings",
    {
      onRequest: can_read,
      schema: {
        tags: ["admin-translation-memory"],
        "x-stability": "experimental",
        summary: "What the memory saved over a window, from the ledger",
        operationId: "getTranslationMemorySavings",
        description:
          "Derived from the ledger's MEMORY_HIT rows (D61.2) — each serve froze what it avoided " +
          "at that day's price, so the total is a record, not an estimate that moves with the " +
          "price list.",
        security: [{ cookieAuth: [] }],
        querystring: memorySavingsQuerySchema,
        response: { 200: memorySavingsResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getMemorySavings,
  );
}
