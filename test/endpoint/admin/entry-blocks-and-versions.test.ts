import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

/**
 * Entry blocks, incoming references and version history (M30 T30.32, #601).
 *
 * The mechanism the whole file turns on: **a REFERENCE inside a block's data is
 * an edge on the PARENT entry.** `syncEntryReferences` walks the entry's own
 * fields and every block in its composition and replaces the edge set whole, on
 * every write. That one decision makes the incoming-reference list complete, the
 * delete guard correct, and both of them survive an unrelated edit — so the
 * scenarios assert those together rather than apart, because they are one
 * mechanism and testing them separately would suggest they could disagree.
 *
 * The counterpart: this bundle's block reorder is total and atomic, and
 * `PATCH /admin/content-types/{id}/fields/reorder` — the same operation on the
 * sibling join table — is neither (#843, filed from T30.30). The scenarios here
 * are the mirror image of that document's skips.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");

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

const unique = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const GARBAGE = { cookie: "access_token=not-a-real-token" };

async function otherCapabilityAdmin(): Promise<{ cookie: string }> {
  const admin = await asAdminWithCapability(app, ["media:manage"]);
  return { cookie: admin.cookie };
}

function addBlock(
  headers: Record<string, string | undefined>,
  entryId: string,
  payload: Record<string, unknown>,
) {
  return app.inject({ method: "POST", url: `/admin/entries/${entryId}/blocks`, headers, payload });
}
function patchBlock(
  headers: Record<string, string | undefined>,
  entryId: string,
  blockId: string,
  payload: Record<string, unknown>,
) {
  return app.inject({
    method: "PATCH",
    url: `/admin/entries/${entryId}/blocks/${blockId}`,
    headers,
    payload,
  });
}
function removeBlock(
  headers: Record<string, string | undefined>,
  entryId: string,
  blockId: string,
  query = "",
) {
  return app.inject({
    method: "DELETE",
    url: `/admin/entries/${entryId}/blocks/${blockId}${query}`,
    headers,
  });
}
function reorderBlocks(
  headers: Record<string, string | undefined>,
  entryId: string,
  payload: Record<string, unknown>,
) {
  return app.inject({
    method: "PATCH",
    url: `/admin/entries/${entryId}/blocks/reorder`,
    headers,
    payload,
  });
}
function incoming(headers: Record<string, string | undefined>, entryId: string) {
  return app.inject({
    method: "GET",
    url: `/admin/entries/${entryId}/references/incoming`,
    headers,
  });
}
function versions(headers: Record<string, string | undefined>, entryId: string, query = "") {
  return app.inject({ method: "GET", url: `/admin/entries/${entryId}/versions${query}`, headers });
}
function version(headers: Record<string, string | undefined>, entryId: string, versionId: string) {
  return app.inject({
    method: "GET",
    url: `/admin/entries/${entryId}/versions/${versionId}`,
    headers,
  });
}
function rollback(headers: Record<string, string | undefined>, entryId: string, versionId: string) {
  return app.inject({
    method: "POST",
    url: `/admin/entries/${entryId}/versions/${versionId}/rollback`,
    headers,
  });
}
function deleteEntry(headers: Record<string, string | undefined>, entryId: string) {
  return app.inject({ method: "DELETE", url: `/admin/entries/${entryId}`, headers });
}
function patchEntry(
  headers: Record<string, string | undefined>,
  entryId: string,
  payload: Record<string, unknown>,
) {
  return app.inject({ method: "PATCH", url: `/admin/entries/${entryId}`, headers, payload });
}

interface World {
  H: { cookie: string };
  typeKey: string;
  typeId: string;
  blockTypeId: string;
  /** A second BLOCK type carrying no REFERENCE. */
  plainBlockTypeId: string;
}

/**
 * A routable article type, a BLOCK type carrying a REFERENCE to it, and a plain
 * BLOCK type. The reference-bearing block is what makes this bundle interesting.
 */
async function world(cookie: string): Promise<World> {
  const H = { cookie };
  const typeKey = `art-${unique()}`;
  const typeId = (
    await app.inject({
      method: "POST",
      url: "/admin/content-types",
      headers: H,
      payload: { key: typeKey, name: "Article", kind: "COLLECTION", isRoutable: true },
    })
  ).json().contentType.id as string;

  const bodyField = (
    await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: H,
      payload: { key: "body_text", label: "Body", type: "TEXT" },
    })
  ).json().field.id as string;
  await app.inject({
    method: "POST",
    url: `/admin/content-types/${typeId}/fields`,
    headers: H,
    payload: { fieldId: bodyField },
  });

  const blockTypeId = (
    await app.inject({
      method: "POST",
      url: "/admin/content-types",
      headers: H,
      payload: { key: `promo-${unique()}`, name: "Promo", kind: "BLOCK" },
    })
  ).json().contentType.id as string;
  const refField = (
    await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: H,
      payload: {
        key: "target",
        label: "Target",
        type: "REFERENCE",
        config: { refContentTypeKey: typeKey },
      },
    })
  ).json().field.id as string;
  await app.inject({
    method: "POST",
    url: `/admin/content-types/${blockTypeId}/fields`,
    headers: H,
    payload: { fieldId: refField },
  });

  const plainBlockTypeId = (
    await app.inject({
      method: "POST",
      url: "/admin/content-types",
      headers: H,
      payload: { key: `note-${unique()}`, name: "Note", kind: "BLOCK" },
    })
  ).json().contentType.id as string;

  return { H, typeKey, typeId, blockTypeId, plainBlockTypeId };
}

