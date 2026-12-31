import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingType } from "../../src/generated/prisma/enums.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T8.3 — site-wide Organization + WebSite JSON-LD from settings.

describe("site JSON-LD (T8.3)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const setting = (key: string, group: string, type: SettingType, value: unknown) =>
    prisma.setting.create({ data: { key, group, label: key, type, value: value as never } });

  it("builds Organization + WebSite from settings (logo resolved, social as sameAs)", async () => {
    const logo = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: "media/logo.png",
        mimeType: "image/png",
        sizeBytes: 10,
        originalName: "logo.png",
        checksum: "logo-sum",
        variants: { webp: { key: "media/logo/webp.webp", url: "raw", width: 200, height: 200 } },
      },
    });
    await Promise.all([
      setting("site_title", "general", "TEXT", "Quarkino Demo"),
      setting("legal_name", "legal", "TEXT", "Demo Company SRL"),
      setting("tagline", "general", "TEXT", "Authenticated luxury."),
      setting("logo", "branding", "IMAGE", logo.id),
      setting("contact_email", "contact", "EMAIL", "concierge@example.com"),
      setting("instagram_url", "social", "URL", "https://instagram.com/example"),
    ]);

    const res = await app.inject({ method: "GET", url: "/seo/site" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("max-age");

    const [org, website] = res.json().jsonLd;
    expect(org).toMatchObject({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Quarkino Demo",
      legalName: "Demo Company SRL",
      url: "http://localhost:3000",
      logo: expect.stringContaining(`http://localhost:4000/media/${logo.id}`),
      sameAs: ["https://instagram.com/example"],
    });
    expect(org.contactPoint[0]).toMatchObject({
      "@type": "ContactPoint",
      email: "concierge@example.com",
    });

    expect(website).toMatchObject({
      "@type": "WebSite",
      name: "Quarkino Demo",
      url: "http://localhost:3000",
      description: "Authenticated luxury.",
    });
    expect(website.potentialAction["@type"]).toBe("SearchAction");
  });

  it("omits missing optional fields rather than null-filling them", async () => {
    // No settings at all — falls back to a name, omits logo/sameAs/contactPoint.
    const [org, website] = (await app.inject({ method: "GET", url: "/seo/site" })).json().jsonLd;
    expect(org.name).toBeTruthy();
    expect(org).not.toHaveProperty("logo");
    expect(org).not.toHaveProperty("sameAs");
    expect(org).not.toHaveProperty("contactPoint");
    expect(org).not.toHaveProperty("legalName");
    expect(website).not.toHaveProperty("description");
  });

  it("is tokenless", async () => {
    const res = await app.inject({ method: "GET", url: "/seo/site" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["set-cookie"]).toBeUndefined();
  });
});
