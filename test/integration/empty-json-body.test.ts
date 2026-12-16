import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");

describe("empty application/json body tolerance", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("accepts a request with Content-Type: application/json and no body", async () => {
    // Reproduces the frontend case: a no-body request (logout/DELETE) that still
    // sets the JSON content-type. Previously this returned 400 "Body cannot be
    // empty when content-type is set to 'application/json'".
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/logout",
      headers: { "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("still rejects a malformed (non-empty) JSON body with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/logout",
      headers: { "content-type": "application/json" },
      payload: "{ not valid json ",
    });
    expect(res.statusCode).toBe(400);
  });
});
