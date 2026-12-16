import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/cache/feature-flags-cache.js", () => ({
  getCachedFeatureStates: async () => null,
  setCachedFeatureStates: async () => {},
  bustFeatureStatesCache: async () => {},
  FEATURE_FLAGS_TTL_SECONDS: 30,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("public config bootstrap GET /config (M23 T23.5)", () => {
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

  const setFlag = (key: string, enabled: boolean) =>
    prisma.featureFlag.upsert({ where: { key }, update: { enabled }, create: { key, enabled } });

  async function brandingSettings() {
    await prisma.setting.createMany({
      data: [
        {
          key: "site_title",
          group: "general",
          label: "Site title",
          type: "TEXT",
          value: "Second Site",
          isPublic: true,
        },
        {
          key: "primary_color",
          group: "branding",
          label: "Primary",
          type: "TEXT",
          value: "#0f172a",
          isPublic: true,
        },
        {
          key: "text_direction",
          group: "branding",
          label: "Dir",
          type: "SELECT",
          value: "rtl",
          isPublic: true,
        },
        // a private setting that must NOT leak into /config
        {
          key: "smtp_password",
          group: "system",
          label: "SMTP",
          type: "TEXT",
          value: "secret",
          isPublic: false,
        },
      ],
    });
  }

  it("returns enabled public features + branding theme + curated settings (no leakage)", async () => {
    await brandingSettings();
    const res = await app.inject({ method: "GET", url: "/config" });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    // features: enabled + public; cases is public+on by default
    expect(body.features).toContain("cases");
    expect(body.features).toContain("content");

    // branding theme is composed from the public settings
    expect(body.branding).toMatchObject({
      siteTitle: "Second Site",
      primaryColor: "#0f172a",
      textDirection: "rtl",
    });

    // a private setting never appears anywhere in the payload
    expect(JSON.stringify(body)).not.toContain("smtp_password");
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  it("drops a disabled public feature from the config feature list", async () => {
    const before = await app.inject({ method: "GET", url: "/config" });
    expect(before.json().features).toContain("newsletter");
    await setFlag("newsletter", false);
    const after = await app.inject({ method: "GET", url: "/config" });
    expect(after.json().features).not.toContain("newsletter");
  });

  it("is unauthenticated and ETag-cacheable (304 on revalidation)", async () => {
    const res = await app.inject({ method: "GET", url: "/config" });
    expect(res.statusCode).toBe(200);
    const etag = res.headers.etag as string;
    expect(etag).toBeTruthy();
    const revalidate = await app.inject({
      method: "GET",
      url: "/config",
      headers: { "if-none-match": etag },
    });
    expect(revalidate.statusCode).toBe(304);
  });
});
