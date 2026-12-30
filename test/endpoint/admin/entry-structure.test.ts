import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import {
  asAdmin,
  asAdminWithCapability,
  asAdminWithout,
  type Actor,
} from "../../helpers/actors.js";
import { expectError, expectValidationError, expectNoPii } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";
import { filtersFor } from "../../../src/services/content/filters/registry.js";
import { ENTRY_STATUSES } from "../../../src/models/content/content-entry.schemas.js";

/**
 * Editorial structure (M30 T30.116, #770): pinning a piece, and placing it in
 * a tree.
 *
 * The scenario class is **writes that reach beyond the row they name**. A pin
 * applies to every locale of a piece; a move applies to a whole subtree; and
 * both responses say how many rows went with it. So the assertions here are
 * made on the rows the caller did *not* name, and on the count the response
 * gives for them — a 200 that says `affected: 1` about a three-locale piece is
 * a failure that no single-row check would see.
 *
 * What this file does NOT restate, because the M44 suites own it and two tests
 * of one rule disagree the day the rule changes:
 *
 *   - `test/integration/entry-pins.test.ts` — the pin's own mechanics: every
 *     locale in one act, the actor and order recorded, `sortOrder` left alone,
 *     the past/too-far refusals, the lapse on the schedule sweep and its
 *     idempotence, the disabled type, and the ordering the pin produces on both
 *     the public and the admin list.
 *   - `test/integration/entry-hierarchy.test.ts` — the tree's own guards: the
 *     cycle at two nodes and at a long chain, self-parenting, wrong type, wrong
 *     locale, the depth cap naming itself, the flat type, the one-statement
 *     subtree rewrite, breadcrumbs, and the redirects a composed URL owes.
 *   - `test/unit/filter-registry.test.ts` — the filter refusals: unknown, wrong
 *     surface, wrong content type, admin-only used publicly.
 *
 * This file carries the wire contract, the status classes and the access model.
 * Two defects came out of it:
 *
 *   #1010  pin, unpin and re-parent take no access at all. One tenant pins
 *          another's article — every locale of it — unpins the one they chose,
 *          and splices their entry into its own tree; a later ordinary move of
 *          the attacker's own node then reports `moved: 2` and drags the
 *          victim's row with it.
 *   #1012  `GET /admin/entries/filters` always answers an empty list, because
 *          no filter declares the `admin_entries` surface it defaults to.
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
let outsider: Actor;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  // `asAdminWithCapability`, not `asAdmin([...])`: the latter resolves upward to
  // the first system role holding the ask, and that role holds whatever else it
  // holds (#1014). Here that matters more than usual — the pin endpoints are
  // gated on `content.*.publish` and the parent endpoint on `content.*.edit`,
  // so an actor carrying more than it says would blur the one distinction this
  // file is trying to measure.
  editor = await asAdminWithCapability(app, ["content:manage"]);
  outsider = await asAdminWithout(app, "content:manage");
});

const uid = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";

type Opts = { cookie?: string | undefined; headers?: Record<string, string> };

function call(
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  payload?: Record<string, unknown>,
  opts: Opts = {},
): Promise<LightMyRequestResponse> {
  const cookie = "cookie" in opts ? opts.cookie : editor.cookie;
  return app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload }),
    headers: { ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
  });
}

const pin = (id: string, body: Record<string, unknown> = {}, opts: Opts = {}) =>
  call("POST", `/admin/entries/${id}/pin`, body, opts);
const unpin = (id: string, opts: Opts = {}) =>
  call("DELETE", `/admin/entries/${id}/pin`, undefined, opts);
const setParent = (id: string, parentId: string | null, opts: Opts = {}) =>
  call("PUT", `/admin/entries/${id}/parent`, { parentId }, opts);
const filters = (query = "", opts: Opts = {}) =>
  call("GET", `/admin/entries/filters${query}`, undefined, opts);
const list = (query = "", opts: Opts = {}) =>
  call("GET", `/admin/entries${query}`, undefined, opts);

/** A type that offers both editorial powers this bundle is about. */
async function structuredType(
  over: { pinning?: boolean; hierarchy?: boolean; maxDepth?: number } = {},
) {
  return prisma.contentType.create({
    data: {
      key: `t${uid()}`,
      name: "Page",
      kind: "COLLECTION",
      config: {
        engagement: { pinning: over.pinning ?? true },
        hierarchy: { enabled: over.hierarchy ?? true, maxDepth: over.maxDepth ?? 5 },
      },
    },
  });
}