async function makeEntry(w: World, title = "Entry"): Promise<{ id: string; slug: string }> {
  const slug = `e-${unique()}`;
  const res = await app.inject({
    method: "POST",
    url: "/admin/entries",
    headers: w.H,
    payload: { contentTypeId: w.typeId, title, slug, data: { body_text: "x" } },
  });
  expect(res.statusCode, `entry create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return { id: res.json().entry.id as string, slug };
}

/** The block rows of an entry as `(id, sortOrder)`, ascending. */
async function blockPositions(entryId: string) {
  return prisma.entryBlock.findMany({
    where: { parentEntryId: entryId },
    orderBy: { sortOrder: "asc" },
    select: { id: true, sortOrder: true },
  });
}

/**
 * Two organisations, an operator inside the second, and the content to work on
 * there: an entry type with an IMAGE field, a BLOCK type with one, and an entry
 * of the second organisation. Written straight to the tables, so the scope under
 * test is not the one that built the scene.
 */
async function imageWorld() {
  const root = await asAdmin(app);
  const orgB = await prisma.organization.create({ data: { key: `b${unique()}`, name: "B" } });
  const operator = await asOperatorIn(app, orgB, ["content:manage"]);
  const type = await prisma.contentType.create({
    data: { key: `img-${unique()}`, name: "Gallery page", kind: "COLLECTION" },
  });
  const blockType = await prisma.contentType.create({
    data: { key: `pic-${unique()}`, name: "Picture", kind: "BLOCK" },
  });
  for (const [host, key] of [
    [type.id, "hero"],
    [blockType.id, "pic"],
  ] as const) {
    const def = await prisma.contentFieldDefinition.create({
      data: { key, label: key, type: "IMAGE" },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: host, fieldId: def.id, sortOrder: 0 },
    });
  }
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      organizationId: orgB.id,
      title: "B page",
      slug: `b-${unique()}`,
      urlEncode: `bu-${unique()}`,
      data: {},
    },
  });
  return {
    root,
    orgB,
    H: operator.headers,
    type,
    blockType,
    entry,
    /** B's own file, and one that exists only in the root organisation's library. */
    ownAsset: await anAssetIn(orgB.id),
    rootAsset: await anAssetIn("org_root"),
  };
}

// ---------------------------------------------------------------------------

describe("POST /admin/entries/{id}/blocks — a block's references are the parent's", () => {
  it("S1/S2 appends two blocks in order", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");

    const first = await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    expect(first.statusCode).toBe(200);
    expect(first.json().entry.blocks).toHaveLength(1);

    const second = await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    expect(second.statusCode).toBe(200);
    expect((await blockPositions(host.id)).map((b) => b.sortOrder)).toEqual([0, 1]);
  });

  it("S3 makes the target visible to the reference list and to the delete guard, and it survives an unrelated edit", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    const target = await makeEntry(w, "Target");

    expect(
      (await addBlock(w.H, host.id, { blockTypeId: w.blockTypeId, data: { target: target.id } }))
        .statusCode,
    ).toBe(200);

    // One mechanism, three consequences — asserted together, because testing
    // them apart would suggest they could disagree.
    const list = await incoming(w.H, target.id);
    expect(list.statusCode).toBe(200);
    expect(list.json().references).toHaveLength(1);
    expect(list.json().references[0]).toMatchObject({ fromEntryId: host.id, fieldKey: "target" });

    expectError(await deleteEntry(w.H, target.id), 409, "CONFLICT");

    // The edge set is replaced from BOTH the entry's fields and its blocks on
    // every write, so an unrelated edit to the host does not quietly drop it.
    expect((await patchEntry(w.H, host.id, { data: { body_text: "y" } })).statusCode).toBe(200);
    expect((await incoming(w.H, target.id)).json().references).toHaveLength(1);
    expectError(await deleteEntry(w.H, target.id), 409, "CONFLICT");
  });

  it("S4/S5 refuses a type that is not a BLOCK, and one that does not exist", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");

    // `kind` is immutable after create, so this check is the only place the
    // distinction can be enforced.
    const wrongKind = await addBlock(w.H, host.id, { blockTypeId: w.typeId, data: {} });
    expect(wrongKind.statusCode).toBeGreaterThanOrEqual(400);
    expect(wrongKind.statusCode).toBeLessThan(500);

    const missing = await addBlock(w.H, host.id, { blockTypeId: MISSING, data: {} });
    expect(missing.statusCode).toBeGreaterThanOrEqual(400);
    expect(missing.statusCode).toBeLessThan(500);

    expect(await prisma.entryBlock.count({ where: { parentEntryId: host.id } })).toBe(0);
  });

  it("S7/S8 refuses a malformed body and a missing entry", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");

    expectValidationError(await addBlock(w.H, host.id, { data: {} }), "blockTypeId");
    expectValidationError(
      await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {}, nonsense: 1 }),
      "nonsense",
    );
    expectError(
      await addBlock(w.H, MISSING, { blockTypeId: w.plainBlockTypeId, data: {} }),
      404,
      "NOT_FOUND",
    );
    expect(await prisma.entryBlock.count()).toBe(0);
  });

  it("S9/S10 refuses the unauthenticated and unprivileged, adding nothing", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    const body = { blockTypeId: w.plainBlockTypeId, data: {} };

    expectError(await addBlock({}, host.id, body), 401);
    expectError(await addBlock(GARBAGE, host.id, body), 401);
    expectError(await addBlock(await otherCapabilityAdmin(), host.id, body), 403, "FORBIDDEN");

    expect(await prisma.entryBlock.count({ where: { parentEntryId: host.id } })).toBe(0);
  });

  it("🔴 F-051 — a block's file is checked against the entry's organisation, not the root's", async () => {
    const w = await imageWorld();

    // B's own asset is accepted on B's entry — it was refused when the check ran at the root.
    const ok = await addBlock(w.H, w.entry.id, {
      blockTypeId: w.blockType.id,
      data: { pic: w.ownAsset },
    });
    expect(ok.statusCode, ok.body.slice(0, 300)).toBe(200);
    expect(await blockPositions(w.entry.id)).toHaveLength(1);
    expect(
      (await prisma.entryBlock.findFirstOrThrow({ where: { parentEntryId: w.entry.id } })).data,
    ).toEqual({ pic: { assetId: w.ownAsset } });

    // A file that belongs only to the root's library is not B's to use, and nothing is written.
    const refused = await addBlock(w.H, w.entry.id, {
      blockTypeId: w.blockType.id,
      data: { pic: w.rootAsset },
    });
    expect(refused.statusCode, refused.body.slice(0, 300)).toBe(422);
    expect(await blockPositions(w.entry.id)).toHaveLength(1);
  });

  it("🔴 F-051 — a file only the root's library holds is refused on another organisation's entry", async () => {
    const w = await imageWorld();
    const refused = await addBlock(w.H, w.entry.id, {
      blockTypeId: w.blockType.id,
      data: { pic: w.rootAsset },
    });
    expect(refused.statusCode, refused.body.slice(0, 300)).toBe(422);
    expect(await blockPositions(w.entry.id)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/entries/{id}/blocks/{blockId} — an edit here changes what a delete elsewhere may do", () => {
  it("S1/S2 updates one block's data and leaves its sibling alone", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    const target = await makeEntry(w, "Target");

    const first = await addBlock(w.H, host.id, {
      blockTypeId: w.blockTypeId,
      data: { target: target.id },
    });
    const second = await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    const blocks = (second.json().entry.blocks ?? []) as { id: string }[];
    expect(blocks).toHaveLength(2);
    expect(first.statusCode).toBe(200);

    const [firstBlock, secondBlock] = await blockPositions(host.id);
    const res = await patchBlock(w.H, host.id, firstBlock!.id, { data: { target: null } });
    expect(res.statusCode).toBe(200);
    await expectPersisted("entryBlock", { id: firstBlock!.id }, { data: { target: null } });
    // The sibling is untouched.
    await expectPersisted("entryBlock", { id: secondBlock!.id }, { sortOrder: 1 });
  });

  it("S3 moves the edge in both directions when a reference is re-pointed", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    const first = await makeEntry(w, "First");
    const second = await makeEntry(w, "Second");

    await addBlock(w.H, host.id, { blockTypeId: w.blockTypeId, data: { target: first.id } });
    const [block] = await blockPositions(host.id);
    expectError(await deleteEntry(w.H, first.id), 409, "CONFLICT");

    expect(
      (await patchBlock(w.H, host.id, block!.id, { data: { target: second.id } })).statusCode,
    ).toBe(200);

    // BOTH directions. Asserting only the first would pass against an
    // implementation that adds edges and never removes them — the more likely
    // bug, and the one that slowly makes the whole catalogue undeletable.
    expectError(await deleteEntry(w.H, second.id), 409, "CONFLICT");
    expect((await incoming(w.H, first.id)).json().references).toHaveLength(0);
    expect((await deleteEntry(w.H, first.id)).statusCode).toBe(204);
  });

  it("S5/S6/S7 checks the id pair and refuses a malformed body", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    const other = await makeEntry(w, "Other");
    await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    const [block] = await blockPositions(host.id);

    // A plain "unknown id" 404 would pass against an implementation that
    // ignored the entry half of the path entirely.
    expectError(await patchBlock(w.H, other.id, block!.id, { data: {} }), 404, "NOT_FOUND");
    expectError(await patchBlock(w.H, host.id, MISSING, { data: {} }), 404, "NOT_FOUND");
    expectError(await patchBlock(w.H, MISSING, block!.id, { data: {} }), 404, "NOT_FOUND");
    // `data` is required on this body, so the unknown-property case has to
    // carry it — otherwise the 400 names the missing `data` instead.
    expectValidationError(await patchBlock(w.H, host.id, block!.id, {}), "data");
    expectValidationError(
      await patchBlock(w.H, host.id, block!.id, { data: {}, nonsense: 1 }),
      "nonsense",
    );
  });

  it("S8/S9 refuses the unauthenticated and unprivileged, leaving the block alone", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    const target = await makeEntry(w, "Target");
    expect(
      (await addBlock(w.H, host.id, { blockTypeId: w.blockTypeId, data: { target: target.id } }))
        .statusCode,
    ).toBe(200);
    const [block] = await blockPositions(host.id);
    const before = await prisma.entryBlock.findUniqueOrThrow({ where: { id: block!.id } });

    expectError(await patchBlock({}, host.id, block!.id, { data: { target: null } }), 401);
    expectError(await patchBlock(GARBAGE, host.id, block!.id, { data: { target: null } }), 401);
    expectError(
      await patchBlock(await otherCapabilityAdmin(), host.id, block!.id, { data: {} }),
      403,
      "FORBIDDEN",
    );

    expect(await prisma.entryBlock.findUniqueOrThrow({ where: { id: block!.id } })).toEqual(before);
  });

  it("🔴 F-051 — an edit may name the entry's own organisation's file and not the root's", async () => {
    const w = await imageWorld();
    const other = await anAssetIn(w.orgB.id);
    const placed = await addBlock(w.H, w.entry.id, {
      blockTypeId: w.blockType.id,
      data: { pic: w.ownAsset },
    });
    expect(placed.statusCode, placed.body.slice(0, 300)).toBe(200);
    const block = await prisma.entryBlock.findFirstOrThrow({
      where: { parentEntryId: w.entry.id },
    });

    const ok = await patchBlock(w.H, w.entry.id, block.id, { data: { pic: other } });
    expect(ok.statusCode, ok.body.slice(0, 300)).toBe(200);
    await expectPersisted("entryBlock", { id: block.id }, { data: { pic: { assetId: other } } });

    const refused = await patchBlock(w.H, w.entry.id, block.id, { data: { pic: w.rootAsset } });
    expect(refused.statusCode, refused.body.slice(0, 300)).toBe(422);
    await expectPersisted("entryBlock", { id: block.id }, { data: { pic: { assetId: other } } });
  });

  it("🔴 F-051 — an edit may not name a file only the root's library holds", async () => {
    const w = await imageWorld();
    const placed = await addBlock(w.H, w.entry.id, { blockTypeId: w.blockType.id, data: {} });
    expect(placed.statusCode, placed.body.slice(0, 300)).toBe(200);
    const block = await prisma.entryBlock.findFirstOrThrow({
      where: { parentEntryId: w.entry.id },
    });

    const refused = await patchBlock(w.H, w.entry.id, block.id, { data: { pic: w.rootAsset } });
    expect(refused.statusCode, refused.body.slice(0, 300)).toBe(422);
    await expectPersisted("entryBlock", { id: block.id }, { data: { pic: null } });
  });
});

// ---------------------------------------------------------------------------

describe("DELETE /admin/entries/{id}/blocks/{blockId} — removing a block releases its references", () => {
  it("S1/S2 removes one block and leaves the other", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    const [first, second] = await blockPositions(host.id);

    const res = await removeBlock(w.H, host.id, first!.id);
    expect(res.statusCode).toBe(200);
    expect(await prisma.entryBlock.count({ where: { id: first!.id } })).toBe(0);
    await expectPersisted("entryBlock", { id: second!.id }, {});
  });

  it("S3 frees the entry the block was the only reference to", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    const target = await makeEntry(w, "Target");
    await addBlock(w.H, host.id, { blockTypeId: w.blockTypeId, data: { target: target.id } });
    const [block] = await blockPositions(host.id);
    expectError(await deleteEntry(w.H, target.id), 409, "CONFLICT");

    expect((await removeBlock(w.H, host.id, block!.id)).statusCode).toBe(200);

    // The edge went with the block, so the target is deletable again.
    expect((await incoming(w.H, target.id)).json().references).toHaveLength(0);
    expect((await deleteEntry(w.H, target.id)).statusCode).toBe(204);
  });

  it("S6/S7 checks the id pair", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    const other = await makeEntry(w, "Other");
    await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    const [block] = await blockPositions(host.id);

    expectError(await removeBlock(w.H, other.id, block!.id), 404, "NOT_FOUND");
    expectError(await removeBlock(w.H, host.id, MISSING), 404, "NOT_FOUND");
    expectError(await removeBlock(w.H, MISSING, block!.id), 404, "NOT_FOUND");
    // The block survived all three refusals.
    await expectPersisted("entryBlock", { id: block!.id }, {});
  });

  it("S8/S9 refuses the unauthenticated and unprivileged, and the block survives", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    const [block] = await blockPositions(host.id);

    expectError(await removeBlock({}, host.id, block!.id), 401);
    expectError(await removeBlock(GARBAGE, host.id, block!.id), 401);
    expectError(await removeBlock(await otherCapabilityAdmin(), host.id, block!.id), 403);

    await expectPersisted("entryBlock", { id: block!.id }, {});
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/entries/{id}/blocks/reorder — the reorder that is total, unlike #843", () => {
  it("S1/S2 applies two complete permutations, contiguously", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    for (let i = 0; i < 3; i += 1) {
      await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    }
    const ids = (await blockPositions(host.id)).map((b) => b.id);

    const reversed = [...ids].reverse();
    expect((await reorderBlocks(w.H, host.id, { blockIds: reversed })).statusCode).toBe(200);
    expect(await blockPositions(host.id)).toEqual(
      reversed.map((id, sortOrder) => ({ id, sortOrder })),
    );

    const rotated = [ids[1]!, ids[2]!, ids[0]!];
    expect((await reorderBlocks(w.H, host.id, { blockIds: rotated })).statusCode).toBe(200);
    expect(await blockPositions(host.id)).toEqual(
      rotated.map((id, sortOrder) => ({ id, sortOrder })),
    );
  });

  it("S3/S4/S5/S6 refuses a subset, a foreign id, a duplicate and an empty list", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    const other = await makeEntry(w, "Other");
    await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    await addBlock(w.H, other.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    const ids = (await blockPositions(host.id)).map((b) => b.id);
    const foreign = (await blockPositions(other.id))[0]!.id;
    const before = await blockPositions(host.id);

    // Every one of these is a 200 on the content-type field reorder (#843).
    expectError(await reorderBlocks(w.H, host.id, { blockIds: [ids[0]!] }), 400);
    expectError(await reorderBlocks(w.H, host.id, { blockIds: [...ids, MISSING] }), 400);
    expectError(await reorderBlocks(w.H, host.id, { blockIds: [foreign, ...ids] }), 400);
    expectError(await reorderBlocks(w.H, host.id, { blockIds: [ids[0]!, ids[0]!] }), 400);
    expectError(await reorderBlocks(w.H, host.id, { blockIds: [] }), 400);

    // The set check runs before the transaction, so nothing half-applied.
    expect(await blockPositions(host.id)).toEqual(before);
  });

  it("S7/S8 refuses a malformed body and a missing entry", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");

    expectValidationError(await reorderBlocks(w.H, host.id, {}), "blockIds");
    expectValidationError(await reorderBlocks(w.H, host.id, { blockIds: "nope" }), "blockIds");
    expectValidationError(
      await reorderBlocks(w.H, host.id, { blockIds: [], nonsense: 1 }),
      "nonsense",
    );
    expectError(await reorderBlocks(w.H, MISSING, { blockIds: [] }), 404, "NOT_FOUND");
  });

  it("S9/S10 refuses the unauthenticated and unprivileged, leaving the order alone", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const host = await makeEntry(w, "Host");
    await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    await addBlock(w.H, host.id, { blockTypeId: w.plainBlockTypeId, data: {} });
    const before = await blockPositions(host.id);
    const reversed = before.map((b) => b.id).reverse();

    expectError(await reorderBlocks({}, host.id, { blockIds: reversed }), 401);
    expectError(await reorderBlocks(GARBAGE, host.id, { blockIds: reversed }), 401);
    expectError(
      await reorderBlocks(await otherCapabilityAdmin(), host.id, { blockIds: reversed }),
      403,
    );

    expect(await blockPositions(host.id)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/entries/{id}/references/incoming — the list that protects deletions", () => {
  it("S1/S2 answers empty for an unreferenced entry and names the referrer otherwise", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const lonely = await makeEntry(w, "Lonely");
    expect((await incoming(w.H, lonely.id)).json().references).toEqual([]);

    // A reference through the referrer's OWN relation field, rather than a block.
    const relField = (
      await app.inject({
        method: "POST",
        url: "/admin/content-fields",
        headers: w.H,
        payload: {
          key: "see_also",
          label: "See also",
          type: "REFERENCE",
          config: { refContentTypeKey: w.typeKey },
        },
      })
    ).json().field.id as string;
    await app.inject({
      method: "POST",
      url: `/admin/content-types/${w.typeId}/fields`,
      headers: w.H,
      payload: { fieldId: relField },
    });
    const referrer = await app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: w.H,
      payload: {
        contentTypeId: w.typeId,
        title: "Referrer",
        slug: `r-${unique()}`,
        data: { body_text: "x", see_also: lonely.id },
      },
    });
    expect(referrer.statusCode).toBe(201);

    const list = await incoming(w.H, lonely.id);
    expect(list.json().references).toHaveLength(1);
    expect(list.json().references[0]).toMatchObject({
      fromEntryId: referrer.json().entry.id,
      fromTitle: "Referrer",
      fieldKey: "see_also",
      fromStatus: "DRAFT",
    });
  });

  it("S5 answers 404 for an entry that does not exist, and [] for one with nothing (#866)", async () => {
    // It answered 200 with an empty list: "nothing references this", the most
    // reassuring answer to the most dangerous question, on the surface that
    // exists to make deletion safe. The enforcing guard is independent and was
    // always correct, so this misled the person rather than the delete.
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    expectError(await incoming(w.H, MISSING), 404, "NOT_FOUND");
    expectError(await incoming(w.H, "not-an-id-at-all"), 404, "NOT_FOUND");

    const gone = await makeEntry(w, "Gone");
    expect((await deleteEntry(w.H, gone.id)).statusCode).toBe(204);
    expectError(await incoming(w.H, gone.id), 404, "NOT_FOUND");

    // The other half, and the reason the repair is a parent resolution rather
    // than "404 when the list is empty": a real entry nothing points at still
    // answers 200 with an empty list, and the two cases stay distinguishable.
    const lonely = await makeEntry(w, "Unreferenced");
    const empty = await incoming(w.H, lonely.id);
    expect(empty.statusCode).toBe(200);
    expect(empty.json().references).toEqual([]);
  });

  it("S6/S7/S8 refuses the unauthenticated and unprivileged, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const entry = await makeEntry(w, "Entry");

    expectNoPii((await incoming(w.H, entry.id)).json());
    expectError(await incoming({}, entry.id), 401);
    expectError(await incoming(GARBAGE, entry.id), 401);
    expectError(await incoming(await otherCapabilityAdmin(), entry.id), 403);
    expectError(await incoming({ cookie: (await asUser(app)).cookie }, entry.id), 403);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/entries/{id}/versions — the event is what makes it usable", () => {
  it("S1/S2/S3 records the event of each write, newest first", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const entry = await makeEntry(w, "Entry");

    // A freshly created entry already has its creation version.
    expect((await versions(w.H, entry.id)).json().versions.length).toBeGreaterThan(0);

    expect((await patchEntry(w.H, entry.id, { data: { body_text: "second" } })).statusCode).toBe(
      200,
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/admin/entries/${entry.id}/publish`,
          headers: w.H,
        })
      ).statusCode,
    ).toBe(200);

    const res = await versions(w.H, entry.id);
    expect(res.statusCode).toBe(200);
    const rows = res.json().versions as { event: string; versionNumber: number; status: string }[];
    // A version log that recorded every write as SAVE would satisfy a count
    // assertion and be useless — "restore the version from before we published"
    // is a question about events.
    expect(rows[0]?.event).toBe("PUBLISH");
    expect(rows.map((r) => r.event)).toContain("SAVE");
    expect(rows[0]!.versionNumber).toBeGreaterThan(rows[rows.length - 1]!.versionNumber);
    expect(rows[0]).toHaveProperty("createdBy");
  });

  it("S6 the total describes the FILTERED history, not the whole of it (#900)", async () => {
    /*
     * 🔴 Not in any issue — found by #900's survey of every list/count pair.
     * `listEntryVersionsForAdmin` passed the list contract's resolved filter to
     * the page and paired it with an unfiltered `countVersions`, which is
     * #900's defect in a second surface. The repair is the same shape: the page
     * and its total come from one call, built from one `where`.
     *
     * Three numbers that must all differ, or the fixture cannot fail: twelve
     * versions in the history, four of them inside the date filter, two to a
     * page. A fixture where the filtered set fits on one page calls
     * `items.length` correct as well.
     */
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const entry = await makeEntry(w, "Entry");

    const seeded = await prisma.entryVersion.findFirstOrThrow({ where: { entryId: entry.id } });
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    let next = seeded.versionNumber;
    const write = async (createdAt: Date) =>
      prisma.entryVersion.create({
        data: {
          entryId: entry.id,
          versionNumber: ++next,
          title: seeded.title,
          slug: `${seeded.slug}-${next}`,
          locale: seeded.locale,
          status: seeded.status,
          data: seeded.data as Prisma.InputJsonValue,
          seo: seeded.seo as Prisma.InputJsonValue,
          event: "SAVE",
          createdAt,
        },
      });
    // The seeded creation version is recent, so three more make four inside the
    // filter, and eight old ones make twelve in the history.
    for (let i = 0; i < 8; i++) await write(old);
    for (let i = 0; i < 3; i++) await write(new Date());

    const today = new Date().toISOString().slice(0, 10);
    const body = (await versions(w.H, entry.id, `?createdFrom=${today}&pageSize=2`)).json();
    expect(body.versions, "the page is the page size").toHaveLength(2);
    expect(body.total, "a client paging on this walks off the end of the history").toBe(4);

    expect((await versions(w.H, entry.id)).json().total, "unfiltered still counts all").toBe(12);
  });

  it("S4/S5 answers 404 for a missing, malformed and soft-deleted entry (#866)", async () => {
    // It answered 200 `{"versions":[],"total":0,…}` to all three, while
    // declaring the 404 it could not produce.
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    expectError(await versions(w.H, MISSING), 404, "NOT_FOUND");
    expectError(await versions(w.H, "not-an-id-at-all"), 404, "NOT_FOUND");

    const gone = await makeEntry(w, "Gone");
    expect((await deleteEntry(w.H, gone.id)).statusCode).toBe(204);
    expectError(await versions(w.H, gone.id), 404, "NOT_FOUND");

    // A single version under an unreachable parent, too: `getEntryVersionForAdmin`
    // asserted only that the version belonged to the named entry, which is
    // satisfied by a pair the caller may not name.
    expectError(await version(w.H, MISSING, MISSING), 404, "NOT_FOUND");
  });

  it("S4b the whole family answers 404 for an id nobody can reach (#866)", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const gone = await makeEntry(w, "Gone");
    expect((await deleteEntry(w.H, gone.id)).statusCode).toBe(204);

    // 🔴 One assertion for the family, not eight. Seven agreed and two did not,
    // and the two were repaired by making them agree — so the pin that matters
    // is the one a LATER divergence fails, in either direction. Written as a
    // loop over the reads themselves rather than a majority sampled from them:
    // the earlier version of this test pinned two of the seven, which would
    // have stayed green while the other five drifted.
    //
    // `/rows` and `/prices` are in the list on purpose. Both can refuse for a
    // second reason — layout not enabled, no price list — and both resolve the
    // entry first, so an id nobody can reach is a 404 rather than the more
    // specific refusal. A 400 here would mean the order had been swapped.
    const reads = [
      "",
      "/effective",
      "/references/incoming",
      "/versions",
      `/versions/${MISSING}`,
      "/specs",
      "/translations",
      "/translation-coverage",
      `/translate/${MISSING}`,
      "/rows",
      "/prices",
    ];
    for (const path of reads) {
      for (const id of [MISSING, "not-an-id-at-all", gone.id]) {
        const res = await app.inject({
          method: "GET",
          url: `/admin/entries/${id}${path}`,
          headers: w.H,
        });
        expect(
          res.statusCode,
          `GET /admin/entries/{id}${path} answered ${res.statusCode} for an entry nobody can ` +
            `reach. Every read in this family resolves its parent first (#866).`,
        ).toBe(404);
      }
    }
  });

  it("S7/S8/S9 refuses the unauthenticated and unprivileged, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const entry = await makeEntry(w, "Entry");

    expectNoPii((await versions(w.H, entry.id)).json());
    expectError(await versions({}, entry.id), 401);
    expectError(await versions(GARBAGE, entry.id), 401);
    expectError(await versions(await otherCapabilityAdmin(), entry.id), 403);
    expectError(await versions({ cookie: (await asUser(app)).cookie }, entry.id), 403);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/entries/{id}/versions/{versionId} — the list says what happened, this says what it was", () => {
  it("S1/S2/S3 returns the snapshot, not the entry's current values", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const entry = await makeEntry(w, "Entry");
    await patchEntry(w.H, entry.id, { data: { body_text: "second" } });

    const rows = (await versions(w.H, entry.id)).json().versions as { id: string }[];
    const oldest = rows[rows.length - 1]!;
    const newest = rows[0]!;

    const old = await version(w.H, entry.id, oldest.id);
    expect(old.statusCode).toBe(200);
    // The entry now says "second"; the first version must still say "x".
    expect(old.json().version.data).toEqual({ body_text: "x" });
    expect(old.json().version).toHaveProperty("event");
    expect(old.json().version).toHaveProperty("versionNumber");

    expect((await version(w.H, entry.id, newest.id)).json().version.data).toEqual({
      body_text: "second",
    });
  });

  it("S4/S5 checks the id pair and answers 404 otherwise", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const mine = await makeEntry(w, "Mine");
    const other = await makeEntry(w, "Other");
    const versionId = ((await versions(w.H, mine.id)).json().versions as { id: string }[])[0]!.id;

    // A version of another entry must not be served under this entry's URL.
    expectError(await version(w.H, other.id, versionId), 404, "NOT_FOUND");
    expectError(await version(w.H, mine.id, MISSING), 404, "NOT_FOUND");
    expectError(await version(w.H, MISSING, versionId), 404, "NOT_FOUND");
  });

  it("S6/S7/S8 refuses the unauthenticated and unprivileged, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const entry = await makeEntry(w, "Entry");
    const versionId = ((await versions(w.H, entry.id)).json().versions as { id: string }[])[0]!.id;

    expectNoPii((await version(w.H, entry.id, versionId)).json());
    expectError(await version({}, entry.id, versionId), 401);
    expectError(await version(GARBAGE, entry.id, versionId), 401);
    expectError(await version(await otherCapabilityAdmin(), entry.id, versionId), 403);
  });

  it("🔴 F-048 — a past version withholds the fields the caller may not read", async () => {
    const root = await asAdmin(app);
    const editor = await asAdminWithCapability(app, ["content:manage"]);
    const type = await prisma.contentType.create({
      data: { key: `ver-${unique()}`, name: "Versioned", kind: "COLLECTION" },
    });
    for (const [index, [key, readPermission]] of [
      ["note", null],
      ["margin", "orders.view"],
    ].entries()) {
      const def = await prisma.contentFieldDefinition.create({
        data: { key: key!, label: key!, type: index === 0 ? "TEXT" : "NUMBER" },
      });
      await prisma.contentTypeField.create({
        data: { contentTypeId: type.id, fieldId: def.id, sortOrder: index, readPermission },
      });
    }
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Old",
        slug: `v-${unique()}`,
        urlEncode: `vu-${unique()}`,
        data: { note: "kept", margin: 4200 },
      },
    });
    const past = await prisma.entryVersion.create({
      data: {
        entryId: entry.id,
        versionNumber: 1,
        event: "SAVE",
        title: "Old",
        slug: entry.slug,
        locale: "en",
        status: "DRAFT",
        data: { note: "kept", margin: 4200 },
      },
    });

    const seen = await version({ cookie: editor.cookie }, entry.id, past.id);
    expect(seen.statusCode, seen.body.slice(0, 300)).toBe(200);
    // Absent, not nulled: an old value of a field is the same secret as its current one.
    expect(seen.json().version.data).toEqual({ note: "kept" });
    expect(seen.body).not.toContain("4200");

    // Whoever holds the permission still reads the whole snapshot.
    const full = await version({ cookie: root.cookie }, entry.id, past.id);
    expect(full.json().version.data).toEqual({ note: "kept", margin: 4200 });
  });
});

