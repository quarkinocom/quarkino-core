import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");

/**
 * An access token in the `Authorization` header (M80 T80.1 AC3).
 *
 * `@fastify/jwt` is registered with a cookie name and without `onlyCookie`
 * (`src/plugins/auth.plugin.ts`), so it reads the header first and the cookie
 * second. Nothing documents that, the OpenAPI document declares `cookieAuth`
 * alone, and no test held it. This one does: T80.11 builds token sessions on
 * the answer, and a later `onlyCookie: true` would otherwise take it away
 * without a single failure.
 */
describe("GET /auth/me — an access token sent as Authorization: Bearer", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  const tokenOf = (cookie: string) => cookie.replace(/^access_token=/, "");

  it("is accepted with no cookie at all", async () => {
    const user = await asUser(app);

    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${tokenOf(user.cookie)}` },
    });

    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).toContain(user.id);
  });

  it("is refused when the token is not one this instance signed", async () => {
    const user = await asUser(app);
    const forged = `${tokenOf(user.cookie).split(".").slice(0, 2).join(".")}.AAAA`;

    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${forged}` },
    });

    expect(res.statusCode).toBe(401);
  });

  it("is refused beside a cookie, whichever of the two is good (M80 T80.11)", async () => {
    // Until T80.11 the header won and the cookie was ignored without a word.
    // Two credentials that may name two accounts is not a request to pick a
    // winner for: a session has one transport, and a request with both is told.
    const user = await asUser(app);
    const other = await asUser(app);

    for (const authorization of [
      "Bearer not-a-token",
      `Bearer ${tokenOf(user.cookie)}`,
      `Bearer ${tokenOf(other.cookie)}`,
    ]) {
      const res = await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { authorization, cookie: user.cookie },
      });
      expect(res.statusCode, authorization.slice(0, 20)).toBe(400);
      expect(res.json().error.key).toBe("auth.two_transports");
    }
  });

  it("a cookie that is not the session cookie beside a header is one credential, and is served", async () => {
    const user = await asUser(app);
    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${tokenOf(user.cookie)}`, cookie: "cart_token=abc" },
    });
    expect(res.statusCode).toBe(200);
  });
});