async function entry(
  contentTypeId: string,
  over: {
    organizationId?: string;
    locale?: string;
    translationGroupId?: string;
    visibleToRoleIds?: string[];
  } = {},
) {
  return prisma.entry.create({
    data: {
      contentTypeId,
      ...(over.organizationId ? { organizationId: over.organizationId } : {}),
      ...(over.translationGroupId ? { translationGroupId: over.translationGroupId } : {}),
      ...(over.visibleToRoleIds ? { visibleToRoleIds: over.visibleToRoleIds } : {}),
      title: "Page",
      slug: `s${uid()}`,
      urlEncode: `u${uid()}`,
      locale: over.locale ?? "en",
      status: "DRAFT",
      data: {},
    },
  });
}

/** A piece in three locales — one `translationGroupId`, three rows. */
async function pieceInThreeLocales(contentTypeId: string, organizationId?: string) {
  const en = await entry(contentTypeId, {
    ...(organizationId ? { organizationId } : {}),
  });
  for (const locale of ["fa", "it"]) {
    await entry(contentTypeId, {
      ...(organizationId ? { organizationId } : {}),
      locale,
      translationGroupId: en.translationGroupId,
    });
  }
  return en;
}

/**
 * An editor of an unrelated organisation — seeded through Prisma on purpose.
 *
 * Building it through the admin API would exercise the very scoping the
 * cross-tenant scenarios are about, so the fixture would stop working the day
 * #1010 is repaired and the scenario it feeds would start passing for the wrong
 * reason.
 */
async function editorOfAnotherTenant() {
  const key = `org${uid()}`;
  const org = await prisma.organization.create({ data: { key, name: key } });
  const role = await prisma.role.create({ data: { key: `r${uid()}`, name: "R", level: 30 } });
  await prisma.roleCapability.create({ data: { roleId: role.id, capability: "content:manage" } });
  const user = await prisma.user.create({ data: { email: `x-${uid()}@x.test`, role: "ADMIN" } });
  await prisma.membership.create({
    data: { userId: user.id, organizationId: org.id, status: "ACTIVE", roleId: role.id },
  });
  await invalidateUser(user.id);
  return {
    org,
    headers: { cookie: `access_token=${app.jwt.sign({ userId: user.id })}`, "x-organization": key },
  };
}

