import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../src/app.js");
const { VERIFY_EMAIL_OUTCOMES } =
  await import("../../src/services/auth/email-verification.service.js");

/**
 * GET /auth/verify-email/{token} — F-579: the published description names every
 * status the redirect can carry, so a client building the landing page reads
 * them all from the contract.
 */
describe("GET /auth/verify-email/{token} — F-579: the published statuses are the service's", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  it("🔴 F-579: the description lists every outcome the link can end in", () => {
    const spec = app.swagger() as {
      paths: Record<string, { get?: { description?: string } }>;
    };
    const description = spec.paths["/auth/verify-email/{token}"]?.get?.description ?? "";
    const listed = /status=([a-z|]+)/.exec(description)?.[1]?.split("|") ?? [];
    expect([...listed].sort()).toEqual([...VERIFY_EMAIL_OUTCOMES].sort());
  });
});
