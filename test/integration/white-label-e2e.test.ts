import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
vi.mock("../../src/lib/cache/feature-flags-cache.js", () => ({
  getCachedFeatureStates: async () => null,
  setCachedFeatureStates: async () => {},
  bustFeatureStatesCache: async () => {},
  FEATURE_FLAGS_TTL_SECONDS: 30,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("white-label end-to-end (M23 T23.7)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  async function superAdmin() {
    const u = await prisma.user.create({
      data: {
        email: `s-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, "super_admin");
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }
  const patch = (cookie: string, key: string, enabled: boolean) =>
    app.inject({
      method: "PATCH",
      url: `/admin/features/${key}`,
      headers: { cookie },
      payload: { enabled },
    });
  const configFeatures = async () =>
    (await app.inject({ method: "GET", url: "/config" })).json().features as string[];

  it("toggles a feature off from the panel → /config + routes reflect it → back on", async () => {
    const cookie = await superAdmin();

    // baseline: newsletter is a public feature, present in /config, and its route answers
    expect(await configFeatures()).toContain("newsletter");
    const before = await app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      payload: { email: "a@b.com", source: "FOOTER" },
    });
    expect(before.statusCode).not.toBe(404);

    // an officer disables it from the panel
    expect((await patch(cookie, "newsletter", false)).statusCode).toBe(200);

    // /config drops it and the public route 404s
    expect(await configFeatures()).not.toContain("newsletter");
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/newsletter/subscribe",
          payload: { email: "a@b.com", source: "FOOTER" },
        })
      ).statusCode,
    ).toBe(404);

    // dependency integrity holds: can't disable cart while checkout/coupons depend on it
    expect((await patch(cookie, "cart", false)).statusCode).toBe(409);

    // re-enable → restored everywhere
    expect((await patch(cookie, "newsletter", true)).statusCode).toBe(200);
    expect(await configFeatures()).toContain("newsletter");
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/newsletter/subscribe",
          payload: { email: "c@d.com", source: "FOOTER" },
        })
      ).statusCode,
    ).not.toBe(404);
  });
});