describe("POST /admin/entries/{id}/pin — one call, every locale of the piece", () => {
  it("🔴 pins all three locale rows and says so", async () => {
    // The claim the endpoint makes is about the PIECE. A 200 naming one row
    // would be the same 200.
    const type = await structuredType();
    const piece = await pieceInThreeLocales(type.id);

    const res = await pin(piece.id, { order: 2 });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      affected: number;
      pinnedAt: string;
      pinnedOrder: number;
      pinnedUntil: string | null;
    };
    expect(body.affected).toBe(3);
    expect(body.pinnedOrder).toBe(2);
    expect(body.pinnedUntil).toBeNull();
    expect(new Date(body.pinnedAt).toString()).not.toBe("Invalid Date");

    const pinned = await prisma.entry.findMany({
      where: { translationGroupId: piece.translationGroupId },
      select: { pinnedOrder: true, pinnedBy: true },
    });
    expect(pinned).toHaveLength(3);
    expect(pinned.every((row) => row.pinnedOrder === 2)).toBe(true);
    expect(pinned.every((row) => row.pinnedBy === editor.id)).toBe(true);
  });

  it("🔴 accepts an expiry and serialises it back as an ISO string", async () => {
    const type = await structuredType();
    const piece = await entry(type.id);
    const until = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const res = await pin(piece.id, { until: until.toISOString() });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { pinnedUntil: string }).pinnedUntil).toBe(until.toISOString());
    await expectPersisted("entry", { id: piece.id }, { pinnedUntil: until });
  });

  it("re-pinning moves the order rather than refusing", async () => {
    const type = await structuredType();
    const piece = await entry(type.id);

    expect((await pin(piece.id, { order: 5 })).statusCode).toBe(200);
    const second = await pin(piece.id, { order: 1 });
    expect(second.statusCode).toBe(200);
    expect((second.json() as { pinnedOrder: number }).pinnedOrder).toBe(1);
  });

  it("refuses an order outside the bound and a malformed expiry at the wire", async () => {
    const type = await structuredType();
    const piece = await entry(type.id);

    expectValidationError(await pin(piece.id, { order: 100_001 }), "order");
    expectValidationError(await pin(piece.id, { order: -1 }), "order");
    expectValidationError(await pin(piece.id, { until: "not-a-date" }), "until");
    expectValidationError(await pin(piece.id, { nope: 1 }), "nope");
  });

  it("refuses an expiry in the past — a pin that has already lapsed is not a pin", async () => {
    const type = await structuredType();
    const piece = await entry(type.id);
    const res = await pin(piece.id, { until: new Date(Date.now() - 1000).toISOString() });
    expectError(res, 400, "BAD_REQUEST");
    await expectPersisted("entry", { id: piece.id }, { pinnedAt: null });
  });

  it("refuses a type that does not offer pinning, and writes nothing", async () => {
    const type = await structuredType({ pinning: false });
    const piece = await entry(type.id);
    expectError(await pin(piece.id), 400, "BAD_REQUEST");
    await expectPersisted("entry", { id: piece.id }, { pinnedAt: null });
  });

  it("answers 404 for an id no entry has", async () => {
    expectError(await pin(MISSING), 404, "NOT_FOUND");
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    const type = await structuredType();
    const piece = await entry(type.id);
    expectError(await pin(piece.id, {}, { cookie: undefined }), 401);
    expectError(await pin(piece.id, {}, { cookie: "access_token=not-a-real-token" }), 401);
  });

  it("answers 403 to an admin who holds every capability but this one", async () => {
    const type = await structuredType();
    const piece = await entry(type.id);
    expectError(await pin(piece.id, {}, { cookie: outsider.cookie }), 403, "FORBIDDEN");
    await expectPersisted("entry", { id: piece.id }, { pinnedAt: null });
  });

  it("🔴 admits and refuses exactly the same actors as the edit-gated neighbour", async () => {
    // The route gates pinning on `content.*.publish` rather than `edit`, on the
    // reasoning that pinning decides what the public sees. In the capability
    // vocabulary as it stands that distinction cannot be expressed: `content.*`
    // is reached only by `content:manage`, which expands with MANAGE — every
    // verb. So the two hooks admit and refuse the same people, and this
    // scenario pins that rather than letting the route comment imply otherwise.
    const type = await structuredType();
    const piece = await entry(type.id);
    const other = await entry(type.id);

    expect((await pin(piece.id)).statusCode).toBe(200);
    expect((await setParent(piece.id, other.id)).statusCode).toBe(200);

    expectError(await pin(piece.id, {}, { cookie: outsider.cookie }), 403);
    expectError(await setParent(piece.id, other.id, { cookie: outsider.cookie }), 403);
  });

  it("refuses another organisation's piece", async () => {
    // Today: 200 with `affected: 3`, every locale row of their piece pinned and
    // `pinnedBy` set to this operator.
    const type = await structuredType();
    const other = await editorOfAnotherTenant();
    const theirs = await pieceInThreeLocales(type.id, other.org.id);

    expectError(await pin(theirs.id, { order: 1 }), 404, "NOT_FOUND");
    expect(await prisma.entry.count({ where: { pinnedAt: { not: null } } })).toBe(0);
  });

  it("refuses a piece restricted to a role the operator lacks", async () => {
    const role = await prisma.role.create({
      data: { key: `sec${uid()}`, name: "Secret", level: 90 },
    });
    const type = await structuredType();
    const restricted = await entry(type.id, { visibleToRoleIds: [role.id] });

    expectError(await call("GET", `/admin/entries/${restricted.id}`), 404);
    expectError(await pin(restricted.id), 404, "NOT_FOUND");
  });

  it("leaks no credential material", async () => {
    const type = await structuredType();
    const piece = await entry(type.id);
    expectNoPii((await pin(piece.id)).json());
  });
});

