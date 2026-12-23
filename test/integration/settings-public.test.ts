import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T4.9 — public GET /settings (curated; logos → /media; no secrets).

describe("public settings API", () => {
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
  });

  it("serves the address form both of its settings: how deep it asks, and whether it must end on a place", async () => {
    await prisma.setting.createMany({
      data: [
        {
          key: "address_division_depth",
          group: "general",
          label: "How precise a place an address asks for",
          type: "SELECT",
          value: "NEIGHBOURHOOD",
          isPublic: true,
        },
        {
          key: "address_division_required",
          group: "general",
          label: "An address must name its place",
          type: "BOOLEAN",
          value: true,
          isPublic: true,
        },
      ],
    });
    const res = await app.inject({ method: "GET", url: "/settings" });
    expect(res.statusCode).toBe(200);
    const { settings } = res.json();
    expect(settings.general.address_division_depth).toBe("NEIGHBOURHOOD");
    expect(settings.general.address_division_required).toBe(true);
  });

  it("returns only public settings, grouped, with logos as /media URLs", async () => {
    const asset = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: "media/logo.png",
        mimeType: "image/png",
        sizeBytes: 1,
        originalName: "logo.png",
        checksum: "logo",
      },
    });
    await prisma.setting.createMany({
      data: [
        {
          key: "site_title",
          group: "general",
          label: "Title",
          type: "TEXT",
          value: "Demo Site",
          isPublic: true,
        },
        {
          key: "logo",
          group: "branding",
          label: "Logo",
          type: "IMAGE",
          value: asset.id,
          isPublic: true,
        },
        // A published IMAGE key whose asset is gone. It has to be a REAL key:
        // since #810 the public read serves only what `PUBLIC_SETTING_KEYS`
        // names, so a made-up one would be absent for the wrong reason and the
        // "missing asset → null" assertion would never run.
        {
          key: "og_image",
          group: "branding",
          label: "OG image",
          type: "IMAGE",
          value: "gone",
          isPublic: true,
        },
        {
          key: "smtp_pass",
          group: "internal",
          label: "SMTP",
          type: "TEXT",
          value: "secret",
          isPublic: false,
        },
      ],
    });

    const res = await app.inject({ method: "GET", url: "/settings" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("max-age");

    const { settings } = res.json();
    expect(settings.general.site_title).toBe("Demo Site");
    expect(settings.branding.logo).toBe(`http://localhost:4000/media/${asset.id}/webp`);
    expect(settings.branding.og_image).toBeNull(); // missing asset → null
    // admin-only groups/fields never leak
    expect(settings.internal).toBeUndefined();
    expect(res.body).not.toContain("secret");
    expect(res.body).not.toContain(`"${asset.id}"`); // raw asset id never exposed
  });

  it("needs no auth and returns an empty object when nothing is public", async () => {
    const res = await app.inject({ method: "GET", url: "/settings" });
    expect(res.statusCode).toBe(200);
    expect(res.json().settings).toEqual({});
  });
});
