import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { asAdmin, asAdminWithout, type Actor } from "../../helpers/actors.js";
import { expectError, expectNoPii, expectValidationError } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";

/**
 * The structure a composed page has, endpoint by endpoint (M30 T30.79, #648).
 *
 * Eight endpoints, and what they guard is different from the entries bundle
 * next door: that one is about publication state, this is about whether a page
 * can be made to render badly. A row takes a SHAPE from a closed list of eight
 * and its columns are derived, so an unresolvable row has no code path rather
 * than being refused — which means most of the interesting failures here are
 * about what happens to somebody's blocks when the structure under them moves.
 *
 * Seven integration files already own this surface, and every one of the
 * bundle's seven acceptance criteria has a named test in them. They are
 * referenced from the scenario documents and deliberately NOT restated here;
 * two tests of one rule disagree the day the rule changes. What this file adds
 * is the wire contract — the status classes, the error envelopes, and the
 * round-trip after each refusal:
 *
 *   layout-rows.test.ts       shape derivation, the 5-7 refusal, the styling
 *                             property, the reshape naming its block count, the
 *                             delete needing confirmation, the opt-in refusal
 *   layout-rearrange.test.ts  the eight-block reorder in one transaction, the
 *                             single history batch, the injected mid-transaction
 *                             failure, both concurrency scenarios
 *   layout-row-copy.test.ts   nine criteria including both directions of the
 *                             cross-actor refusal
 *   layout-nesting.test.ts    parentBlockId, the depth cap, container types
 *   layout-templates.test.ts  apply/append/replace, capture, seeded presets
 *   layout-payload.test.ts    the composed payload and the untouched flat type
 *
 * Two defects came out of it, both filed and neither repaired:
 *
 *   #966  an editor in one organisation can read, add to, reshape, reorder and
 *         DELETE another organisation's page layout by entry id. Six of the
 *         seven routes here; the copy route is correct, in the same file.
 *   #968  the rearrangement wrapper caught by position, so the specific refusal
 *         for a malformed version was replaced by the generic one — and a
 *         server fault inside the transaction was reported as a 400.
 *         **Closed**: both sentinels are typed and anything else is re-thrown.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

let app: FastifyInstance;
let editor: Actor;
/** An admin holding every capability except the one this surface needs. */
let outsider: Actor;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  editor = await asAdmin(app, ["content:manage"]);
  outsider = await asAdminWithout(app, "content:manage");
});

const uid = () => Math.random().toString(36).slice(2, 10);

type Body = Record<string, unknown>;
function call(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  opts: { payload?: Body; cookie?: string | undefined; headers?: Record<string, string> } = {},
): Promise<LightMyRequestResponse> {
  const cookie = "cookie" in opts ? opts.cookie : editor.cookie;
  return app.inject({
    method,
    url,
    headers: { ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
    ...(opts.payload ? { payload: opts.payload } : {}),
  });
}

/** A content type that has turned layout on, and one published entry of it. */
async function laidOutEntry(organizationId?: string) {
  const type = await prisma.contentType.create({
    data: {
      key: `t${uid()}`,
      name: "Landing",
      kind: "COLLECTION",
      config: { layout: { enabled: true } },
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      ...(organizationId ? { organizationId } : {}),
      title: "Home",
      slug: `s${uid()}`,
      urlEncode: `u${uid()}`,
      status: "PUBLISHED",
      data: {},
    },
  });
  return { type, entry, id: entry.id };
}

/** A content type that never turned layout on — the opt-in's losing side. */
async function flatEntry() {
  const type = await prisma.contentType.create({
    data: { key: `f${uid()}`, name: "Article", kind: "COLLECTION" },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Post",
      slug: `p${uid()}`,
      urlEncode: `q${uid()}`,
      data: {},
    },
  });
  return entry;
}

/** A BLOCK-kind type with one optional text field, for filling columns. */
async function blockType() {
  const type = await prisma.contentType.create({
    data: { key: `b${uid()}`, name: "Hero", kind: "BLOCK" },
  });
  return type.id;
}

/** The row-create envelope is `{ row: … }` — read through it, never off the top. */
const rowOf = (res: LightMyRequestResponse) => (res.json() as { row: LayoutRow }).row;

interface LayoutColumn {
  id: string;
  width: number;
  sortOrder: number;
  blockIds: string[];
}
interface LayoutRow {
  id: string;
  shape: string;
  sortOrder: number;
  depth: number;
  parentBlockId: string | null;
  columns: LayoutColumn[];
}

const addRow = (entryId: string, shape: string) =>
  call("POST", `/admin/entries/${entryId}/rows`, { payload: { shape } });
const listRows = (entryId: string) => call("GET", `/admin/entries/${entryId}/rows`);
const layoutOf = async (entryId: string) =>
  (await listRows(entryId)).json() as { rows: LayoutRow[]; version: string };

/** Place a block into a named column. Returns its id. */
async function addBlock(entryId: string, blockTypeId: string, columnId?: string) {
  const res = await call("POST", `/admin/entries/${entryId}/blocks`, {
    payload: { blockTypeId, data: {}, ...(columnId ? { columnId } : {}) },
  });
  expect(res.statusCode, `block create failed: ${res.body.slice(0, 200)}`).toBeLessThan(300);
  const blocks = (res.json() as { entry: { blocks: { id: string }[] } }).entry.blocks;
  return blocks[blocks.length - 1]!.id;
}

/**
 * An editor of a DIFFERENT tenant, and a page belonging to another one.
 *
 * The actor is a plain organisation member with no root standing, so no
 * cross-organisation scenario below can be answered with "a root operator may".
 */