describe("GET /admin/entries/{id} — whether it is pinned (#222)", () => {
  it("🔴 the read and the list say when, where and until, in every language, and null once unpinned", async () => {
    const type = await structuredType();
    const piece = await pieceInThreeLocales(type.id);
    const until = new Date(Date.now() + 86_400_000).toISOString();
    const read = async () => {
      const one = await call("GET", `/admin/entries/${piece.id}`, undefined);
      const rows = (await list(`?contentTypeId=${type.id}`)).json().entries as object[];
      expect(rows).toHaveLength(3);
      return [one.json().entry, ...rows];
    };
    const none = { pinnedAt: null, pinnedOrder: null, pinnedUntil: null };
    for (const row of await read()) expect(row).toMatchObject(none);

    const { pinnedAt } = (await pin(piece.id, { order: 2, until })).json();
    for (const row of await read()) {
      expect(row).toMatchObject({ pinnedAt, pinnedOrder: 2, pinnedUntil: until });
    }
    await unpin(piece.id);
    for (const row of await read()) expect(row).toMatchObject(none);
  });
});

describe("DELETE /admin/entries/{id}/pin — the same reach, in reverse", () => {
  it("🔴 clears every locale row and reports the count", async () => {
    const type = await structuredType();
    const piece = await pieceInThreeLocales(type.id);
    await pin(piece.id, { order: 3 });

    const res = await unpin(piece.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      affected: 3,
      pinnedAt: null,
      pinnedOrder: null,
      pinnedUntil: null,
    });
    expect(
      await prisma.entry.count({
        where: { translationGroupId: piece.translationGroupId, pinnedAt: { not: null } },
      }),
    ).toBe(0);
  });

  it("is idempotent — unpinning an unpinned piece is a 200, not a 404", async () => {
    const type = await structuredType();
    const piece = await entry(type.id);
    expect((await unpin(piece.id)).statusCode).toBe(200);
    expect((await unpin(piece.id)).statusCode).toBe(200);
  });

  it("answers 404 for an id no entry has, 401 unauthenticated, 403 unauthorised", async () => {
    const type = await structuredType();
    const piece = await entry(type.id);
    expectError(await unpin(MISSING), 404, "NOT_FOUND");
    expectError(await unpin(piece.id, { cookie: undefined }), 401);
    expectError(await unpin(piece.id, { cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("refuses to unpin another organisation's piece", async () => {
    // Today: 200 with `affected: 3` — the other tenant's editorial lead is
    // demoted by somebody with no membership of their organisation.
    const type = await structuredType();
    const other = await editorOfAnotherTenant();
    const theirs = await pieceInThreeLocales(type.id, other.org.id);
    await prisma.entry.updateMany({
      where: { translationGroupId: theirs.translationGroupId },
      data: { pinnedAt: new Date(), pinnedOrder: 0 },
    });

    expectError(await unpin(theirs.id), 404, "NOT_FOUND");
    expect(
      await prisma.entry.count({
        where: { translationGroupId: theirs.translationGroupId, pinnedAt: { not: null } },
      }),
    ).toBe(3);
  });
});

describe("PUT /admin/entries/{id}/parent — the subtree goes too, and is counted", () => {
  it("🔴 places an entry and reports its new path and depth", async () => {
    const type = await structuredType();
    const parent = await entry(type.id);
    const child = await entry(type.id);

    const res = await setParent(child.id, parent.id);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      moved: number;
      path: string;
      depth: number;
      redirects: number;
    };
    expect(body).toMatchObject({ moved: 1, depth: 1, redirects: 0 });
    expect(body.path).toBe(`/${parent.id}/${child.id}/`);
    await expectPersisted("entry", { id: child.id }, { parentId: parent.id, depth: 1 });
  });

  it("🔴 moves the whole subtree and counts every row, not just the one named", async () => {
    // The count is the assertion. A move that rewrote the named row and left
    // its descendants behind would answer 200 with a correct-looking path.
    const type = await structuredType();
    const root = await entry(type.id);
    const mid = await entry(type.id);
    const leaf = await entry(type.id);
    await setParent(mid.id, root.id);
    await setParent(leaf.id, mid.id);

    const newRoot = await entry(type.id);
    const res = await setParent(mid.id, newRoot.id);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { moved: number }).moved).toBe(2);

    const moved = await prisma.entry.findUniqueOrThrow({
      where: { id: leaf.id },
      select: { path: true, depth: true },
    });
    expect(moved.path).toBe(`/${newRoot.id}/${mid.id}/${leaf.id}/`);
    expect(moved.depth).toBe(2);
  });

  it("lifts an entry to a root with `parentId: null`", async () => {
    const type = await structuredType();
    const parent = await entry(type.id);
    const child = await entry(type.id);
    await setParent(child.id, parent.id);

    const res = await setParent(child.id, null);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ depth: 0, path: `/${child.id}/` });
    await expectPersisted("entry", { id: child.id }, { parentId: null, depth: 0 });
  });

  it("re-placing an entry where it already sits changes nothing and says so", async () => {
    const type = await structuredType();
    const parent = await entry(type.id);
    const child = await entry(type.id);
    await setParent(child.id, parent.id);

    const again = await setParent(child.id, parent.id);
    expect(again.statusCode).toBe(200);
    expect((again.json() as { moved: number }).moved).toBe(0);
  });

  it("refuses a loop, a parent of another type and one in another language", async () => {
    const type = await structuredType();
    const parent = await entry(type.id);
    const child = await entry(type.id);
    await setParent(child.id, parent.id);

    expectError(await setParent(parent.id, child.id), 400, "BAD_REQUEST");
    expectError(await setParent(child.id, child.id), 400, "BAD_REQUEST");

    const otherType = await structuredType();
    expectError(await setParent(child.id, (await entry(otherType.id)).id), 400, "BAD_REQUEST");
    expectError(
      await setParent(child.id, (await entry(type.id, { locale: "fa" })).id),
      400,
      "BAD_REQUEST",
    );
  });

  it("refuses a flat type outright, so it cannot acquire a tree by accident", async () => {
    const type = await structuredType({ hierarchy: false });
    const parent = await entry(type.id);
    const child = await entry(type.id);
    expectError(await setParent(child.id, parent.id), 400, "BAD_REQUEST");
    await expectPersisted("entry", { id: child.id }, { parentId: null });
  });

  it("refuses a malformed body at the wire", async () => {
    const type = await structuredType();
    const child = await entry(type.id);
    expectValidationError(await call("PUT", `/admin/entries/${child.id}/parent`, {}), "parentId");
    expectValidationError(
      await call("PUT", `/admin/entries/${child.id}/parent`, { parentId: null, nope: 1 }),
      "nope",
    );
  });

  it("answers 404 for a missing entry and for a missing parent", async () => {
    const type = await structuredType();
    const child = await entry(type.id);
    expectError(await setParent(MISSING, null), 404, "NOT_FOUND");
    expectError(await setParent(child.id, MISSING), 404, "NOT_FOUND");
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    const type = await structuredType();
    const child = await entry(type.id);
    expectError(await setParent(child.id, null, { cookie: undefined }), 401);
    expectError(await setParent(child.id, null, { cookie: "access_token=nope" }), 401);
  });

  it("answers 403 to an admin who holds every capability but this one", async () => {
    const type = await structuredType();
    const parent = await entry(type.id);
    const child = await entry(type.id);
    expectError(await setParent(child.id, parent.id, { cookie: outsider.cookie }), 403);
    await expectPersisted("entry", { id: child.id }, { parentId: null });
  });

  it("refuses to splice another organisation's entry into this tree", async () => {
    // Today: 200. And the part that does not stop there — afterwards an
    // ordinary move of the attacker's OWN node reports `moved: 2` and rewrites
    // the victim's path and depth, because the subtree UPDATE has no tenant
    // predicate and the subtree now spans two of them.
    const type = await structuredType();
    const other = await editorOfAnotherTenant();
    const theirs = await entry(type.id, { organizationId: other.org.id });
    const mine = await entry(type.id);

    expectError(await setParent(theirs.id, mine.id), 404, "NOT_FOUND");
    await expectPersisted("entry", { id: theirs.id }, { parentId: null, depth: 0 });
  });

  it("refuses a parent belonging to another organisation", async () => {
    // `assertPlaceable` refuses a parent of another content type and another
    // locale. It does not compare organisations, and content types are global,
    // so two tenants on one type and locale satisfy every check it makes.
    const type = await structuredType();
    const other = await editorOfAnotherTenant();
    const theirs = await entry(type.id, { organizationId: other.org.id });
    const mine = await entry(type.id);

    expectError(await setParent(mine.id, theirs.id), 404, "NOT_FOUND");
    await expectPersisted("entry", { id: mine.id }, { parentId: null });
  });

  it("leaks no credential material", async () => {
    const type = await structuredType();
    const child = await entry(type.id);
    expectNoPii((await setParent(child.id, null)).json());
  });
});

