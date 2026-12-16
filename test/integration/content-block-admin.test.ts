import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntry } = await import("../../src/repositories/content/entry.repository.js");

// T1.6 — landing/page block composition (e2e via app.inject).

describe("admin content-entry blocks", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let entryId: string;
  let heroTypeId: string;
  let landingTypeId: string;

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
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
    });
    landingTypeId = landing.id;
    const entry = await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: landing.id,
      title: "Home",
      slug: "home",
      urlEncode: "home",
      data: {},
    });
    entryId = entry.id;

    // A BLOCK type "hero": required headline + a repeatable GROUP of slides.
    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    heroTypeId = hero.id;
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const slides = await createContentField({
      key: "slides",
      label: "Slides",
      type: "GROUP",
      config: { subFields: [{ key: "caption", type: "TEXT", required: true }] },
    });
    await attachField(hero.id, {
      fieldId: headline.id,
      sortOrder: 0,
      required: true,
      labelOverride: null,
      group: null,
    });
    await attachField(hero.id, {
      fieldId: slides.id,
      sortOrder: 1,
      required: false,
      labelOverride: null,
      group: null,
    });
  });

  const H = () => ({ cookie: adminCookie });
  const addBlock = (payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: `/admin/entries/${entryId}/blocks`, headers: H(), payload });

  it("adds a block (with GROUP data) and returns the entry composition", async () => {
    const res = await addBlock({
      blockTypeId: heroTypeId,
      data: { headline: "Timeless", slides: [{ caption: "One" }, { caption: "Two" }] },
    });
    expect(res.statusCode).toBe(200);
    const blocks = res.json().entry.blocks;
    expect(blocks).toHaveLength(1);
    expect(blocks[0].data).toEqual({
      headline: "Timeless",
      slides: [{ caption: "One" }, { caption: "Two" }],
    });
  });

  it("rejects a blockTypeId that is not a BLOCK type (400)", async () => {
    const res = await addBlock({ blockTypeId: landingTypeId, data: { headline: "x" } });
    expect(res.statusCode).toBe(400);
  });

  it("validates block data (422 with a scoped GROUP error)", async () => {
    expect(
      (await addBlock({ blockTypeId: heroTypeId, data: {} })).json().error.details.fields.headline,
    ).toMatch(/required/i);
    const bad = await addBlock({
      blockTypeId: heroTypeId,
      data: { headline: "h", slides: [{ caption: "" }] },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.details.fields["slides[0].caption"]).toMatch(/required/i);
  });

  it("updates a block's data", async () => {
    const blockId = (await addBlock({ blockTypeId: heroTypeId, data: { headline: "Old" } })).json()
      .entry.blocks[0].id;

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}/blocks/${blockId}`,
      headers: H(),
      payload: { data: { headline: "New" } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().entry.blocks[0].data.headline).toBe("New");
  });

  it("reorders blocks, rejecting a mismatched id set (400)", async () => {
    const b0 = (await addBlock({ blockTypeId: heroTypeId, data: { headline: "0" } })).json().entry
      .blocks[0].id;
    await addBlock({ blockTypeId: heroTypeId, data: { headline: "1" } });
    const blocks = (await addBlock({ blockTypeId: heroTypeId, data: { headline: "2" } })).json()
      .entry.blocks;
    const [, b1, b2] = blocks.map((b: { id: string }) => b.id);

    const reordered = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}/blocks/reorder`,
      headers: H(),
      payload: { blockIds: [b2, b0, b1] },
    });
    expect(
      reordered.json().entry.blocks.map((b: { data: { headline: string } }) => b.data.headline),
    ).toEqual(["2", "0", "1"]);

    const bad = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}/blocks/reorder`,
      headers: H(),
      payload: { blockIds: [b0, b1] },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("removes a block, and 404s for a block that isn't on the entry", async () => {
    const blockId = (await addBlock({ blockTypeId: heroTypeId, data: { headline: "x" } })).json()
      .entry.blocks[0].id;

    const removed = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entryId}/blocks/${blockId}`,
      headers: H(),
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().entry.blocks).toHaveLength(0);

    const missing = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${entryId}/blocks/nope`,
      headers: H(),
    });
    expect(missing.statusCode).toBe(404);
  });
});