async function strangerAndTheirTarget() {
  const alphaKey = `alpha${uid()}`;
  const alpha = await prisma.organization.create({ data: { key: alphaKey, name: "Alpha" } });
  const beta = await prisma.organization.create({ data: { key: `beta${uid()}`, name: "Beta" } });
  const role = await prisma.role.create({ data: { key: `r${uid()}`, name: "R", level: 30 } });
  await prisma.roleCapability.create({ data: { roleId: role.id, capability: "content:manage" } });
  const user = await prisma.user.create({ data: { email: `x-${uid()}@x.test`, role: "ADMIN" } });
  await prisma.membership.create({
    data: { userId: user.id, organizationId: alpha.id, status: "ACTIVE", roleId: role.id },
  });
  await invalidateUser(user.id);

  // Seeded through Prisma rather than through the API, deliberately: seeding
  // beta's row as this file's own editor would go through the very reach these
  // scenarios assert is refused, so the fixture would stop working the day the
  // defect is fixed and the failure would look like a regression.
  const target = await laidOutEntry(beta.id);
  const row = await prisma.entryRow.create({
    data: {
      parentEntryId: target.id,
      shape: "6-6",
      sortOrder: 0,
      depth: 0,
      columns: {
        create: [
          { width: 6, sortOrder: 0 },
          { width: 6, sortOrder: 1 },
        ],
      },
    },
    include: { columns: true },
  });
  return {
    headers: {
      cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
      "x-organization": alphaKey,
    },
    target,
    row,
  };
}

describe("GET /admin/entries/{id}/rows — the composition and the version it is read at", () => {
  it("returns both rows with their derived columns and widths", async () => {
    const { id } = await laidOutEntry();
    await addRow(id, "8-4");
    await addRow(id, "3-3-3-3");

    const res = await listRows(id);
    expect(res.statusCode).toBe(200);
    const { rows } = res.json() as { rows: LayoutRow[] };
    expect(rows.map((r) => r.shape)).toEqual(["8-4", "3-3-3-3"]);
    expect(rows[0]!.columns.map((c) => c.width)).toEqual([8, 4]);
    expect(rows[1]!.columns.map((c) => c.width)).toEqual([3, 3, 3, 3]);
  });

  it("returns an empty composition rather than a 404 when nothing has been built", async () => {
    const { id } = await laidOutEntry();
    const body = await layoutOf(id);
    expect(body.rows).toEqual([]);
    expect(typeof body.version).toBe("string");
  });

  it("hands out a version a reorder actually accepts", async () => {
    // The version is half of the write path, not a decoration: every
    // rearrangement presents it back and `claimVersion` matches it in a
    // conditional UPDATE. Asserting it is a string proves nothing; using it does.
    const { id } = await laidOutEntry();
    const a = rowOf(await addRow(id, "12"));
    const b = rowOf(await addRow(id, "6-6"));
    const { version } = await layoutOf(id);
    const res = await call("PATCH", `/admin/entries/${id}/rows/reorder`, {
      payload: { rowIds: [b.id, a.id], expectedVersion: version },
    });
    expect(res.statusCode).toBe(200);
  });

  it("answers 404 for an entry that does not exist", async () => {
    expectError(await listRows("cmzzzzzzzzzzzzzzzzzzzzzzz"), 404, "NOT_FOUND");
  });

  it("answers 400 naming the switch for a type that never turned layout on", async () => {
    // A 400 and not a 404: the entry exists and the caller may see it, so a 404
    // would send somebody looking for a missing row rather than for a switch.
    const flat = await flatEntry();
    const envelope = expectError(await listRows(flat.id), 400, "BAD_REQUEST");
    expect(envelope.message).toMatch(/layout/i);
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    const { id } = await laidOutEntry();
    expectError(await call("GET", `/admin/entries/${id}/rows`, { cookie: undefined }), 401);
    expectError(
      await call("GET", `/admin/entries/${id}/rows`, { cookie: "access_token=garbage" }),
      401,
    );
  });

  it("answers 403 to an admin who holds every capability but this one", async () => {
    const { id } = await laidOutEntry();
    expectError(
      await call("GET", `/admin/entries/${id}/rows`, { cookie: outsider.cookie }),
      403,
      "FORBIDDEN",
    );
  });

  it("leaks no credential material", async () => {
    const { id } = await laidOutEntry();
    const type = await blockType();
    const row = rowOf(await addRow(id, "6-6"));
    await addBlock(id, type, row.columns[0]!.id);
    expectNoPii((await listRows(id)).json());
  });

  it("refuses to read another organisation's composition", async () => {
    const stranger = await strangerAndTheirTarget();
    expectError(
      await call("GET", `/admin/entries/${stranger.target.id}/rows`, {
        cookie: undefined,
        headers: stranger.headers,
      }),
      404,
      "NOT_FOUND",
    );
  });
});

