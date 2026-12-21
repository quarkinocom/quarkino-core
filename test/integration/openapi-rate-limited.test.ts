process.env.RATE_LIMIT_MAX = "3";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { FastifyInstance } from "fastify";

/**
 * 429 is in the document for every operation that has a tier (#91).
 *
 * Every route is stamped with `x-rate-limit-tier`, so every one can be refused.
 * Only 47 of 898 said so, and none said `Retry-After`; a generated client then
 * types 851 operations as unable to answer it. The shared response is attached
 * to the finished document, so what a real 429 looks like is unchanged: the
 * second test sends a real one and holds it to the document.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { operationsOf } = await import("../../src/plugins/openapi-shared.js");

type Doc = {
  components: {
    schemas: Record<string, object>;
    responses: Record<
      string,
      { headers: Record<string, { schema: object }>; content: Record<string, { schema: object }> }
    >;
  };
  paths: Record<string, unknown>;
};

let app: FastifyInstance;
let document: Doc;

beforeAll(async () => {
  await resetDatabase();
  app = await buildApp();
  await app.ready();
  document = app.swagger() as unknown as Doc;
});
afterAll(async () => app?.close());

describe("the document's 429 (#91)", () => {
  it("🔴 #91: every operation that has a tier declares the one shared 429", () => {
    const operations = operationsOf(document as never);
    const tiered = operations.filter(({ operation }) => operation["x-rate-limit-tier"]);
    // The scan is not empty, and the tier is on (nearly) all of them: a walk
    // that matched nothing would pass for the wrong reason.
    expect(tiered.length).toBeGreaterThan(500);

    const missing = tiered
      .filter(({ operation }) => {
        const declared = (operation.responses as Record<string, { $ref?: string }>)["429"];
        return declared?.$ref !== "#/components/responses/RateLimited";
      })
      .map(({ method, path }) => `${method.toUpperCase()} ${path}`);
    expect(missing, "an operation with a tier and no shared 429").toEqual([]);
  });

  it("the shared response carries ErrorResponse and Retry-After", () => {
    const shared = document.components.responses.RateLimited!;
    expect(shared.content["application/json"]!.schema).toEqual({
      $ref: "#/components/schemas/ErrorResponse",
    });
    expect(shared.headers["Retry-After"]!.schema).toMatchObject({ type: "integer" });
  });

  it("a real 429 is what the document says: body and headers", async () => {
    let refused;
    for (let at = 0; at < 8 && !refused; at += 1) {
      const res = await app.inject({
        method: "GET",
        url: "/health",
        remoteAddress: "203.0.113.77",
      });
      if (res.statusCode === 429) refused = res;
    }
    expect(refused, "the limiter never refused").toBeDefined();
    expect(refused!.headers["content-type"]).toMatch(/application\/json/);

    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats.default(ajv);
    ajv.addSchema({ ...document.components.schemas.ErrorResponse, $id: "ErrorResponse" });
    const valid = ajv.validate("ErrorResponse", refused!.json());
    expect(valid, JSON.stringify(ajv.errors)).toBe(true);
    expect((refused!.json() as { error: { code: string } }).error.code).toBe("RATE_LIMITED");

    const retryAfter = refused!.headers["retry-after"];
    expect(
      Number.isInteger(Number(retryAfter)) && Number(retryAfter) >= 1,
      String(retryAfter),
    ).toBe(true);
  });
});
