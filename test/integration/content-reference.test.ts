import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");

// T1.7 — reference integrity & resolution (e2e via app.inject).

describe("content references", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let landingId: string;
  let heroTypeId: string;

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
    landingId = landing.id;
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const related = await createContentField({
      key: "related",
      label: "Related",
      type: "REFERENCE",
      config: { refContentTypeKey: "landing" },
    });
    await attachField(landing.id, {
      fieldId: headline.id,
      sortOrder: 0,
      required: true,
      labelOverride: null,
      group: null,
    });
    await attachField(landing.id, {
      fieldId: related.id,
      sortOrder: 1,
      required: false,
      labelOverride: null,
      group: null,
    });

    // A BLOCK type whose GROUP holds nested references.
    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    heroTypeId = hero.id;
    const picks = await createContentField({
      key: "picks",
      label: "Picks",
      type: "GROUP",
      config: {
        subFields: [{ key: "ref", type: "REFERENCE", config: { refContentTypeKey: "landing" } }],
      },
    });
    await attachField(hero.id, {
      fieldId: picks.id,
      sortOrder: 0,
      required: false,
      labelOverride: null,
      group: null,
    });
  });

  const H = () => ({ cookie: adminCookie });
  const create = (payload: Record<string, unknown>) =>
    app
      .inject({ method: "POST", url: "/admin/entries", headers: H(), payload })
      .then((r) => r.json().entry);
  const incoming = (id: string) =>
    app
      .inject({ method: "GET", url: `/admin/entries/${id}/references/incoming`, headers: H() })
      .then((r) => r.json().references);

  it("syncs an edge on write, powers reverse lookup, and guards deletes", async () => {
    const a = await create({
      contentTypeId: landingId,
      title: "A",
      slug: "a",
      data: { headline: "a" },
    });
    const b = await create({
      contentTypeId: landingId,
      title: "B",
      slug: "b",
      data: { headline: "b", related: a.id },
    });

    const refs = await incoming(a.id);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ fromEntryId: b.id, fieldKey: "related" });

    // A is referenced → delete blocked.
    const blocked = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${a.id}`,
      headers: H(),
    });
    expect(blocked.statusCode).toBe(409);

    // Drop the reference from B → edge disappears.
    await app.inject({
      method: "PATCH",
      url: `/admin/entries/${b.id}`,
      headers: H(),
      payload: { data: { headline: "b" } },
    });
    expect(await incoming(a.id)).toHaveLength(0);

    // Now A deletes fine.
    expect(
      (await app.inject({ method: "DELETE", url: `/admin/entries/${a.id}`, headers: H() }))
        .statusCode,
    ).toBe(204);
  });

  it("blocks publishing while a referenced target is unpublished", async () => {
    const d = await create({
      contentTypeId: landingId,
      title: "D",
      slug: "d",
      data: { headline: "d" },
    });
    const e = await create({
      contentTypeId: landingId,
      title: "E",
      slug: "e",
      data: { headline: "e", related: d.id },
    });

    const tooEarly = await app.inject({
      method: "POST",
      url: `/admin/entries/${e.id}/publish`,
      headers: H(),
    });
    expect(tooEarly.statusCode).toBe(422);
    expect(tooEarly.json().error.details.fields.related).toMatch(/not published/i);

    // Publish the target first, then the referrer succeeds.
    await app.inject({ method: "POST", url: `/admin/entries/${d.id}/publish`, headers: H() });
    const ok = await app.inject({
      method: "POST",
      url: `/admin/entries/${e.id}/publish`,
      headers: H(),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().entry.status).toBe("PUBLISHED");
  });

  it("captures GROUP-nested references from a block", async () => {
    const page = await create({
      contentTypeId: landingId,
      title: "Page",
      slug: "page",
      data: { headline: "p" },
    });
    const target = await create({
      contentTypeId: landingId,
      title: "Target",
      slug: "target",
      data: { headline: "t" },
    });

    await app.inject({
      method: "POST",
      url: `/admin/entries/${page.id}/blocks`,
      headers: H(),
      payload: { blockTypeId: heroTypeId, data: { picks: [{ ref: target.id }] } },
    });

    const refs = await incoming(target.id);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ fromEntryId: page.id, fieldKey: "picks.ref" });

    // The block reference also guards the target's deletion.
    expect(
      (await app.inject({ method: "DELETE", url: `/admin/entries/${target.id}`, headers: H() }))
        .statusCode,
    ).toBe(409);
  });
});