describe("POST /admin/entries/{id}/rows — a row is a shape, never a set of widths", () => {
  it("derives two columns of 8 and 4 from the shape", async () => {
    const { id } = await laidOutEntry();
    const res = await addRow(id, "8-4");
    expect(res.statusCode).toBe(201);
    const row = rowOf(res);
    expect(row.shape).toBe("8-4");
    expect(row.sortOrder).toBe(0);
    expect(row.columns.map((c) => c.width)).toEqual([8, 4]);
  });

  it("appends rather than inserts", async () => {
    const { id } = await laidOutEntry();
    await addRow(id, "12");
    const second = rowOf(await addRow(id, "3-3-3-3"));
    expect(second.sortOrder).toBe(1);
    expect(second.columns).toHaveLength(4);
  });

  it("persists the row and its derived columns", async () => {
    const { id } = await laidOutEntry();
    const row = rowOf(await addRow(id, "9-3"));
    await expectPersisted("entryRow", { id: row.id }, { shape: "9-3", sortOrder: 0, depth: 0 });
    const widths = await prisma.entryColumn.findMany({
      where: { rowId: row.id },
      orderBy: { sortOrder: "asc" },
      select: { width: true },
    });
    expect(widths.map((w) => w.width)).toEqual([9, 3]);
  });

  it("🔴 refuses a width combination that sums to twelve but is not a shape", async () => {
    // What is closed is the LIST, not the arithmetic. The enum is spread from
    // the same constant the service reads, so the wire refusal and the service
    // refusal can never disagree about which shapes exist.
    const { id } = await laidOutEntry();
    const res = await addRow(id, "5-7");
    expectValidationError(res, "shape");
    expect(res.body).toContain("6-6");
  });

  it("🔴 rejects a presentational property rather than ignoring it", async () => {
    // The direction matters. A schema that merely IGNORED the key would satisfy
    // "rejected rather than stored" by the letter and leave an editor believing
    // a colour had been saved.
    const { id } = await laidOutEntry();
    expectValidationError(
      await call("POST", `/admin/entries/${id}/rows`, {
        payload: { shape: "12", background: "red" },
      }),
      "background",
    );
  });

  it("refuses a body with no shape", async () => {
    const { id } = await laidOutEntry();
    expectValidationError(
      await call("POST", `/admin/entries/${id}/rows`, { payload: {} }),
      "shape",
    );
  });

  it("answers 404 for an unknown entry and 400 for a type without layout", async () => {
    expectError(await addRow("cmzzzzzzzzzzzzzzzzzzzzzzz", "12"), 404);
    const flat = await flatEntry();
    expectError(await addRow(flat.id, "12"), 400, "BAD_REQUEST");
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const { id } = await laidOutEntry();
    const p = { payload: { shape: "12" } };
    expectError(await call("POST", `/admin/entries/${id}/rows`, { ...p, cookie: undefined }), 401);
    expectError(
      await call("POST", `/admin/entries/${id}/rows`, { ...p, cookie: "access_token=garbage" }),
      401,
    );
    expectError(
      await call("POST", `/admin/entries/${id}/rows`, { ...p, cookie: outsider.cookie }),
      403,
      "FORBIDDEN",
    );
  });

  it("refuses to append a row to another organisation's page", async () => {
    const stranger = await strangerAndTheirTarget();
    expectError(
      await call("POST", `/admin/entries/${stranger.target.id}/rows`, {
        payload: { shape: "4-4-4" },
        cookie: undefined,
        headers: stranger.headers,
      }),
      404,
      "NOT_FOUND",
    );
    expect(await prisma.entryRow.count({ where: { parentEntryId: stranger.target.id } })).toBe(1);
  });
});