describe("POST /admin/entries/{id}/restore — where a restored entry hangs (#1103)", () => {
  const remove = (id: string) => call("DELETE", `/admin/entries/${id}`);
  const restore = (id: string) => call("POST", `/admin/entries/${id}/restore`);

  it("🔴 comes back under its own parent when that parent is still there", async () => {
    const type = await structuredType();
    const parent = await entry(type.id);
    const child = await entry(type.id);
    expect((await setParent(child.id, parent.id)).statusCode).toBe(200);
    expect((await remove(child.id)).statusCode).toBeLessThan(300);

    const res = await restore(child.id);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json().reparented).toBeNull();
    await expectPersisted(
      "entry",
      { id: child.id },
      { parentId: parent.id, path: `/${parent.id}/${child.id}/`, depth: 1 },
    );
  });

  it("🔴 hangs from its nearest live ancestor when its parent was deleted after it", async () => {
    // Deleting the parent lifted only its LIVE children, so the deleted child
    // still names a parent that is gone and a path through it. Restoring it
    // as it was would put a live page under a deleted one — invisible to every
    // descendant query, which is how missing content looks.
    const type = await structuredType();
    const grand = await entry(type.id);
    const parent = await entry(type.id);
    const child = await entry(type.id);
    await setParent(parent.id, grand.id);
    await setParent(child.id, parent.id);
    expect((await remove(child.id)).statusCode).toBeLessThan(300);
    expect((await remove(parent.id)).statusCode).toBeLessThan(300);

    const res = await restore(child.id);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json().reparented).toEqual({ from: parent.id, to: grand.id });
    await expectPersisted(
      "entry",
      { id: child.id },
      { parentId: grand.id, path: `/${grand.id}/${child.id}/`, depth: 1 },
    );
  });

  it("becomes a root when no ancestor is left", async () => {
    const type = await structuredType();
    const parent = await entry(type.id);
    const child = await entry(type.id);
    await setParent(child.id, parent.id);
    expect((await remove(child.id)).statusCode).toBeLessThan(300);
    expect((await remove(parent.id)).statusCode).toBeLessThan(300);

    const res = await restore(child.id);

    expect(res.statusCode).toBe(200);
    expect(res.json().reparented).toEqual({ from: parent.id, to: null });
    await expectPersisted(
      "entry",
      { id: child.id },
      { parentId: null, path: `/${child.id}/`, depth: 0 },
    );
  });

  it("🔴 comes back in a group of its own when a sister took its locale meanwhile", async () => {
    // Two sisters in one locale is a translation group nobody can read — the
    // storefront's language switch would have two answers for one question.
    const type = await structuredType();
    const en = await entry(type.id, { locale: "en" });
    const it_ = await entry(type.id, { locale: "it", translationGroupId: en.translationGroupId });
    expect((await remove(it_.id)).statusCode).toBeLessThan(300);
    const replacement = await entry(type.id, {
      locale: "it",
      translationGroupId: en.translationGroupId,
    });

    const res = await restore(it_.id);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json().translationDetached).toBe(true);
    const back = await prisma.entry.findUniqueOrThrow({ where: { id: it_.id } });
    expect(back.translationGroupId).not.toBe(en.translationGroupId);
    // The sister that took its place keeps it.
    await expectPersisted(
      "entry",
      { id: replacement.id },
      { translationGroupId: en.translationGroupId },
    );
  });

  it("rejoins its group when its locale is still free there", async () => {
    const type = await structuredType();
    const en = await entry(type.id, { locale: "en" });
    const it_ = await entry(type.id, { locale: "it", translationGroupId: en.translationGroupId });
    expect((await remove(it_.id)).statusCode).toBeLessThan(300);

    const res = await restore(it_.id);

    expect(res.statusCode).toBe(200);
    expect(res.json().translationDetached).toBe(false);
    await expectPersisted("entry", { id: it_.id }, { translationGroupId: en.translationGroupId });
  });
});

