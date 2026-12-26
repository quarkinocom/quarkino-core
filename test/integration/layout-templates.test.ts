import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { createContentType, attachField, updateContentType } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntry } = await import("../../src/repositories/content/entry.repository.js");
const { layoutPresets } = await import("../../src/services/content/layout/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");

/**
 * Layout templates (M46 T46.2a, T46.2b, T46.2c).
 *
 * The assertion the whole design turns on is AC2 — edit the template, and a
 * page already built from it is unchanged. A live-linked implementation would
 * fail exactly that one and pass everything else, which is why it is the test
 * worth reading first.
 */
describe("layout templates", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let entryId: string;
  let landingTypeId: string;
  let articleTypeId: string;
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
    await updateContentType(landing.id, { config: { layout: { enabled: true } } });
    landingTypeId = landing.id;
    const article = await createContentType({
      key: "article",
      name: "Article",
      kind: "COLLECTION",
    });
    await updateContentType(article.id, { config: { layout: { enabled: true } } });
    articleTypeId = article.id;

    entryId = (
      await createEntry({
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: landing.id,
        title: "Home",
        slug: "home",
        urlEncode: "home",
        data: {},
      })
    ).id;

    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    heroTypeId = hero.id;
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    await attachField(hero.id, {
      fieldId: headline.id,
      sortOrder: 0,
      required: true,
      labelOverride: null,
      group: null,
    });
  });

  const H = () => ({ cookie: adminCookie });
  const createTemplate = (payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/admin/layout-templates", headers: H(), payload });
  const apply = (payload: Record<string, unknown>, id = entryId) =>
    app.inject({ method: "POST", url: `/admin/entries/${id}/layout/apply`, headers: H(), payload });
  const rows = async (id = entryId) =>
    (await app.inject({ method: "GET", url: `/admin/entries/${id}/rows`, headers: H() })).json()
      .rows;
  const addRow = (shape: string) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/rows`,
      headers: H(),
      payload: { shape },
    });

  /** A two-row template with one hero block carrying default data. */
  async function twoRowTemplate(): Promise<string> {
    const res = await createTemplate({
      key: "marketing",
      name: "Marketing",
      contentTypeId: landingTypeId,
      rows: [
        {
          shape: "12",
          columns: [{ blocks: [{ blockTypeId: heroTypeId, data: { headline: "Hi" } }] }],
        },
        { shape: "6-6" },
      ],
    });
    expect(res.statusCode).toBe(201);
    return res.json().template.id;
  }

  it("🔴 #349: appending past 50 rows is refused as the 51st row is, and nothing is added", async () => {
    const templateId = await twoRowTemplate();
    await prisma.entryRow.createMany({
      data: Array.from({ length: 49 }, (_, sortOrder) => ({
        parentEntryId: entryId,
        shape: "12",
        sortOrder,
      })),
    });
    const over = await apply({ templateId, mode: "append" });
    expect(over.statusCode, over.body).toBe(400);
    expect(over.json().error.key).toBe("layout.too_many_rows");
    expect(await prisma.entryRow.count({ where: { parentEntryId: entryId } })).toBe(49);

    // Two rows fit once there are 48, and a replace counts only its own.
    const last = await prisma.entryRow.findFirstOrThrow({ where: { sortOrder: 48 } });
    await prisma.entryRow.delete({ where: { id: last.id } });
    expect((await apply({ templateId, mode: "append" })).statusCode).toBe(200);
    expect((await apply({ templateId, mode: "replace" })).statusCode).toBe(200);
  });

  it("AC1: applies a template to an empty entry, structure and default data", async () => {
    const templateId = await twoRowTemplate();
    const res = await apply({ templateId });
    expect(res.statusCode).toBe(200);
    // No `mode` was needed: there was nothing to destroy (AC10).
    expect(res.json().applied).toMatchObject({ mode: "empty", rowsCreated: 2, blocksCreated: 1 });

    const applied = await rows();
    expect(applied.map((r: { shape: string }) => r.shape)).toEqual(["12", "6-6"]);
    const blockId = applied[0].columns[0].blockIds[0];
    const block = await prisma.entryBlock.findUniqueOrThrow({ where: { id: blockId } });
    expect(block.data).toEqual({ headline: "Hi" });
  });

  it("AC2: editing the template afterwards leaves pages built from it unchanged", async () => {
    const templateId = await twoRowTemplate();
    await apply({ templateId });
    const before = await rows();

    // Rename it, repoint it, and delete it outright. A live-linked template
    // would restructure the published page on any of the three.
    await app.inject({
      method: "PATCH",
      url: `/admin/layout-templates/${templateId}`,
      headers: H(),
      payload: { name: "Renamed", contentTypeId: articleTypeId },
    });
    await prisma.layoutTemplateRow.deleteMany({ where: { templateId } });
    await app.inject({
      method: "DELETE",
      url: `/admin/layout-templates/${templateId}`,
      headers: H(),
    });

    expect(await rows()).toEqual(before);
  });

  it("AC7: applying over an existing composition with no mode is REFUSED, naming what is in the way", async () => {
    const templateId = await twoRowTemplate();
    await addRow("12");
    const before = await rows();

    const res = await apply({ templateId });
    expect(res.statusCode).toBe(400);
    // Never a silent append: the refusal says how many rows are there.
    expect(res.json().error.message).toMatch(/1/);
    expect(await rows()).toEqual(before);
  });

  it("AC8: mode=append leaves the existing composition where it was", async () => {
    const templateId = await twoRowTemplate();
    await addRow("3-3-3-3");
    const existing = await rows();

    const res = await apply({ templateId, mode: "append" });
    expect(res.statusCode).toBe(200);
    expect(res.json().applied.mode).toBe("append");

    const after = await rows();
    expect(after.map((r: { shape: string }) => r.shape)).toEqual(["3-3-3-3", "12", "6-6"]);
    // Not moved and not renumbered.
    expect(after[0].id).toBe(existing[0].id);
    expect(after[0].sortOrder).toBe(existing[0].sortOrder);
  });

  it("AC9: mode=replace discards the composition and audits what was destroyed", async () => {
    const templateId = await twoRowTemplate();
    const row = (await addRow("12")).json().row;
    await app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/blocks`,
      headers: H(),
      payload: {
        blockTypeId: heroTypeId,
        data: { headline: "Doomed" },
        columnId: row.columns[0].id,
      },
    });

    const res = await apply({ templateId, mode: "replace" });
    expect(res.statusCode).toBe(200);
    expect(res.json().applied).toMatchObject({
      mode: "replace",
      replacedRows: 1,
      replacedBlocks: 1,
    });
    expect((await rows()).map((r: { shape: string }) => r.shape)).toEqual(["12", "6-6"]);

    // The audit row carries WHAT was destroyed, in the `media.force_deleted`
    // shape — "somebody applied a template" does not say a page was thrown away.
    const audit = await prisma.auditLog.findFirst({ where: { action: "layout.replaced" } });
    expect(audit).not.toBeNull();
    expect(audit!.metadata).toMatchObject({ discardedRows: 1, discardedBlocks: 1 });
  });

  it("AC4: a template whose default data is invalid for its block type is refused at SAVE", async () => {
    // `headline` is required. Finding out on APPLY would mean the person who
    // discovers the mistake is not the person who made it.
    const res = await createTemplate({
      key: "broken",
      name: "Broken",
      rows: [{ shape: "12", columns: [{ blocks: [{ blockTypeId: heroTypeId, data: {} }] }] }],
    });
    expect(res.statusCode).toBe(422);
    expect(await prisma.layoutTemplate.count({ where: { key: "broken" } })).toBe(0);
  });

  it("AC5: a template is refused on a content type it does not apply to", async () => {
    const templateId = await twoRowTemplate(); // bound to `landing`
    const other = await createEntry({
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: articleTypeId,
      title: "Post",
      slug: "post",
      urlEncode: "post",
      data: {},
    });
    const res = await apply({ templateId }, other.id);
    expect(res.statusCode).toBe(400);
    expect(await rows(other.id)).toHaveLength(0);
  });

  describe("capture (T46.2b)", () => {
    async function pageWithContent(): Promise<void> {
      const row = (await addRow("6-6")).json().row;
      await app.inject({
        method: "POST",
        url: `/admin/entries/${entryId}/blocks`,
        headers: H(),
        payload: {
          blockTypeId: heroTypeId,
          data: { headline: "Real copy" },
          columnId: row.columns[0].id,
        },
      });
      await addRow("4-4-4");
    }

    const capture = (payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/admin/layout-templates/capture",
        headers: H(),
        payload: { entryId, ...payload },
      });

    it("AC1: captures structure only by default — a template is a shape, not somebody's page", async () => {
      await pageWithContent();
      const res = await capture({ key: "captured", name: "Captured" });
      expect(res.statusCode).toBe(201);
      const template = res.json().template;
      expect(template.rows.map((r: { shape: string }) => r.shape)).toEqual(["6-6", "4-4-4"]);
      expect(template.rows[0].columns[0].blocks[0].blockTypeId).toBe(heroTypeId);
      expect(template.rows[0].columns[0].blocks[0].data).toBeNull();
    });

    it("AC2 WITHDRAWN (#976): a capture never carries the data, asked for or not", async () => {
      // AC 2 of this bundle asked for `includeData`. AC 4 of the same bundle
      // said "a template is a shape, and copying a real page's words into a
      // reusable artefact is rarely what the editor meant". A LayoutTemplate is
      // instance-wide, so only one of those can be true of it: an editor
      // ticking the flag published their page's words to every other tenant.
      // AC 4 is the one that survives, and the flag is gone.
      await pageWithContent();
      const refused = await capture({ key: "with-data", name: "With data", includeData: true });
      expect(refused.statusCode).toBe(400);
      const res = await capture({ key: "shape-only", name: "Shape only" });
      expect(res.statusCode).toBe(201);
      expect(res.json().template.rows[0].columns[0].blocks[0].data).toBeNull();
    });

    it("AC3/AC4: a captured template round-trips, and the source page is untouched", async () => {
      await pageWithContent();
      const source = await rows();
      const captured = (await capture({ key: "round-trip", name: "Round trip" })).json().template;

      const target = await createEntry({
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: landingTypeId,
        title: "Second",
        slug: "second",
        urlEncode: "second",
        data: {},
      });
      const res = await apply({ templateId: captured.id }, target.id);
      expect(res.statusCode).toBe(200);

      const rebuilt = await rows(target.id);
      expect(rebuilt.map((r: { shape: string }) => r.shape)).toEqual(
        source.map((r: { shape: string }) => r.shape),
      );
      expect(
        rebuilt.map((r: { columns: { width: number }[] }) => r.columns.map((c) => c.width)),
      ).toEqual(source.map((r: { columns: { width: number }[] }) => r.columns.map((c) => c.width)));
      // The source is byte-identical — capture reads, it does not move.
      expect(await rows()).toEqual(source);
    });
  });

  describe("seeded presets (T46.2c)", () => {
    it("AC1: a fresh instance has presets, and each applies to a valid composition", async () => {
      await syncReference(layoutPresets);
      const seeded = await prisma.layoutTemplate.findMany({ where: { isSeeded: true } });
      expect(seeded.length).toBeGreaterThan(0);

      for (const template of seeded) {
        const target = await createEntry({
          organizationId: ROOT_ORGANIZATION_ID,
          contentTypeId: landingTypeId,
          title: template.key,
          slug: `p-${template.key}`,
          urlEncode: `p-${template.key}`,
          data: {},
        });
        const res = await apply({ templateId: template.id }, target.id);
        expect(res.statusCode, `preset ${template.key} must apply`).toBe(200);
        expect((await rows(target.id)).length).toBeGreaterThan(0);
      }
    });

    it("AC2: re-seeding does not overwrite a preset the owner edited", async () => {
      await syncReference(layoutPresets);
      const preset = await prisma.layoutTemplate.findFirstOrThrow({ where: { isSeeded: true } });
      await app.inject({
        method: "PATCH",
        url: `/admin/layout-templates/${preset.id}`,
        headers: H(),
        payload: { name: "The owner's name for it" },
      });

      await syncReference(layoutPresets);
      const after = await prisma.layoutTemplate.findUniqueOrThrow({ where: { id: preset.id } });
      expect(after.name).toBe("The owner's name for it");
    });

    it("AC3: re-seeding does not resurrect a preset the owner deleted", async () => {
      await syncReference(layoutPresets);
      const preset = await prisma.layoutTemplate.findFirstOrThrow({ where: { isSeeded: true } });
      await app.inject({
        method: "DELETE",
        url: `/admin/layout-templates/${preset.id}`,
        headers: H(),
      });

      await syncReference(layoutPresets);
      // The soft delete is the tombstone: existence is checked INCLUDING
      // deleted rows, so a decision the owner made stays made.
      const live = await prisma.layoutTemplate.count({
        where: { key: preset.key, deletedAt: null },
      });
      expect(live).toBe(0);
      expect(await prisma.layoutTemplate.count({ where: { key: preset.key } })).toBe(1);
    });
  });
});
