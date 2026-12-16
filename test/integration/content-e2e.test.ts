import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T1.10 — the milestone anchor: the whole content flow through HTTP only,
// admin authoring → public read.

describe("content engine — full flow (admin → public)", () => {
  let app: FastifyInstance;
  let cookie: string;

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
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  it("defines a type, attaches fields, authors + composes + publishes, and serves it publicly", async () => {
    const H = { cookie };
    const post = (url: string, payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url, headers: H, payload });

    // 1. Field pool.
    const headline = (
      await post("/admin/content-fields", { key: "headline", label: "Headline", type: "TEXT" })
    ).json().field;
    const heading = (
      await post("/admin/content-fields", { key: "heading", label: "Heading", type: "TEXT" })
    ).json().field;

    // 2. A routable COLLECTION type and a BLOCK type.
    const landing = (
      await post("/admin/content-types", {
        key: "landing",
        name: "Landing",
        kind: "COLLECTION",
        isRoutable: true,
      })
    ).json().contentType;
    const hero = (
      await post("/admin/content-types", { key: "hero", name: "Hero", kind: "BLOCK" })
    ).json().contentType;

    // 3. Attach fields to each type.
    await post(`/admin/content-types/${landing.id}/fields`, {
      fieldId: headline.id,
      required: true,
    });
    await post(`/admin/content-types/${hero.id}/fields`, { fieldId: heading.id, required: true });

    // 4. Author an entry (DRAFT) and compose a block.
    const entry = (
      await post("/admin/entries", {
        contentTypeId: landing.id,
        title: "Home",
        slug: "home",
        data: { headline: "Timeless luxury" },
      })
    ).json().entry;
    expect(entry.status).toBe("DRAFT");

    await post(`/admin/entries/${entry.id}/blocks`, {
      blockTypeId: hero.id,
      data: { heading: "The collection" },
    });

    // 5. Not public until published.
    expect((await app.inject({ method: "GET", url: "/content/landing/home" })).statusCode).toBe(
      404,
    );

    // 6. Publish.
    const published = await post(`/admin/entries/${entry.id}/publish`, {});
    expect(published.json().entry.status).toBe("PUBLISHED");

    // 7. Public read returns the full contract shape.
    const res = await app.inject({ method: "GET", url: "/content/landing/home" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      type: "landing",
      slug: "home",
      title: "Home",
      fields: { headline: "Timeless luxury" },
    });
    expect(body.blocks).toHaveLength(1);
    expect(body.blocks[0]).toMatchObject({ type: "hero", fields: { heading: "The collection" } });
  });
});