describe("GET /admin/entries/filters — what the panel is told it can filter by", () => {
  it("🔴 answers an empty REGISTRY list, and says what the list narrows by instead (#1012)", async () => {
    // 🔴 It answered `{"filters":[]}` for every input, and an empty array is
    // indistinguishable from "this list supports no filtering" — which for the
    // admin entry list is not true. No filter declares `admin_entries`: the
    // registry was built for the two public surfaces and this list was never
    // enrolled in it.
    //
    // §6.12 recommended enrolling the list's filters. Measuring the list first
    // changed the answer: it narrows through Prisma's query builder, not
    // through the registry's SQL compiler, and its parameters are camelCase
    // where a registry key must be snake_case. Declaring them as registry
    // filters would have meant a `toSql` nothing executes and an index claim
    // nobody checked — a declaration that cannot be true, which is the family
    // this whole wave is about. So they are reported as what they are.
    const res = await filters();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      surface: "admin_entries",
      resource: "admin_entries",
      filters: [],
      parameters: [
        { key: "contentTypeId", valueSchema: { type: "string", minLength: 1 } },
        { key: "status", valueSchema: { type: "string", enum: ENTRY_STATUSES } },
        { key: "isTemplate", valueSchema: { type: "boolean" } },
        { key: "locale", valueSchema: { type: "string", minLength: 2, maxLength: 10 } },
        {
          key: "q",
          valueSchema: { type: "string", description: expect.stringContaining("every language") },
        },
        {
          key: "deleted",
          valueSchema: {
            type: "string",
            enum: ["only", "include"],
            description:
              "`only`: soft-deleted entries only (the trash); `include`: live and deleted " +
              "together. Absent, deleted entries are not listed. Requires `content.*.destroy`.",
          },
        },
      ],
    });
  });

  it("🔴 every parameter it names actually narrows the list (#1012)", async () => {
    // Derived from the document rather than listed here, so a parameter added
    // to the declaration has to work. Without this the document is a second
    // place to write the truth, and a discovery document that disagrees with
    // the endpoint it describes is worse than the empty one it replaced.
    const declared = (await filters()).json() as { parameters: { key: string }[] };
    const type = await structuredType();
    await entry(type.id);

    const all = await list("");
    expect(all.json().total).toBeGreaterThan(0);

    // One value per parameter that cannot match what was just created.
    const IMPOSSIBLE: Record<string, string> = {
      contentTypeId: "cmzzzzzzzzzzzzzzzzzzzzzzz",
      status: "ARCHIVED",
      isTemplate: "true",
      // The one entry is written in English (#93).
      locale: "de",
      q: `zzz-no-such-word-${Date.now()}`,
      // Nothing has been deleted, so the trash is empty (#1103).
      deleted: "only",
    };
    for (const { key } of declared.parameters) {
      const value = IMPOSSIBLE[key];
      expect(value, `no impossible value declared for ${key}`).toBeDefined();
      const narrowed = await list(`?${key}=${encodeURIComponent(value!)}`);
      expect(narrowed.statusCode, `${key} -> ${narrowed.body.slice(0, 200)}`).toBe(200);
      expect(narrowed.json().total, `${key} did not narrow the list`).toBe(0);
    }
  });

  it("answers a populated list for a surface that has filters", async () => {
    // The contrast matters: the endpoint works, and the admin surface is the
    // one nobody enrolled in the registry.
    const res = await filters("?surface=content_list");
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      surface: string;
      filters: { key: string; public: boolean; valueSchema: unknown }[];
    };
    expect(body.surface).toBe("content_list");
    expect(body.filters.length).toBeGreaterThan(0);
    expect(body.filters.every((f) => f.valueSchema !== undefined)).toBe(true);

    // 🔴 The `public` flag is compared against the REGISTRY's own declaration
    // rather than merely being present, because `typeof f.public === "boolean"`
    // was the first version of this line and a sabotage forcing `public: true`
    // for every filter left it green.
    //
    // This form cannot go red today either, and that is worth stating rather
    // than hiding: every filter currently declares `public: true`, so a mapper
    // hard-coding the value agrees with the registry by coincidence. The
    // assertion becomes falsifiable on the day an admin-only filter exists —
    // which is the day the flag starts meaning anything, and is part of #1012.
    const declared = new Map(
      filtersFor({ surface: "content_list", admin: true }).map((f) => [f.key, f.public]),
    );
    for (const filter of body.filters) {
      expect(declared.get(filter.key)).toBe(filter.public);
    }
  });

  it("✅ refuses a surface nobody declared, naming the surface and the set (#962)", async () => {
    // It used to borrow `content.filter_wrong_surface`, whose sentence is
    // written for a FILTER key on a surface — so an unknown surface rendered
    // `"surface" is not available on the nope list`, naming the query PARAMETER
    // as if it were a filter and the bad value as if it were a list that exists.
    const refused = expectError(await filters("?surface=nope"), 400, "BAD_REQUEST");
    expect(refused.message).toContain("nope");
    // The accepted set, so an operator can act on the answer rather than guess.
    expect(refused.message).toContain("content_list");
    // And never the old sentence, which named the parameter as a filter key.
    expect(refused.message).not.toMatch(/"surface" is not available/);
  });

  it("🔒 ✅ an admin-only surface answers a public caller exactly as a fictional one does (#962)", async () => {
    // The anti-probe property the audience check exists for, which the new
    // message must not have spent: a public caller must not be able to tell an
    // admin surface from a name nobody declared. The `allowed` set is THIS
    // audience's, so it discloses nothing either.
    const real = await app.inject({
      method: "GET",
      url: "/content/product/filters?surface=admin_entries",
      remoteAddress: "203.0.113.78",
    });
    const fictional = await app.inject({
      method: "GET",
      url: "/content/product/filters?surface=not_a_surface_at_all",
      remoteAddress: "203.0.113.78",
    });
    expect(real.statusCode).toBe(400);
    expect(fictional.statusCode).toBe(400);
    // Byte-identical once the caller's OWN input is normalised out. Echoing what
    // somebody typed discloses nothing; what would is the `allowed` set, and it
    // is this audience's, so the admin surface is absent from both answers.
    expect(real.json().error.message.replace("admin_entries", "X")).toBe(
      fictional.json().error.message.replace("not_a_surface_at_all", "X"),
    );
    expect(real.json().error.message, "the allowed set named an admin surface").not.toMatch(
      /Available:.*admin_entries/,
    );
  });

  it("refuses an undeclared query parameter", async () => {
    expectValidationError(await filters("?nope=1"), "nope");
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    expectError(await filters("", { cookie: undefined }), 401);
    expectError(await filters("", { cookie: "access_token=not-a-real-token" }), 401);
  });

  it("answers 403 to an admin who holds every capability but this one", async () => {
    expectError(await filters("", { cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("🔴 a public caller is told nothing about the panel's parameters (#1012)", async () => {
    // `parameters` is built for `admin: true` only. The public discovery route
    // cannot reach `admin_entries` at all — `resolveSurface` refuses it — but
    // the field is gated on the audience rather than on the surface, so a
    // surface that later becomes publicly askable does not leak the panel's
    // query shape by inheritance.
    const res = await app.inject({
      method: "GET",
      url: "/content/product/filters?surface=content_list",
      remoteAddress: "203.0.113.77",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().parameters).toBeUndefined();
  });

  it("leaks no credential material", async () => {
    expectNoPii((await filters("?surface=content_list")).json());
  });
});

// A super admin is used nowhere above on purpose: every scenario here is about
// what a content operator can and cannot do, and `asAdmin(app)` would answer
// most of them by holding everything.
void asAdmin;