describe("PATCH /admin/entries/{id}/rows/{rowId} — narrowing a row is the destructive direction", () => {
  it("widens a row, adding a column and touching nothing", async () => {
    const { id } = await laidOutEntry();
    const row = rowOf(await addRow(id, "6-6"));
    const res = await call("PATCH", `/admin/entries/${id}/rows/${row.id}`, {
      payload: { shape: "4-4-4" },
    });
    expect(res.statusCode).toBe(200);
    expect(rowOf(res).columns.map((c) => c.width)).toEqual([4, 4, 4]);
  });

  it("narrows a row whose vacated columns are empty, keeping the survivor's blocks", async () => {
    const { id } = await laidOutEntry();
    const type = await blockType();
    const row = rowOf(await addRow(id, "4-4-4"));
    const kept = await addBlock(id, type, row.columns[0]!.id);

    const res = await call("PATCH", `/admin/entries/${id}/rows/${row.id}`, {
      payload: { shape: "12" },
    });
    expect(res.statusCode).toBe(200);
    const after = rowOf(res);
    expect(after.columns).toHaveLength(1);
    expect(after.columns[0]!.width).toBe(12);
    expect(after.columns[0]!.blockIds).toEqual([kept]);
    await expectPersisted("entryRow", { id: row.id }, { shape: "12" });
  });

  it("🔴 refuses a reshape that would drop an occupied column, naming how many", async () => {
    const { id } = await laidOutEntry();
    const type = await blockType();
    const row = rowOf(await addRow(id, "4-4-4"));
    await addBlock(id, type, row.columns[2]!.id);
    await addBlock(id, type, row.columns[2]!.id);

    const envelope = expectError(
      await call("PATCH", `/admin/entries/${id}/rows/${row.id}`, { payload: { shape: "12" } }),
      400,
      "BAD_REQUEST",
    );
    expect(envelope.message, "the refusal must name the count, not just object").toMatch(/\b2\b/);
  });

  it("🔴 leaves the composition untouched after that refusal", async () => {
    // The refusal happens before `reshapeRow`, and a status code is not proof
    // of that — only reading the page back is.
    const { id } = await laidOutEntry();
    const type = await blockType();
    const row = rowOf(await addRow(id, "4-4-4"));
    const block = await addBlock(id, type, row.columns[2]!.id);

    await call("PATCH", `/admin/entries/${id}/rows/${row.id}`, { payload: { shape: "12" } });

    const after = (await layoutOf(id)).rows[0]!;
    expect(after.shape).toBe("4-4-4");
    expect(after.columns).toHaveLength(3);
    expect(after.columns[2]!.blockIds).toEqual([block]);
  });

  it("refuses an unknown shape and a re-parent smuggled in as a reshape", async () => {
    const { id } = await laidOutEntry();
    const row = rowOf(await addRow(id, "6-6"));
    expectValidationError(
      await call("PATCH", `/admin/entries/${id}/rows/${row.id}`, { payload: { shape: "5-7" } }),
      "shape",
    );
    // Moving a row between parents is a different operation with different
    // checks; letting a reshape carry it would be a second way to move a row
    // that skips them.
    expectValidationError(
      await call("PATCH", `/admin/entries/${id}/rows/${row.id}`, {
        payload: { shape: "12", parentBlockId: "whatever" },
      }),
      "parentBlockId",
    );
  });

  it("answers 404 for a row that belongs to a different entry", async () => {
    const mine = await laidOutEntry();
    const theirs = await laidOutEntry();
    const row = rowOf(await addRow(theirs.id, "6-6"));
    expectError(
      await call("PATCH", `/admin/entries/${mine.id}/rows/${row.id}`, { payload: { shape: "12" } }),
      404,
      "NOT_FOUND",
    );
  });

  it("answers 404 for an unknown row and an unknown entry, and 400 without layout", async () => {
    const { id } = await laidOutEntry();
    const p = { payload: { shape: "12" } };
    expectError(await call("PATCH", `/admin/entries/${id}/rows/cmzzzzzzzzzzzzzzzzzzzzzzz`, p), 404);
    expectError(await call("PATCH", "/admin/entries/cmzzzzzzzzzzzzzzzzzzzzzzz/rows/x", p), 404);
    const flat = await flatEntry();
    expectError(await call("PATCH", `/admin/entries/${flat.id}/rows/x`, p), 400, "BAD_REQUEST");
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const { id } = await laidOutEntry();
    const row = rowOf(await addRow(id, "12"));
    const at = `/admin/entries/${id}/rows/${row.id}`;
    const p = { payload: { shape: "6-6" } };
    expectError(await call("PATCH", at, { ...p, cookie: undefined }), 401);
    expectError(await call("PATCH", at, { ...p, cookie: "access_token=garbage" }), 401);
    expectError(await call("PATCH", at, { ...p, cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("refuses to reshape another organisation's row", async () => {
    const stranger = await strangerAndTheirTarget();
    expectError(
      await call("PATCH", `/admin/entries/${stranger.target.id}/rows/${stranger.row.id}`, {
        payload: { shape: "12" },
        cookie: undefined,
        headers: stranger.headers,
      }),
      404,
      "NOT_FOUND",
    );
    await expectPersisted("entryRow", { id: stranger.row.id }, { shape: "6-6" });
  });
});

describe("DELETE /admin/entries/{id}/rows/{rowId} — refuse, then force", () => {
  it("removes an empty row with no confirmation", async () => {
    const { id } = await laidOutEntry();
    const row = rowOf(await addRow(id, "12"));
    const res = await call("DELETE", `/admin/entries/${id}/rows/${row.id}`);
    expect(res.statusCode).toBe(204);
    expect((await layoutOf(id)).rows).toEqual([]);
  });

  it("🔴 refuses a row that still holds blocks, naming how many, and changes nothing", async () => {
    const { id } = await laidOutEntry();
    const type = await blockType();
    const row = rowOf(await addRow(id, "6-6"));
    await addBlock(id, type, row.columns[0]!.id);
    await addBlock(id, type, row.columns[1]!.id);

    const envelope = expectError(
      await call("DELETE", `/admin/entries/${id}/rows/${row.id}`),
      400,
      "BAD_REQUEST",
    );
    expect(envelope.message).toMatch(/\b2\b/);
    expect((await layoutOf(id)).rows).toHaveLength(1);
    expect(await prisma.entryBlock.count({ where: { parentEntryId: id } })).toBe(2);
  });

  it("🔴 removes the row and its blocks with force, leaving no orphan", async () => {
    // The orphan half is asserted by a DIRECT query, not by reading the
    // composition back: a composition read walks rows, and an orphan is by
    // definition not under one, so the view that would show it structurally
    // cannot. Asserting absence through a view that cannot display it is how a
    // guarantee ends up untested.
    const { id } = await laidOutEntry();
    const type = await blockType();
    const row = rowOf(await addRow(id, "6-6"));
    await addBlock(id, type, row.columns[0]!.id);

    const res = await call("DELETE", `/admin/entries/${id}/rows/${row.id}?force=true`);
    expect(res.statusCode).toBe(204);
    expect(await prisma.entryRow.count({ where: { id: row.id } })).toBe(0);
    expect(await prisma.entryColumn.count({ where: { rowId: row.id } })).toBe(0);
    expect(await prisma.entryBlock.count({ where: { parentEntryId: id } })).toBe(0);
  });

  it("refuses a non-boolean force and an undeclared query parameter", async () => {
    const { id } = await laidOutEntry();
    const row = rowOf(await addRow(id, "12"));
    expectValidationError(
      await call("DELETE", `/admin/entries/${id}/rows/${row.id}?force=banana`),
      "force",
    );
    expectValidationError(
      await call("DELETE", `/admin/entries/${id}/rows/${row.id}?nope=1`),
      "nope",
    );
  });

  it("answers 404 the second time — gone is gone, not a silent 204", async () => {
    const { id } = await laidOutEntry();
    const row = rowOf(await addRow(id, "12"));
    expect((await call("DELETE", `/admin/entries/${id}/rows/${row.id}`)).statusCode).toBe(204);
    expectError(await call("DELETE", `/admin/entries/${id}/rows/${row.id}`), 404, "NOT_FOUND");
  });

  it("answers 404 for a row of a different entry, and 400 without layout", async () => {
    const mine = await laidOutEntry();
    const theirs = await laidOutEntry();
    const row = rowOf(await addRow(theirs.id, "12"));
    expectError(await call("DELETE", `/admin/entries/${mine.id}/rows/${row.id}`), 404);
    const flat = await flatEntry();
    expectError(await call("DELETE", `/admin/entries/${flat.id}/rows/x`), 400, "BAD_REQUEST");
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const { id } = await laidOutEntry();
    const row = rowOf(await addRow(id, "12"));
    const at = `/admin/entries/${id}/rows/${row.id}`;
    expectError(await call("DELETE", at, { cookie: undefined }), 401);
    expectError(await call("DELETE", at, { cookie: "access_token=garbage" }), 401);
    expectError(await call("DELETE", at, { cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("refuses to delete another organisation's row", async () => {
    const stranger = await strangerAndTheirTarget();
    expectError(
      await call("DELETE", `/admin/entries/${stranger.target.id}/rows/${stranger.row.id}`, {
        cookie: undefined,
        headers: stranger.headers,
      }),
      404,
      "NOT_FOUND",
    );
    expect(await prisma.entryRow.count({ where: { id: stranger.row.id } })).toBe(1);
  });
});

describe("PATCH /admin/entries/{id}/rows/reorder — the id set must match exactly", () => {
  /** Three rows and the version they were read at. */
  async function threeRows() {
    const { id } = await laidOutEntry();
    const a = rowOf(await addRow(id, "12"));
    const b = rowOf(await addRow(id, "6-6"));
    const c = rowOf(await addRow(id, "4-8"));
    const { version } = await layoutOf(id);
    const reorder = (rowIds: string[], expectedVersion = version) =>
      call("PATCH", `/admin/entries/${id}/rows/reorder`, { payload: { rowIds, expectedVersion } });
    return { id, a, b, c, version, reorder };
  }
  const shapesOf = async (id: string) => (await layoutOf(id)).rows.map((r) => r.shape);

  it("reverses a level and returns the new order", async () => {
    const { id, a, b, c, reorder } = await threeRows();
    const res = await reorder([c.id, b.id, a.id]);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { rows: LayoutRow[] }).rows.map((r) => r.shape)).toEqual([
      "4-8",
      "6-6",
      "12",
    ]);
    expect(await shapesOf(id)).toEqual(["4-8", "6-6", "12"]);
  });

  it("is idempotent given a fresh version", async () => {
    const { id, a, b, c, reorder } = await threeRows();
    await reorder([c.id, b.id, a.id]);
    const again = await reorder([c.id, b.id, a.id], (await layoutOf(id)).version);
    expect(again.statusCode).toBe(200);
    expect(await shapesOf(id)).toEqual(["4-8", "6-6", "12"]);
  });

  it("persists a contiguous zero-based sortOrder", async () => {
    const { id, a, b, c, reorder } = await threeRows();
    await reorder([c.id, b.id, a.id]);
    const rows = await prisma.entryRow.findMany({
      where: { parentEntryId: id },
      orderBy: { sortOrder: "asc" },
      select: { id: true, sortOrder: true },
    });
    expect(rows.map((r) => r.sortOrder)).toEqual([0, 1, 2]);
    expect(rows.map((r) => r.id)).toEqual([c.id, b.id, a.id]);
  });

  it("🔴 refuses a subset, a duplicate and a foreign id — and moves nothing", async () => {
    // This is the fifth surface in this milestone's reorder family and the only
    // one that checks COMPLETENESS rather than membership. Four others accept a
    // subset and silently renumber part of a page (#843, #881, #903, #936); the
    // helper that gets it right is `assertSameSet`, one layer down, and it is
    // the fix pattern for all four.
    const { id, a, b, c, reorder } = await threeRows();
    const before = await shapesOf(id);

    expectError(await reorder([a.id, b.id]), 400, "BAD_REQUEST");
    expectError(await reorder([a.id, a.id, b.id, c.id]), 400, "BAD_REQUEST");
    expectError(await reorder([a.id, b.id, "cmzzzzzzzzzzzzzzzzzzzzzzz"]), 400, "BAD_REQUEST");

    expect(await shapesOf(id)).toEqual(before);
  });

  it("refuses an empty list and a body with no version", async () => {
    const { id, a } = await threeRows();
    expectValidationError(
      await call("PATCH", `/admin/entries/${id}/rows/reorder`, {
        payload: { rowIds: [], expectedVersion: "2026-01-01T00:00:00.000Z" },
      }),
      "rowIds",
    );
    expectValidationError(
      await call("PATCH", `/admin/entries/${id}/rows/reorder`, { payload: { rowIds: [a.id] } }),
      "expectedVersion",
    );
  });

  it("🔴 refuses a stale version with a conflict, and nothing moves", async () => {
    const { id, a, b, c, reorder } = await threeRows();
    const before = await shapesOf(id);
    const res = await reorder([c.id, b.id, a.id], "2020-01-01T00:00:00.000Z");
    expectError(res, 409, "CONFLICT");
    expect(await shapesOf(id)).toEqual(before);
  });

  it("#968 — a malformed version answers the VERSION message, naming the value", async () => {
    // `parseVersion` was evaluated INSIDE `runRearrangement`'s callback, whose
    // catch replaced every non-conflict error with the generic one — so the
    // editor's row list was perfect and they were told to go and check their
    // ids. `layout.version_invalid` was unreachable from every route.
    const { a, b, c, reorder } = await threeRows();
    const envelope = expectError(
      await reorder([c.id, b.id, a.id], "not-a-date"),
      400,
      "BAD_REQUEST",
    );
    expect(envelope.message).toMatch(/version/i);
    expect(envelope.message).toContain("not-a-date");
    expect(envelope.message).not.toMatch(/listed exactly once/);
  });

  it("#968 AC4 — and the generic refusal still answers what it is for", async () => {
    // 🔴 The half a repair to a catch-all can silently take with it. A row id
    // the level does not have, a duplicate, and an id from another page are all
    // still `layout.arrangement_mismatch` — the message enumerates all three
    // conditions, so it is accurate for each, and that is not the defect.
    const { id, a, b, c, reorder } = await threeRows();
    const before = await shapesOf(id);
    const version = (await layoutOf(id)).version;

    for (const rowIds of [
      [c.id, b.id],
      [a.id, b.id, b.id],
      [a.id, b.id, "cmzzzzzzzzzzzzzzzzzzzzzzz"],
    ]) {
      const envelope = expectError(await reorder(rowIds, version), 400, "BAD_REQUEST");
      expect(envelope.message).toMatch(/listed exactly once/);
    }
    expect(await shapesOf(id)).toEqual(before);
  });

  it("answers 404 for an unknown entry and 400 for a type without layout", async () => {
    const p = { payload: { rowIds: ["x"], expectedVersion: "2026-01-01T00:00:00.000Z" } };
    expectError(
      await call("PATCH", "/admin/entries/cmzzzzzzzzzzzzzzzzzzzzzzz/rows/reorder", p),
      404,
    );
    const flat = await flatEntry();
    expectError(
      await call("PATCH", `/admin/entries/${flat.id}/rows/reorder`, p),
      400,
      "BAD_REQUEST",
    );
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const { id, a } = await threeRows();
    const at = `/admin/entries/${id}/rows/reorder`;
    const p = { payload: { rowIds: [a.id], expectedVersion: "2026-01-01T00:00:00.000Z" } };
    expectError(await call("PATCH", at, { ...p, cookie: undefined }), 401);
    expectError(await call("PATCH", at, { ...p, cookie: "access_token=garbage" }), 401);
    expectError(await call("PATCH", at, { ...p, cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("refuses to reorder another organisation's page", async () => {
    const stranger = await strangerAndTheirTarget();
    const second = await prisma.entryRow.create({
      data: {
        parentEntryId: stranger.target.id,
        shape: "12",
        sortOrder: 1,
        depth: 0,
        columns: { create: [{ width: 12, sortOrder: 0 }] },
      },
    });
    const version = (
      await prisma.entry.findUniqueOrThrow({ where: { id: stranger.target.id } })
    ).updatedAt.toISOString();
    expectError(
      await call("PATCH", `/admin/entries/${stranger.target.id}/rows/reorder`, {
        payload: { rowIds: [second.id, stranger.row.id], expectedVersion: version },
        cookie: undefined,
        headers: stranger.headers,
      }),
      404,
      "NOT_FOUND",
    );
    await expectPersisted("entryRow", { id: stranger.row.id }, { sortOrder: 0 });
  });
});

describe("PATCH /admin/entries/{id}/layout/arrange — moving and reordering are one write", () => {
  /** A 6-6 row with three blocks in its first column, plus the page version. */
  async function rowWithBlocks() {
    const { id } = await laidOutEntry();
    const type = await blockType();
    const row = rowOf(await addRow(id, "6-6"));
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push(await addBlock(id, type, row.columns[0]!.id));
    const { version } = await layoutOf(id);
    const arrange = (
      columns: { columnId: string; blockIds: string[] }[],
      expectedVersion = version,
    ) =>
      call("PATCH", `/admin/entries/${id}/layout/arrange`, {
        payload: { columns, expectedVersion },
      });
    return { id, row, ids, version, arrange };
  }
  const blocksIn = async (id: string, columnIndex: number) =>
    (await layoutOf(id)).rows[0]!.columns[columnIndex]!.blockIds;

  it("reorders within one column", async () => {
    const { id, row, ids, arrange } = await rowWithBlocks();
    const res = await arrange([{ columnId: row.columns[0]!.id, blockIds: [...ids].reverse() }]);
    expect(res.statusCode).toBe(200);
    expect(await blocksIn(id, 0)).toEqual([...ids].reverse());
  });

  it("moves a block between columns of the same row", async () => {
    const { id, row, ids, arrange } = await rowWithBlocks();
    const res = await arrange([
      { columnId: row.columns[0]!.id, blockIds: [ids[0]!, ids[1]!] },
      { columnId: row.columns[1]!.id, blockIds: [ids[2]!] },
    ]);
    expect(res.statusCode).toBe(200);
    expect(await blocksIn(id, 0)).toEqual([ids[0], ids[1]]);
    expect(await blocksIn(id, 1)).toEqual([ids[2]]);
    await expectPersisted(
      "entryBlock",
      { id: ids[2] },
      { columnId: row.columns[1]!.id, sortOrder: 0 },
    );
  });

  it("🔴 refuses a declaration that omits a block already in a named column", async () => {
    // The arrangement is TOTAL over the columns it names, which is what stops a
    // move silently dropping a block by leaving it out.
    const { id, row, ids, arrange } = await rowWithBlocks();
    expectError(
      await arrange([{ columnId: row.columns[0]!.id, blockIds: [ids[0]!, ids[1]!] }]),
      400,
      "BAD_REQUEST",
    );
    expect(await blocksIn(id, 0)).toEqual(ids);
  });

  it("refuses a column id belonging to another entry", async () => {
    // Without this guard an arrangement could move a block onto somebody else's
    // page by naming a column from it — the same class of reach as #966,
    // arriving through a column id instead of an entry id, and guarded here.
    const { id, ids, arrange } = await rowWithBlocks();
    const other = await laidOutEntry();
    const otherRow = rowOf(await addRow(other.id, "12"));
    expectError(await arrange([{ columnId: otherRow.columns[0]!.id, blockIds: [] }]), 400);
    expect(await blocksIn(id, 0)).toEqual(ids);
  });

  it("refuses an empty column list and a body with no version", async () => {
    const { id, row } = await rowWithBlocks();
    expectValidationError(
      await call("PATCH", `/admin/entries/${id}/layout/arrange`, {
        payload: { columns: [], expectedVersion: "2026-01-01T00:00:00.000Z" },
      }),
      "columns",
    );
    expectValidationError(
      await call("PATCH", `/admin/entries/${id}/layout/arrange`, {
        payload: { columns: [{ columnId: row.columns[0]!.id, blockIds: [] }] },
      }),
      "expectedVersion",
    );
  });

  it("🔴 refuses a stale version with a conflict, and nothing moves", async () => {
    const { id, row, ids, arrange } = await rowWithBlocks();
    expectError(
      await arrange(
        [{ columnId: row.columns[0]!.id, blockIds: [...ids].reverse() }],
        "2020-01-01T00:00:00.000Z",
      ),
      409,
      "CONFLICT",
    );
    expect(await blocksIn(id, 0)).toEqual(ids);
  });

  it("answers 404 for an unknown entry and 400 for a type without layout", async () => {
    const p = {
      payload: {
        columns: [{ columnId: "x", blockIds: [] }],
        expectedVersion: "2026-01-01T00:00:00.000Z",
      },
    };
    expectError(
      await call("PATCH", "/admin/entries/cmzzzzzzzzzzzzzzzzzzzzzzz/layout/arrange", p),
      404,
    );
    const flat = await flatEntry();
    expectError(
      await call("PATCH", `/admin/entries/${flat.id}/layout/arrange`, p),
      400,
      "BAD_REQUEST",
    );
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const { id, row } = await rowWithBlocks();
    const at = `/admin/entries/${id}/layout/arrange`;
    const p = {
      payload: {
        columns: [{ columnId: row.columns[0]!.id, blockIds: [] }],
        expectedVersion: "2026-01-01T00:00:00.000Z",
      },
    };
    expectError(await call("PATCH", at, { ...p, cookie: undefined }), 401);
    expectError(await call("PATCH", at, { ...p, cookie: "access_token=garbage" }), 401);
    expectError(await call("PATCH", at, { ...p, cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("refuses to arrange another organisation's page", async () => {
    const stranger = await strangerAndTheirTarget();
    const column = await prisma.entryColumn.findFirstOrThrow({ where: { rowId: stranger.row.id } });
    const version = (
      await prisma.entry.findUniqueOrThrow({ where: { id: stranger.target.id } })
    ).updatedAt.toISOString();
    expectError(
      await call("PATCH", `/admin/entries/${stranger.target.id}/layout/arrange`, {
        payload: { columns: [{ columnId: column.id, blockIds: [] }], expectedVersion: version },
        cookie: undefined,
        headers: stranger.headers,
      }),
      404,
      "NOT_FOUND",
    );
  });
});

describe("POST /admin/entries/{id}/rows/copy — the one route here that narrows by organisation", () => {
  /** A source page with one populated row, and an empty destination. */
  async function sourceAndTarget() {
    const type = await prisma.contentType.create({
      data: {
        key: `t${uid()}`,
        name: "Landing",
        kind: "COLLECTION",
        config: { layout: { enabled: true } },
      },
    });
    const make = async (title: string) =>
      (
        await prisma.entry.create({
          data: {
            contentTypeId: type.id,
            title,
            slug: `s${uid()}`,
            urlEncode: `u${uid()}`,
            status: "PUBLISHED",
            data: {},
          },
        })
      ).id;
    const source = await make("Source");
    const target = await make("Target");
    const blockTypeId = await blockType();
    const row = rowOf(await addRow(source, "6-6"));
    await addBlock(source, blockTypeId, row.columns[0]!.id);
    const version = (await layoutOf(target)).version;
    const copy = (body: Body) =>
      call("POST", `/admin/entries/${target}/rows/copy`, { payload: body });
    return { source, target, row, version, copy };
  }

  it("lands the row and its blocks in the destination", async () => {
    const { target, row, version, copy } = await sourceAndTarget();
    const res = await copy({ sourceRowId: row.id, version });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { rowId: string; rowsCreated: number; blocksCreated: number };
    expect(body).toMatchObject({ rowsCreated: 1, blocksCreated: 1 });
    expect(body.rowId).not.toBe(row.id);

    const landed = (await layoutOf(target)).rows;
    expect(landed).toHaveLength(1);
    expect(landed[0]!.shape).toBe("6-6");
    expect(landed[0]!.columns[0]!.blockIds).toHaveLength(1);
  });

  it("copies twice into one page as two independent rows", async () => {
    const { target, row, copy } = await sourceAndTarget();
    await copy({ sourceRowId: row.id, version: (await layoutOf(target)).version });
    const second = await copy({ sourceRowId: row.id, version: (await layoutOf(target)).version });
    expect(second.statusCode).toBe(201);
    expect((await layoutOf(target)).rows).toHaveLength(2);
  });

  it("leaves the source page untouched", async () => {
    const { source, target, row, version, copy } = await sourceAndTarget();
    const before = await layoutOf(source);
    await copy({ sourceRowId: row.id, version });
    const after = await layoutOf(source);
    expect(after.rows).toEqual(before.rows);
    expect(await prisma.entryBlock.count({ where: { parentEntryId: source } })).toBe(1);
    expect(await prisma.entryBlock.count({ where: { parentEntryId: target } })).toBe(1);
  });

  it("refuses a malformed version at the SCHEMA, unlike the reorder next door", async () => {
    // `copyRowBodySchema.version` declares `format: "date-time"`, so AJV answers
    // first with a field map. The reorder's `expectedVersion` is a bounded
    // string with no format, so its malformed case reaches the service — and
    // since #968 it answers `layout.version_invalid` there, naming the value.
    // Same value, two spellings, two different refusals, both of them now
    // about the version.
    const { row, copy } = await sourceAndTarget();
    expectValidationError(await copy({ sourceRowId: row.id, version: "not-a-date" }), "version");
  });

  it("refuses an out-of-range position and a body with no source", async () => {
    const { row, version, copy } = await sourceAndTarget();
    expectValidationError(await copy({ sourceRowId: row.id, version, position: 51 }), "position");
    expectValidationError(await copy({ version }), "sourceRowId");
  });

  it("answers 404 for a source row that does not exist", async () => {
    const { version, copy } = await sourceAndTarget();
    expectError(
      await copy({ sourceRowId: "cmzzzzzzzzzzzzzzzzzzzzzzz", version }),
      404,
      "NOT_FOUND",
    );
  });

  it("answers 404 for an unknown destination and 400 for one without layout", async () => {
    const { row, version } = await sourceAndTarget();
    const p = { payload: { sourceRowId: row.id, version } };
    expectError(await call("POST", "/admin/entries/cmzzzzzzzzzzzzzzzzzzzzzzz/rows/copy", p), 404);
    const flat = await flatEntry();
    expectError(await call("POST", `/admin/entries/${flat.id}/rows/copy`, p), 400, "BAD_REQUEST");
  });

  it("refuses a stale destination version with a conflict", async () => {
    const { row, copy } = await sourceAndTarget();
    expectError(
      await copy({ sourceRowId: row.id, version: "2020-01-01T00:00:00.000Z" }),
      409,
      "CONFLICT",
    );
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const { target, row, version } = await sourceAndTarget();
    const at = `/admin/entries/${target}/rows/copy`;
    const p = { payload: { sourceRowId: row.id, version } };
    expectError(await call("POST", at, { ...p, cookie: undefined }), 401);
    expectError(await call("POST", at, { ...p, cookie: "access_token=garbage" }), 401);
    expectError(await call("POST", at, { ...p, cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("refuses another organisation's page as the destination — THIS one is correct", async () => {
    // Not skipped, because it passes. The six routes above reach the same entry
    // and this one does not, which is what makes #966 a defect rather than a
    // design: the correct implementation is in the same router, and its
    // controller passes `orgScopeFor(admin.capabilities, "content_types.edit")`
    // where the others pass `request.params.id` alone.
    const stranger = await strangerAndTheirTarget();
    const version = (
      await prisma.entry.findUniqueOrThrow({ where: { id: stranger.target.id } })
    ).updatedAt.toISOString();
    expectError(
      await call("POST", `/admin/entries/${stranger.target.id}/rows/copy`, {
        payload: { sourceRowId: stranger.row.id, version },
        cookie: undefined,
        headers: stranger.headers,
      }),
      404,
      "NOT_FOUND",
    );
  });
});

describe("POST /admin/entries/{id}/layout/apply — a missing mode is a refusal, not a default", () => {
  async function templateFor(contentTypeId: string) {
    const res = await call("POST", "/admin/layout-templates", {
      payload: {
        key: `k${uid()}`,
        name: "Marketing",
        contentTypeId,
        rows: [{ shape: "12" }, { shape: "6-6" }],
      },
    });
    expect(res.statusCode, `template create failed: ${res.body.slice(0, 200)}`).toBe(201);
    return (res.json() as { template: { id: string } }).template.id;
  }

  it("applies to an empty composition and says what it did", async () => {
    const { id, type } = await laidOutEntry();
    const templateId = await templateFor(type.id);
    const res = await call("POST", `/admin/entries/${id}/layout/apply`, {
      payload: { templateId },
    });
    expect(res.statusCode).toBe(200);
    // `mode` in the RESPONSE is not the mode in the request: "empty" is how a
    // client tells "there was nothing to replace" from "you asked me to replace".
    expect((res.json() as { applied: unknown }).applied).toMatchObject({
      rowsCreated: 2,
      mode: "empty",
      replacedRows: 0,
    });
    expect((await layoutOf(id)).rows.map((r) => r.shape)).toEqual(["12", "6-6"]);
  });

  it("appends over an existing composition, leaving it where it was", async () => {
    const { id, type } = await laidOutEntry();
    await addRow(id, "9-3");
    const templateId = await templateFor(type.id);
    const res = await call("POST", `/admin/entries/${id}/layout/apply`, {
      payload: { templateId, mode: "append" },
    });
    expect(res.statusCode).toBe(200);
    expect((await layoutOf(id)).rows.map((r) => r.shape)).toEqual(["9-3", "12", "6-6"]);
  });

  it("🔴 refuses over an occupied composition with no mode, and changes nothing", async () => {
    // D46.2 — both append and replace are defensible, which is exactly why
    // neither may be the silent one.
    const { id, type } = await laidOutEntry();
    const blockTypeId = await blockType();
    const row = rowOf(await addRow(id, "9-3"));
    await addBlock(id, blockTypeId, row.columns[0]!.id);
    const templateId = await templateFor(type.id);

    expectError(
      await call("POST", `/admin/entries/${id}/layout/apply`, { payload: { templateId } }),
      400,
      "BAD_REQUEST",
    );
    expect((await layoutOf(id)).rows.map((r) => r.shape)).toEqual(["9-3"]);
    expect(await prisma.entryBlock.count({ where: { parentEntryId: id } })).toBe(1);
  });

  it("refuses an unknown mode and a body with no template", async () => {
    const { id, type } = await laidOutEntry();
    const templateId = await templateFor(type.id);
    expectValidationError(
      await call("POST", `/admin/entries/${id}/layout/apply`, {
        payload: { templateId, mode: "banana" },
      }),
      "mode",
    );
    expectValidationError(
      await call("POST", `/admin/entries/${id}/layout/apply`, { payload: {} }),
      "templateId",
    );
  });

  it("answers 404 about the template, and 404 about the entry", async () => {
    const { id } = await laidOutEntry();
    expectError(
      await call("POST", `/admin/entries/${id}/layout/apply`, {
        payload: { templateId: "cmzzzzzzzzzzzzzzzzzzzzzzz" },
      }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await call("POST", "/admin/entries/cmzzzzzzzzzzzzzzzzzzzzzzz/layout/apply", {
        payload: { templateId: "x" },
      }),
      404,
      "NOT_FOUND",
    );
  });

  it("refuses a type without layout ahead of any template lookup", async () => {
    // The order matters: a flat type is told about the switch, not about a
    // template id it was never going to be allowed to use.
    const flat = await flatEntry();
    expectError(
      await call("POST", `/admin/entries/${flat.id}/layout/apply`, {
        payload: { templateId: "cmzzzzzzzzzzzzzzzzzzzzzzz" },
      }),
      400,
      "BAD_REQUEST",
    );
  });

  it("refuses a template declared for a different content type", async () => {
    const mine = await laidOutEntry();
    const other = await laidOutEntry();
    const templateId = await templateFor(other.type.id);
    expectError(
      await call("POST", `/admin/entries/${mine.id}/layout/apply`, { payload: { templateId } }),
      400,
      "BAD_REQUEST",
    );
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const { id } = await laidOutEntry();
    const at = `/admin/entries/${id}/layout/apply`;
    const p = { payload: { templateId: "x" } };
    expectError(await call("POST", at, { ...p, cookie: undefined }), 401);
    expectError(await call("POST", at, { ...p, cookie: "access_token=garbage" }), 401);
    expectError(await call("POST", at, { ...p, cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("refuses to apply a template to another organisation's page", async () => {
    const stranger = await strangerAndTheirTarget();
    const templateId = await templateFor(stranger.target.type.id);
    // Today the entry resolves and the refusal is about the composition in the
    // way, which is an answer about beta's page given to somebody with no
    // standing on it.
    expectError(
      await call("POST", `/admin/entries/${stranger.target.id}/layout/apply`, {
        payload: { templateId },
        cookie: undefined,
        headers: stranger.headers,
      }),
      404,
      "NOT_FOUND",
    );
  });
});
