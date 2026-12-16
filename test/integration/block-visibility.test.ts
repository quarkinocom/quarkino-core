import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { createContentType, attachField, updateContentType } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { getContentPage } = await import("../../src/services/content/content-page.service.js");
const { getPublishedEntry } = await import("../../src/services/content/content-read.service.js");
const { nextBlockBoundary } =
  await import("../../src/repositories/content/entry-block.repository.js");

/**
 * Blocks that can be gated and scheduled (M63 T63.3, #475).
 *
 * Everything here is evaluated ON READ. D63.1: no worker, no swept flag — the
 * only swept state in this area stays `Entry.status`, and a schedule expressed
 * as a stored boolean is a schedule that is wrong between the moment it is due
 * and the moment the worker next runs.
 */
describe("block visibility and scheduling (T63.3)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let entryId: string;
  let heroTypeId: string;
  let sectionTypeId: string;

  const PAST = new Date(Date.now() - 86_400_000);
  const FUTURE = new Date(Date.now() + 86_400_000);

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    vi.clearAllMocks();

    const admin = await prisma.user.create({ data: { email: "a@example.test", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
    });
    await updateContentType(landing.id, {
      config: { layout: { enabled: true } },
      isRoutable: true,
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: landing.id,
        title: "Home",
        slug: "home",
        urlEncode: "home",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: PAST,
        data: {},
      },
    });
    entryId = entry.id;

    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    const section = await createContentType({ key: "section", name: "Section", kind: "BLOCK" });
    await updateContentType(section.id, {
      config: { layout: { enabled: false, container: true } },
    });
    heroTypeId = hero.id;
    sectionTypeId = section.id;
    for (const type of [hero, section]) {
      await attachField(type.id, {
        fieldId: headline.id,
        sortOrder: 0,
        required: false,
        labelOverride: null,
        group: null,
      });
    }
  });

  const H = () => ({ cookie });

  async function addBlock(payload: Record<string, unknown>) {
    const res = await app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/blocks`,
      headers: H(),
      payload: { blockTypeId: heroTypeId, data: { headline: "x" }, ...payload },
    });
    return res;
  }

  /** What the public read actually returns — the flat list of block ids. */
  async function publicBlockIds(): Promise<string[]> {
    const entry = await getPublishedEntry("landing", "home", "en", "", "", null, null);
    return entry.blocks.map((b) => b.id);
  }

  it("a block with neither bound is present — adoption is invisible (AC 3)", async () => {
    const res = await addBlock({});
    expect(res.statusCode).toBe(200);
    const id = res.json().entry.blocks.at(-1).id;
    expect(await publicBlockIds()).toEqual([id]);
  });

  it("a block due in the future is absent until then (AC 1)", async () => {
    const id = (await addBlock({ visibleFrom: FUTURE.toISOString() }))
      .json()
      .entry.blocks.at(-1).id;
    expect(await publicBlockIds()).not.toContain(id);

    // Evaluated on read: moving the bound into the past is enough, with no
    // worker and nothing swept (D63.1).
    await prisma.entryBlock.update({ where: { id }, data: { visibleFrom: PAST } });
    expect(await publicBlockIds()).toContain(id);
  });

  it("a block whose window has closed is absent (AC 2)", async () => {
    const id = (await addBlock({ visibleUntil: PAST.toISOString() })).json().entry.blocks.at(-1).id;
    expect(await publicBlockIds()).not.toContain(id);
  });

  it("refuses a window that closes before it opens", async () => {
    const res = await addBlock({
      visibleFrom: FUTURE.toISOString(),
      visibleUntil: PAST.toISOString(),
    });
    // A backwards window is a block nobody will ever see. Somebody's mistake
    // rather than somebody's intent, and it is cheaper to say so than to store.
    expect(res.statusCode).toBe(400);
  });

  it("🔒 a gated block is not in the payload at all (AC 4, AC 5)", async () => {
    const open = (await addBlock({ data: { headline: "public" } })).json().entry.blocks.at(-1).id;
    const gated = (
      await addBlock({ data: { headline: "secret" }, requiresEntitlement: "content.read" })
    )
      .json()
      .entry.blocks.at(-1).id;

    const entry = await getPublishedEntry("landing", "home", "en", "", "", null, null);
    const ids = entry.blocks.map((b) => b.id);
    expect(ids).toEqual([open]);
    expect(ids).not.toContain(gated);

    // A gate that ships the payload is not a gate. Asserted over the whole
    // serialised page rather than over the block list, because the failure this
    // is really about is the block reaching the client somewhere else — inside
    // `layout`, inside a resolved reference, inside the SEO description.
    const page = await getContentPage("landing", "home", { locale: "en" }, "", "", null);
    const serialised = JSON.stringify(page);
    expect(serialised).not.toContain("secret");
    expect(serialised).not.toContain(gated);
  });

  it("leaves no hole where a hidden block was (AC 4)", async () => {
    await addBlock({ data: { headline: "first" } });
    await addBlock({ data: { headline: "hidden" }, visibleFrom: FUTURE.toISOString() });
    await addBlock({ data: { headline: "third" } });

    const page = await getContentPage("landing", "home", { locale: "en" }, "", "", null);
    // Two blocks, in two rows, each coherent. Not three rows with an empty one,
    // and not a column holding an id nobody may resolve.
    const rows = page.layout ?? [];
    const laid = rows.flatMap((row) => row.columns.flatMap((column) => column.blocks));
    expect(laid.map((b) => b.fields.headline)).toEqual(["first", "third"]);
    for (const column of rows.flatMap((row) => row.columns)) {
      for (const block of column.blocks) expect(block.id).toBeTruthy();
    }
  });

  it("🔴 hiding a container hides its children (AC 8)", async () => {
    // The row lives inside the container block, so a container the reader may
    // not see takes its rows with it — by construction rather than by a second
    // rule, because `assembleLayout` attaches nested rows to the block that
    // holds them and drops any block it was not given.
    const rowRes = await app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/rows`,
      headers: H(),
      payload: { shape: "12" },
    });
    const columnId = rowRes.json().row.columns[0].id;
    const container = (
      await app.inject({
        method: "POST",
        url: `/admin/entries/${entryId}/blocks`,
        headers: H(),
        payload: { blockTypeId: sectionTypeId, data: { headline: "wrapper" }, columnId },
      })
    )
      .json()
      .entry.blocks.at(-1).id;

    const nested = await app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/rows`,
      headers: H(),
      payload: { shape: "12", parentBlockId: container },
    });
    const childColumn = nested.json().row.columns[0].id;
    await app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/blocks`,
      headers: H(),
      payload: { blockTypeId: heroTypeId, data: { headline: "child" }, columnId: childColumn },
    });

    await prisma.entryBlock.update({ where: { id: container }, data: { visibleFrom: FUTURE } });
    const page = await getContentPage("landing", "home", { locale: "en" }, "", "", null);
    expect(JSON.stringify(page)).not.toContain("wrapper");
    expect(JSON.stringify(page)).not.toContain("child");
  });

  it("an editor sees the block they scheduled, with its state (AC 7)", async () => {
    const res = await addBlock({
      visibleFrom: FUTURE.toISOString(),
      requiresEntitlement: "content.read",
    });
    const block = res.json().entry.blocks.at(-1);
    // The public path hides; the admin path reports. An editor who cannot see
    // the block they scheduled cannot edit it.
    expect(block.requiresEntitlement).toBe("content.read");
    expect(new Date(block.visibleFrom).toISOString()).toBe(FUTURE.toISOString());
    expect(block.visibleUntil).toBeNull();
  });

  it("a PATCH that does not mention a bound leaves it alone", async () => {
    const id = (await addBlock({ visibleUntil: FUTURE.toISOString() }))
      .json()
      .entry.blocks.at(-1).id;
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}/blocks/${id}`,
      headers: H(),
      payload: { data: { headline: "edited" } },
    });
    const block = res.json().entry.blocks.find((b: { id: string }) => b.id === id);
    // Omitted is not the same as null. A save that silently unscheduled a block
    // because the form did not send the field is the worst of the three
    // possible behaviours, and the one a spread would produce.
    expect(block.visibleUntil).not.toBeNull();

    const cleared = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entryId}/blocks/${id}`,
      headers: H(),
      payload: { data: { headline: "edited" }, visibleUntil: null },
    });
    expect(
      cleared.json().entry.blocks.find((b: { id: string }) => b.id === id).visibleUntil,
    ).toBeNull();
  });

  it("🔴 the cached page cannot outlive a block's due moment (AC 9)", async () => {
    const soon = new Date(Date.now() + 60_000);
    await addBlock({ data: { headline: "later" }, visibleFrom: soon.toISOString() });

    // The boundary the cache write is capped by — read off the block rows,
    // because the assembled payload no longer contains the hidden block and so
    // does not contain the moment it is due.
    const boundary = await nextBlockBoundary(entryId, new Date());
    expect(boundary?.toISOString()).toBe(soon.toISOString());

    await getContentPage("landing", "home", { locale: "en" }, "", "", null);
    const keys = [...fakeRedis.store.keys()].filter((k) => k.startsWith("page:v1:"));
    expect(keys).toHaveLength(1);
    const ttl = fakeRedis.ttls?.get(keys[0]!);
    // Everything works in a test with no cache, which is why this AC exists.
    // The page is cached for at most the time until the block is due — not for
    // the hour the default allows, which would round the schedule up to a TTL.
    expect(ttl).toBeDefined();
    expect(ttl!).toBeLessThanOrEqual(60);
    expect(ttl!).toBeGreaterThan(0);
  });

  it("a page with nothing scheduled keeps the ordinary TTL", async () => {
    await addBlock({ data: { headline: "plain" } });
    expect(await nextBlockBoundary(entryId, new Date())).toBeNull();
    await getContentPage("landing", "home", { locale: "en" }, "", "", null);
    const keys = [...fakeRedis.store.keys()].filter((k) => k.startsWith("page:v1:"));
    const ttl = fakeRedis.ttls?.get(keys[0]!);
    expect(ttl).toBe(3600);
  });
});
