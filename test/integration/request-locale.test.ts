import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

// No-op the locale cache so the enabled set resolves live (en+fa default) with
// no cross-test Redis bleed — mirrors the feature-flags/nav-badge pattern.
vi.mock("../../src/lib/cache/locale-cache.js", () => ({
  getCachedLocaleConfig: vi.fn(async () => null),
  setCachedLocaleConfig: vi.fn(async () => {}),
  bustLocaleConfigCache: vi.fn(async () => {}),
  LOCALE_CONFIG_TTL_SECONDS: 60,
}));
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

/**
 * M27 T27.2 — request-locale negotiation + Content-Language / Vary. With no
 * locale settings seeded the reader defaults to en+fa enabled, en default.
 */
describe("request-locale negotiation", () => {
  let app: FastifyInstance;
  const cl = (res: Awaited<ReturnType<typeof app.inject>>) => res.headers["content-language"];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  it("?locale=fa wins; ?locale=de (not enabled) falls back to the default", async () => {
    expect(cl(await app.inject({ method: "GET", url: "/health/ready?locale=fa" }))).toBe("fa");
    expect(cl(await app.inject({ method: "GET", url: "/health/ready?locale=de" }))).toBe("en");
  });

  it("negotiates Accept-Language (q-values + regional base)", async () => {
    const fa = await app.inject({
      method: "GET",
      url: "/health/ready",
      headers: { "accept-language": "fa-IR,fa;q=0.9,en;q=0.5" },
    });
    expect(cl(fa)).toBe("fa");
    const none = await app.inject({
      method: "GET",
      url: "/health/ready",
      headers: { "accept-language": "de,fr" },
    });
    expect(cl(none)).toBe("en"); // none enabled → default
  });

  it("never 500s on garbage; a hostile ?locale is ignored", async () => {
    const junk = await app.inject({
      method: "GET",
      url: "/health/ready",
      headers: { "accept-language": ";;;q=x" },
    });
    expect(junk.statusCode).toBe(200);
    expect(cl(junk)).toBe("en");
    const xss = await app.inject({
      method: "GET",
      url: "/health/ready?locale=%3Cscript%3E",
    });
    expect(cl(xss)).toBe("en"); // not enabled → default, not reflected
  });

  it("query beats Accept-Language", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/health/ready?locale=en",
      headers: { "accept-language": "fa" },
    });
    expect(cl(res)).toBe("en");
  });

  it("falls back to the authed user's preferredLocale when no query/header", async () => {
    const user = await prisma.user.create({
      data: { email: "fa-user@x.com", locale: "fa", emailVerifiedAt: new Date() },
    });
    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: user.id })}` },
    });
    expect(res.statusCode).toBe(200);
    expect(cl(res)).toBe("fa");
  });

  it("stamps Content-Language + Vary on error responses too", async () => {
    const res = await app.inject({ method: "GET", url: "/no-such-route?locale=fa" });
    expect(res.statusCode).toBe(404);
    expect(cl(res)).toBe("fa");
    expect(String(res.headers["vary"] ?? "")).toMatch(/Accept-Language/i);
  });
});