// ---------------------------------------------------------------------------

describe("POST /admin/entries/{id}/versions/{versionId}/rollback — going back is a move forward", () => {
  it("S1/S2 restores the values as a DRAFT and appends a ROLLBACK version", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const entry = await makeEntry(w, "Entry");
    await patchEntry(w.H, entry.id, { data: { body_text: "second" } });
    await app.inject({ method: "POST", url: `/admin/entries/${entry.id}/publish`, headers: w.H });

    const before = (await versions(w.H, entry.id)).json().versions as { id: string }[];
    const oldest = before[before.length - 1]!;

    const res = await rollback(w.H, entry.id, oldest.id);
    expect(res.statusCode).toBe(200);
    // Restoring old values onto a live page without a human pressing publish
    // would be a publication decision taken by an undo button.
    await expectPersisted(
      "entry",
      { id: entry.id },
      {
        data: { body_text: "x" },
        status: "DRAFT",
      },
    );

    const after = (await versions(w.H, entry.id)).json().versions as { event: string }[];
    // History is extended, never rewritten — the intuitive implementation
    // truncates to the restored point and loses the evidence.
    expect(after.length).toBe(before.length + 1);
    expect(after[0]?.event).toBe("ROLLBACK");
  });

  it("S3 rolling back to the newest version still appends one", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const entry = await makeEntry(w, "Entry");
    await patchEntry(w.H, entry.id, { data: { body_text: "second" } });

    const before = (await versions(w.H, entry.id)).json().versions as { id: string }[];
    expect((await rollback(w.H, entry.id, before[0]!.id)).statusCode).toBe(200);

    await expectPersisted("entry", { id: entry.id }, { data: { body_text: "second" } });
    expect(((await versions(w.H, entry.id)).json().versions as unknown[]).length).toBe(
      before.length + 1,
    );
  });

  it("S4 re-syncs the reference edges from the restored snapshot", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const target = await makeEntry(w, "Target");
    const relField = (
      await app.inject({
        method: "POST",
        url: "/admin/content-fields",
        headers: w.H,
        payload: {
          key: "see_also",
          label: "See also",
          type: "REFERENCE",
          config: { refContentTypeKey: w.typeKey },
        },
      })
    ).json().field.id as string;
    await app.inject({
      method: "POST",
      url: `/admin/content-types/${w.typeId}/fields`,
      headers: w.H,
      payload: { fieldId: relField },
    });

    const referrer = await app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: w.H,
      payload: {
        contentTypeId: w.typeId,
        title: "Referrer",
        slug: `r-${unique()}`,
        data: { body_text: "x", see_also: target.id },
      },
    });
    expect(referrer.statusCode).toBe(201);
    const referrerId = referrer.json().entry.id as string;
    expect((await incoming(w.H, target.id)).json().references).toHaveLength(1);

    // Drop the reference, then roll back to the version that had it.
    const withRef = ((await versions(w.H, referrerId)).json().versions as { id: string }[])[0]!;
    expect(
      (await patchEntry(w.H, referrerId, { data: { body_text: "x", see_also: null } })).statusCode,
    ).toBe(200);
    expect((await incoming(w.H, target.id)).json().references).toHaveLength(0);

    expect((await rollback(w.H, referrerId, withRef.id)).statusCode).toBe(200);
    // A rollback that restored values without reconciling the edges would leave
    // the delete guard describing an entry that no longer exists.
    expect((await incoming(w.H, target.id)).json().references).toHaveLength(1);
    expectError(await deleteEntry(w.H, target.id), 409, "CONFLICT");
  });

  it("S5/S6 refuses a version of another entry and a missing one", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const mine = await makeEntry(w, "Mine");
    const other = await makeEntry(w, "Other");
    const versionId = ((await versions(w.H, mine.id)).json().versions as { id: string }[])[0]!.id;

    expectError(await rollback(w.H, other.id, versionId), 404, "NOT_FOUND");
    expectError(await rollback(w.H, mine.id, MISSING), 404, "NOT_FOUND");
    expectError(await rollback(w.H, MISSING, versionId), 404, "NOT_FOUND");
  });

  it("S7/S8 refuses the unauthenticated and unprivileged, changing neither entry nor history", async () => {
    const { cookie } = await asAdmin(app);
    const w = await world(cookie);
    const entry = await makeEntry(w, "Entry");
    await patchEntry(w.H, entry.id, { data: { body_text: "second" } });
    const before = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    const historyBefore = await prisma.entryVersion.count({ where: { entryId: entry.id } });
    const oldest = ((await versions(w.H, entry.id)).json().versions as { id: string }[]).at(-1)!;

    expectError(await rollback({}, entry.id, oldest.id), 401);
    expectError(await rollback(GARBAGE, entry.id, oldest.id), 401);
    expectError(await rollback(await otherCapabilityAdmin(), entry.id, oldest.id), 403);

    expect(await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).toEqual(before);
    expect(await prisma.entryVersion.count({ where: { entryId: entry.id } })).toBe(historyBefore);
  });

  it("🔴 F-051 — a snapshot's file is checked against the entry's organisation, not the root's", async () => {
    const w = await imageWorld();
    const snapshot = (n: number, data: Record<string, unknown>) =>
      prisma.entryVersion.create({
        data: {
          entryId: w.entry.id,
          versionNumber: n,
          event: "SAVE",
          title: "B page",
          slug: w.entry.slug,
          locale: "en",
          status: "DRAFT",
          data: data as Prisma.InputJsonObject,
        },
      });
    const own = await snapshot(1, { hero: w.ownAsset });
    const foreign = await snapshot(2, { hero: w.rootAsset });

    // B's own file restores; this was a 422 while the check ran at the root.
    const ok = await rollback(w.H, w.entry.id, own.id);
    expect(ok.statusCode, ok.body.slice(0, 300)).toBe(200);
    await expectPersisted("entry", { id: w.entry.id }, { data: { hero: { assetId: w.ownAsset } } });

    // A snapshot naming a file only the root holds is refused, and the entry stays as it was.
    const refused = await rollback(w.H, w.entry.id, foreign.id);
    expect(refused.statusCode, refused.body.slice(0, 300)).toBe(422);
    await expectPersisted("entry", { id: w.entry.id }, { data: { hero: { assetId: w.ownAsset } } });
  });

  it("🔴 F-051 — a snapshot naming a file only the root's library holds is not restored", async () => {
    const w = await imageWorld();
    const foreign = await prisma.entryVersion.create({
      data: {
        entryId: w.entry.id,
        versionNumber: 1,
        event: "SAVE",
        title: "B page",
        slug: w.entry.slug,
        locale: "en",
        status: "DRAFT",
        data: { hero: w.rootAsset },
      },
    });
    const refused = await rollback(w.H, w.entry.id, foreign.id);
    expect(refused.statusCode, refused.body.slice(0, 300)).toBe(422);
    await expectPersisted("entry", { id: w.entry.id }, { data: {} });
  });
});
