import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { LightMyRequestResponse } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { asAdmin, asAdminWithout, asUser, type Actor } from "../../helpers/actors.js";
import { expectError, expectNoPii, expectValidationError } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";

/**
 * The UGC moderation CRM, endpoint by endpoint (M30 T30.40, issue #609).
 *
 * Seven endpoints, and the thing that makes them one file is that six of them
 * change what a stranger sees on the storefront. So almost every assertion here
 * is made twice: once against the moderation response, and once against the
 * public read of the same entry — which is what the bundle's first acceptance
 * criterion asks for, and the only way to tell a column write from a visible
 * effect.
 *
 * Three defects came out of it, all filed and all skipped rather than repaired:
 *
 *   #957  one tenant's moderator can read, hide, reject and officially reply to
 *         another tenant's UGC by id. The queue narrows; nothing else does, and
 *         the ids are handed out by the public read.
 *   #958  hiding a post did not bust the composed page's cached UGC aggregate,
 *         so a taken-down review kept its star average for up to an hour.
 *         Fixed in W8.4 — and the census that found the root found four more.
 *   #960  an official reply past the type's maxDepth is accepted, approved and
 *         never rendered — and the notification goes to the moderator.
 *
 * The existing coverage next door is deliberately not repeated: the approve →
 * notify → audit flow, the bulk runner and the nav badges are
 * `test/integration/ugc-admin.test.ts`; handle rules, the re-pend on edit and
 * the avatar constraint are `test/integration/ugc-profiles.test.ts`; the
 * feature-flag fan-out is `test/integration/ugc-features.test.ts`.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

let app: FastifyInstance;
let mod: Actor;
/** An admin with every capability EXCEPT the one this surface needs. */
let outsider: Actor;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  mod = await asAdmin(app, ["ugc:manage"]);
  outsider = await asAdminWithout(app, "ugc:manage");
});

const uid = () => Math.random().toString(36).slice(2, 10);

type Body = Record<string, unknown>;
/** One request as the moderator unless another cookie is named. */
function call(
  method: "GET" | "POST" | "PATCH" | "PUT",
  url: string,
  opts: { payload?: Body; cookie?: string | undefined; headers?: Record<string, string> } = {},
): Promise<LightMyRequestResponse> {
  const cookie = "cookie" in opts ? opts.cookie : mod.cookie;
  return app.inject({
    method,
    url,
    headers: { ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
    ...(opts.payload ? { payload: opts.payload } : {}),
  });
}
/** The storefront, with no credentials at all. */
const publicGet = (url: string) => app.inject({ method: "GET", url });

/**
 * A UGC-enabled collection type and one published entry on it.
 *
 * `maxDepth` is 2 by default so the depth scenario has a boundary to cross;
 * `displayActive` must be true or the public reads answer an empty list before
 * looking at a single row, which would make every public assertion below pass
 * for the wrong reason.
 */
async function ugcEntry(over: { maxDepth?: number; organizationId?: string } = {}) {
  const type = await prisma.contentType.create({
    data: {
      key: `t${uid()}`,
      name: "T",
      kind: "COLLECTION",
      config: {
        ugc: {
          enabled: true,
          displayActive: true,
          maxDepth: over.maxDepth ?? 2,
          allowUserReplies: true,
        },
      },
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      ...(over.organizationId ? { organizationId: over.organizationId } : {}),
      title: "Bag",
      slug: `s${uid()}`,
      urlEncode: `u${uid()}`,
      status: "PUBLISHED",
      data: {},
    },
  });
  return { type, entry, comments: `/content/${type.key}/${entry.slug}/comments` };
}

/** A post on that entry. PENDING and a guest comment unless told otherwise. */
function postOn(entryId: string, over: Body = {}) {
  return prisma.ugcPost.create({
    data: {
      kind: "COMMENT",
      entryId,
      status: "PENDING",
      bodySource: "hello",
      bodyHtml: "<p>hello</p>",
      authorName: "Ada",
      authorEmail: `ada-${uid()}@x.test`,
      ...over,
    } as never,
  });
}

const setFeature = async (key: string, enabled: boolean) => {
  await prisma.featureFlag.upsert({
    where: { key },
    update: { enabled },
    create: { key, enabled },
  });
  await bustFeatureStatesCache();
};

/** Bodies of the approved, non-private comments the storefront would render. */
const publicBodies = (res: LightMyRequestResponse): string[] =>
  (res.json() as { items: { bodyHtml: string }[] }).items.map((i) => i.bodyHtml);

/** Every audit row for one target, oldest first. */
const auditsFor = (targetId: string) =>
  prisma.auditLog.findMany({
    where: { targetId },
    orderBy: { createdAt: "asc" },
    select: { action: true, actorId: true, targetType: true, metadata: true },
  });

/**
 * A moderator whose acting organisation is a PLAIN tenant — no root standing,
 * no membership of the organisation whose post they are about to touch. The
 * cross-organisation scenarios need an actor nobody can argue is privileged.
 */
async function moderatorOfAnotherTenant(scope: "all_orgs" | null = null) {
  const key = `alpha${uid()}`;
  const alpha = await prisma.organization.create({ data: { key, name: "Alpha" } });
  const role = await prisma.role.create({ data: { key: `r${uid()}`, name: "R", level: 30 } });
  await prisma.roleCapability.create({
    data: { roleId: role.id, capability: "ugc:manage", scope },
  });
  const user = await prisma.user.create({ data: { email: `x-${uid()}@x.test`, role: "ADMIN" } });
  await prisma.membership.create({
    data: { userId: user.id, organizationId: alpha.id, status: "ACTIVE", roleId: role.id },
  });
  await invalidateUser(user.id);
  return {
    headers: { cookie: `access_token=${app.jwt.sign({ userId: user.id })}`, "x-organization": key },
  };
}

/** An entry and a post belonging to a tenant the actor above is a stranger to. */
async function anotherTenantsPost() {
  const beta = await prisma.organization.create({ data: { key: `beta${uid()}`, name: "Beta" } });
  const { type, entry, comments } = await ugcEntry({ organizationId: beta.id });
  const post = await prisma.ugcPost.create({
    data: {
      kind: "COMMENT",
      entryId: entry.id,
      organizationId: beta.id,
      status: "APPROVED",
      bodySource: "beta's comment",
      bodyHtml: "<p>beta's comment</p>",
      authorName: "Bee",
      authorEmail: "victim@beta.test",
    },
  });
  return { beta, type, entry, comments, post };
}

describe("GET /admin/ugc/ — the moderation queue", () => {
  it("lists every status newest-first, with the entry title resolved", async () => {
    const { entry } = await ugcEntry();
    await postOn(entry.id, { bodySource: "pending one" });
    await postOn(entry.id, { status: "APPROVED", bodySource: "approved one" });
    await postOn(entry.id, { status: "REJECTED", bodySource: "rejected one" });

    const res = await call("GET", "/admin/ugc");
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      total: number;
      items: { bodySource: string; entryTitle: string }[];
    };
    expect(body.total).toBe(3);
    expect(body.items.map((i) => i.bodySource)).toEqual([
      "rejected one",
      "approved one",
      "pending one",
    ]);
    expect(new Set(body.items.map((i) => i.entryTitle))).toEqual(new Set(["Bag"]));
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("narrows to one status, and the total counts the same predicate as the rows", async () => {
    const { entry } = await ugcEntry();
    await postOn(entry.id);
    await postOn(entry.id, { status: "APPROVED" });
    await postOn(entry.id, { status: "APPROVED" });

    const res = await call("GET", "/admin/ugc?status=APPROVED");
    const body = res.json() as { total: number; items: { status: string }[] };
    // A total computed from a different predicate than the rows is the leak the
    // list contract exists to prevent; asserting both is what catches it.
    expect(body.total).toBe(2);
    expect(body.items).toHaveLength(2);
    expect(body.items.every((i) => i.status === "APPROVED")).toBe(true);
  });

  it("refuses an out-of-range page, an oversized page and an unknown status", async () => {
    expectValidationError(await call("GET", "/admin/ugc?page=0"), "page");
    // Over the maximum is a 400, never a silent clamp — a caller who asks for
    // 101 and receives 100 has a wrong answer that looks like a right one.
    expectValidationError(await call("GET", "/admin/ugc?pageSize=101"), "pageSize");
    expectValidationError(await call("GET", "/admin/ugc?status=NOPE"), "status");
  });

  it("refuses a field it does not declare", async () => {
    expectValidationError(await call("GET", "/admin/ugc?nope=1"), "nope");
  });

  it("refuses a sort — this list has no sort vocabulary at all", async () => {
    // Not a defect, but worth pinning: the queue is hand-rolled rather than
    // declared with `defineListContract`, so none of sort/ids/createdFrom exist
    // here and the order is fixed at createdAt desc.
    expectValidationError(await call("GET", "/admin/ugc?sort=-createdAt"), "sort");
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    expectError(await call("GET", "/admin/ugc", { cookie: undefined }), 401);
    expectError(await call("GET", "/admin/ugc", { cookie: "access_token=garbage" }), 401);
  });

  it("answers 403 to an admin who holds every capability but this one", async () => {
    expectError(await call("GET", "/admin/ugc", { cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("filters by kind, entry, author and reported-only", async () => {
    const { entry } = await ugcEntry();
    const other = await ugcEntry();
    const member = await asUser(app);
    await postOn(entry.id, { kind: "REVIEW", rating: 4, status: "APPROVED" });
    await postOn(other.entry.id);
    await postOn(entry.id, { userId: member.id, authorEmail: null, authorName: null });
    await postOn(entry.id, { status: "APPROVED", reportCount: 2 });

    const totalOf = async (qs: string) =>
      (await call("GET", `/admin/ugc${qs}`)).json<{ total: number }>().total;
    expect(await totalOf("")).toBe(4);
    expect(await totalOf("?kind=REVIEW")).toBe(1);
    expect(await totalOf(`?entryId=${other.entry.id}`)).toBe(1);
    expect(await totalOf(`?userId=${member.id}`)).toBe(1);
    expect(await totalOf("?reportedOnly=true")).toBe(1);
  });

  it("answers an unmatched filter with an empty page, not a 404", async () => {
    const { entry } = await ugcEntry();
    await postOn(entry.id);
    const res = await call("GET", "/admin/ugc?entryId=cmzzzzzzzzzzzzzzzzzzzzzzz");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ total: 0, items: [], page: 1, pageSize: 20 });
  });

  it("excludes a soft-deleted post from the rows and the total", async () => {
    const { entry } = await ugcEntry();
    await postOn(entry.id);
    await postOn(entry.id, { deletedAt: new Date() });
    expect((await call("GET", "/admin/ugc")).json<{ total: number }>().total).toBe(1);
  });

  it("leaks no credential material, over the whole body", async () => {
    // Every response on this surface is declared `additionalProperties: true`,
    // so fast-json-stringify strips nothing. There is no serialisation net under
    // the mapper, which is why this is asserted over the serialised body rather
    // than key by key.
    const { entry } = await ugcEntry();
    const member = await asUser(app);
    await postOn(entry.id, { userId: member.id });
    expectNoPii((await call("GET", "/admin/ugc")).json());
  });

  it("hides another tenant's posts from the rows AND the total", async () => {
    // The one narrowed read on this surface, and the contrast for #957: every
    // by-id sibling below reaches the same rows this list correctly hides.
    const { post } = await anotherTenantsPost();
    const stranger = await moderatorOfAnotherTenant();
    const res = await call("GET", "/admin/ugc", { cookie: undefined, headers: stranger.headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ total: 0, items: [], page: 1, pageSize: 20 });
    // The row is really there — the list is narrowing, not empty.
    expect(await prisma.ugcPost.count({ where: { id: post.id } })).toBe(1);
  });

  it("stays open when the public comments surface is switched off", async () => {
    const { entry, comments } = await ugcEntry();
    await postOn(entry.id, { status: "APPROVED" });
    await setFeature("comments", false);

    expect((await publicGet(comments)).statusCode).toBe(404);
    expect((await call("GET", "/admin/ugc")).statusCode).toBe(200);
    await setFeature("comments", true);
  });
});

describe("GET /admin/ugc/{id} — one post, its whole thread and its reports", () => {
  it("returns a root post with a thread of one and no reports", async () => {
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id, { status: "APPROVED" });

    const res = await call("GET", `/admin/ugc/${post.id}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      id: string;
      entryTitle: string;
      thread: unknown[];
      reports: unknown[];
    };
    expect(body.id).toBe(post.id);
    expect(body.entryTitle).toBe("Bag");
    expect(body.thread).toHaveLength(1);
    expect(body.reports).toEqual([]);
  });

  it("shows the pending and rejected siblings a public reader cannot see", async () => {
    const { entry } = await ugcEntry();
    const root = await postOn(entry.id, { status: "APPROVED", bodySource: "root" });
    await postOn(entry.id, {
      status: "PENDING",
      parentId: root.id,
      rootId: root.id,
      bodySource: "still pending",
    });
    await postOn(entry.id, {
      status: "REJECTED",
      parentId: root.id,
      rootId: root.id,
      bodySource: "turned down",
    });

    const body = (await call("GET", `/admin/ugc/${root.id}`)).json<{
      thread: { bodySource: string; status: string }[];
    }>();
    expect(body.thread.map((t) => t.bodySource).sort()).toEqual([
      "root",
      "still pending",
      "turned down",
    ]);
  });

  it("answers 404 for an unknown id, a malformed id and a soft-deleted post", async () => {
    const { entry } = await ugcEntry();
    const deleted = await postOn(entry.id, { status: "APPROVED", deletedAt: new Date() });
    expectError(await call("GET", "/admin/ugc/cmzzzzzzzzzzzzzzzzzzzzzzz"), 404, "NOT_FOUND");
    // A string Prisma cannot even parse as an id must not become a 500.
    expectError(await call("GET", "/admin/ugc/not-an-id"), 404, "NOT_FOUND");
    expectError(await call("GET", `/admin/ugc/${deleted.id}`), 404, "NOT_FOUND");
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    expectError(await call("GET", "/admin/ugc/x", { cookie: undefined }), 401);
    expectError(await call("GET", "/admin/ugc/x", { cookie: "access_token=garbage" }), 401);
  });

  it("answers 403 to an admin without the capability", async () => {
    expectError(await call("GET", "/admin/ugc/x", { cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("translates the not-found message for a Persian caller", async () => {
    const en = await call("GET", "/admin/ugc/cmzzzzzzzzzzzzzzzzzzzzzzz");
    const fa = await call("GET", "/admin/ugc/cmzzzzzzzzzzzzzzzzzzzzzzz", {
      headers: { "accept-language": "fa" },
    });
    const messageOf = (r: LightMyRequestResponse) =>
      (r.json() as { error: { message: string } }).error.message;
    expect(messageOf(en)).toBe("Post not found.");
    expect(messageOf(fa)).not.toBe(messageOf(en));
    expect(messageOf(fa)).toMatch(/[؀-ۿ]/);
  });

  it("leaks no credential material for a post authored by a member", async () => {
    const { entry } = await ugcEntry();
    const member = await asUser(app);
    const post = await postOn(entry.id, { userId: member.id, status: "APPROVED" });
    expectNoPii((await call("GET", `/admin/ugc/${post.id}`)).json());
  });

  it("#957 — refuses another tenant's post by id", async () => {
    const { post } = await anotherTenantsPost();
    const stranger = await moderatorOfAnotherTenant();
    const res = await call("GET", `/admin/ugc/${post.id}`, {
      cookie: undefined,
      headers: stranger.headers,
    });
    // Today: 200 with the full row, including the address a guest gave the OTHER
    // tenant. The organisation id reaches `listThreadByRootAllStatuses` and not
    // `findUgcPostById`, so `thread` comes back empty while the post does not.
    expectError(res, 404, "NOT_FOUND");
    expect(res.body).not.toContain("victim@beta.test");
  });
});

describe("PATCH /admin/ugc/{id}/moderate — approve, reject, spam", () => {
  it("approving a pending comment puts it on the public read", async () => {
    const { entry, comments } = await ugcEntry();
    const post = await postOn(entry.id, { bodySource: "let me in", bodyHtml: "<p>let me in</p>" });

    expect(publicBodies(await publicGet(comments))).toEqual([]);
    const res = await call("PATCH", `/admin/ugc/${post.id}/moderate`, {
      payload: { status: "APPROVED", note: "fine" },
    });
    expect(res.statusCode).toBe(200);
    // The 200 says a column was written. The storefront says the column was the
    // one the public predicate reads.
    expect(publicBodies(await publicGet(comments))).toEqual(["<p>let me in</p>"]);
  });

  it("rejecting an approved review takes it off the public read", async () => {
    const { type, entry } = await ugcEntry();
    const review = await postOn(entry.id, {
      kind: "REVIEW",
      rating: 5,
      status: "APPROVED",
      bodySource: "great",
      bodyHtml: "<p>great</p>",
    });
    const reviews = `/content/${type.key}/${entry.slug}/reviews`;
    expect((await publicGet(reviews)).json<{ total: number }>().total).toBe(1);

    expect(
      (await call("PATCH", `/admin/ugc/${review.id}/moderate`, { payload: { status: "REJECTED" } }))
        .statusCode,
    ).toBe(200);
    const after = (await publicGet(reviews)).json<{
      total: number;
      summary: { average: number | null; count: number };
    }>();
    expect(after.total).toBe(0);
    expect(after.summary).toMatchObject({ average: null, count: 0 });
  });

  it("persists the decision and audits the actor, the item and the move", async () => {
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id);

    await call("PATCH", `/admin/ugc/${post.id}/moderate`, { payload: { status: "APPROVED" } });
    await expectPersisted("ugcPost", { id: post.id }, { status: "APPROVED" });

    // AC4. The contrast worth remembering is #945, filed two bundles ago, where
    // the same helper wrote `actorId: null` and the row was attributable to
    // nobody. Asserting the actor is what tells the two apart.
    const audits = await auditsFor(post.id);
    expect(audits).toEqual([
      {
        action: "ugc.moderated",
        actorId: mod.id,
        targetType: "ugc_post",
        metadata: { from: "PENDING", to: "APPROVED" },
      },
    ]);
  });

  it("refuses a missing status, a status that is not a decision, and an oversized note", async () => {
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id);
    expectValidationError(
      await call("PATCH", `/admin/ugc/${post.id}/moderate`, { payload: {} }),
      "status",
    );
    // PENDING is a real status and not a decision — a moderator cannot un-decide.
    expectValidationError(
      await call("PATCH", `/admin/ugc/${post.id}/moderate`, { payload: { status: "PENDING" } }),
      "status",
    );
    expectValidationError(
      await call("PATCH", `/admin/ugc/${post.id}/moderate`, {
        payload: { status: "APPROVED", note: "n".repeat(501) },
      }),
      "note",
    );
  });

  it("answers 404 for an unknown id and for a soft-deleted post", async () => {
    const { entry } = await ugcEntry();
    const deleted = await postOn(entry.id, { deletedAt: new Date() });
    const body = { payload: { status: "APPROVED" } };
    expectError(await call("PATCH", "/admin/ugc/cmzzzzzzzzzzzzzzzzzzzzzzz/moderate", body), 404);
    expectError(await call("PATCH", `/admin/ugc/${deleted.id}/moderate`, body), 404);
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const p = { payload: { status: "APPROVED" } };
    expectError(await call("PATCH", "/admin/ugc/x/moderate", { ...p, cookie: undefined }), 401);
    expectError(
      await call("PATCH", "/admin/ugc/x/moderate", { ...p, cookie: "access_token=garbage" }),
      401,
    );
    expectError(
      await call("PATCH", "/admin/ugc/x/moderate", { ...p, cookie: outsider.cookie }),
      403,
      "FORBIDDEN",
    );
  });

  it("accepts a repeated decision and records the second look", async () => {
    // Deliberately unlike PATCH /admin/cases/{id}/status, where asking for the
    // status a case already holds is a 400. A case status is a workflow
    // position; a moderation decision is a judgement, and a moderator
    // confirming a rejection after re-reading has done something real.
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id, { status: "REJECTED" });
    const res = await call("PATCH", `/admin/ugc/${post.id}/moderate`, {
      payload: { status: "REJECTED" },
    });
    expect(res.statusCode).toBe(200);
    expect(await auditsFor(post.id)).toEqual([
      {
        action: "ugc.moderated",
        actorId: mod.id,
        targetType: "ugc_post",
        metadata: { from: "REJECTED", to: "REJECTED" },
      },
    ]);
  });

  it("leaks no credential material", async () => {
    const { entry } = await ugcEntry();
    const member = await asUser(app);
    const post = await postOn(entry.id, { userId: member.id });
    expectNoPii(
      (
        await call("PATCH", `/admin/ugc/${post.id}/moderate`, { payload: { status: "APPROVED" } })
      ).json(),
    );
  });

  it("still moderates the backlog after the public surface is switched off", async () => {
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id);
    await setFeature("comments", false);
    expect(
      (await call("PATCH", `/admin/ugc/${post.id}/moderate`, { payload: { status: "APPROVED" } }))
        .statusCode,
    ).toBe(200);
    await setFeature("comments", true);
  });

  it("#957 — refuses to decide on another tenant's post", async () => {
    const { post, comments } = await anotherTenantsPost();
    const stranger = await moderatorOfAnotherTenant();
    const res = await call("PATCH", `/admin/ugc/${post.id}/moderate`, {
      payload: { status: "REJECTED" },
      cookie: undefined,
      headers: stranger.headers,
    });
    expectError(res, 404, "NOT_FOUND");
    // Today the comment is gone from a storefront the actor has no standing on.
    expect(publicBodies(await publicGet(comments))).toEqual(["<p>beta's comment</p>"]);
  });
});

describe("PATCH /admin/ugc/{id}/private — the take-it-down-while-we-look control", () => {
  it("hides an approved comment from the public read and puts it back", async () => {
    const { entry, comments } = await ugcEntry();
    const post = await postOn(entry.id, { status: "APPROVED", bodyHtml: "<p>hello</p>" });
    expect(publicBodies(await publicGet(comments))).toEqual(["<p>hello</p>"]);

    expect(
      (await call("PATCH", `/admin/ugc/${post.id}/private`, { payload: { isPrivate: true } }))
        .statusCode,
    ).toBe(200);
    expect(publicBodies(await publicGet(comments))).toEqual([]);

    await call("PATCH", `/admin/ugc/${post.id}/private`, { payload: { isPrivate: false } });
    expect(publicBodies(await publicGet(comments))).toEqual(["<p>hello</p>"]);
  });

  it("409 🔒 — never makes public a post its AUTHOR kept private (F-074)", async () => {
    const { entry, comments } = await ugcEntry();
    const post = await postOn(entry.id, {
      status: "APPROVED",
      bodyHtml: "<p>for staff</p>",
      isPrivate: true,
      authorPrivate: true,
    });

    const res = await call("PATCH", `/admin/ugc/${post.id}/private`, {
      payload: { isPrivate: false },
    });

    expectError(res, 409);
    await expectPersisted("ugcPost", { id: post.id }, { isPrivate: true });
    expect(publicBodies(await publicGet(comments))).toEqual([]);
    expect(await auditsFor(post.id), "a refusal changes nothing").toEqual([]);
    // Keeping it private is no conflict: the moderator's own hide stands beside it.
    expect(
      (await call("PATCH", `/admin/ugc/${post.id}/private`, { payload: { isPrivate: true } }))
        .statusCode,
    ).toBe(200);
  });

  it("persists the flag, audits the actor, and does NOT notify the author", async () => {
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id, { status: "APPROVED" });

    await call("PATCH", `/admin/ugc/${post.id}/private`, { payload: { isPrivate: true } });
    await expectPersisted("ugcPost", { id: post.id }, { isPrivate: true });
    expect(await auditsFor(post.id)).toEqual([
      {
        action: "ugc.privacy_changed",
        actorId: mod.id,
        targetType: "ugc_post",
        metadata: { isPrivate: true },
      },
    ]);
    // Hiding is not a decision. Rejecting emails the author; this must not.
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("sets the flag on a pending post without changing anything visible", async () => {
    const { entry, comments } = await ugcEntry();
    const post = await postOn(entry.id);
    expect(
      (await call("PATCH", `/admin/ugc/${post.id}/private`, { payload: { isPrivate: true } }))
        .statusCode,
    ).toBe(200);
    await expectPersisted("ugcPost", { id: post.id }, { isPrivate: true, status: "PENDING" });
    expect(publicBodies(await publicGet(comments))).toEqual([]);
  });

  it("refuses a non-boolean and a missing flag", async () => {
    const { entry } = await ugcEntry();
    const post = await postOn(entry.id);
    expectValidationError(
      await call("PATCH", `/admin/ugc/${post.id}/private`, { payload: { isPrivate: "yes" } }),
      "isPrivate",
    );
    expectValidationError(
      await call("PATCH", `/admin/ugc/${post.id}/private`, { payload: {} }),
      "isPrivate",
    );
  });

  it("answers 404 for an unknown id and a soft-deleted post", async () => {
    const { entry } = await ugcEntry();
    const deleted = await postOn(entry.id, { deletedAt: new Date() });
    const p = { payload: { isPrivate: true } };
    expectError(await call("PATCH", "/admin/ugc/cmzzzzzzzzzzzzzzzzzzzzzzz/private", p), 404);
    expectError(await call("PATCH", `/admin/ugc/${deleted.id}/private`, p), 404);
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const p = { payload: { isPrivate: true } };
    expectError(await call("PATCH", "/admin/ugc/x/private", { ...p, cookie: undefined }), 401);
    expectError(
      await call("PATCH", "/admin/ugc/x/private", { ...p, cookie: "access_token=garbage" }),
      401,
    );
    expectError(
      await call("PATCH", "/admin/ugc/x/private", { ...p, cookie: outsider.cookie }),
      403,
      "FORBIDDEN",
    );
  });

  it("leaks no credential material", async () => {
    const { entry } = await ugcEntry();
    const member = await asUser(app);
    const post = await postOn(entry.id, { userId: member.id, status: "APPROVED" });
    expectNoPii(
      (
        await call("PATCH", `/admin/ugc/${post.id}/private`, { payload: { isPrivate: true } })
      ).json(),
    );
  });

  it("✅ #958 — takes the hidden review's rating off the cached product page", async () => {
    const { type, entry } = await ugcEntry();
    const review = await postOn(entry.id, {
      kind: "REVIEW",
      rating: 5,
      status: "APPROVED",
      bodySource: "great",
      bodyHtml: "<p>great</p>",
    });
    const page = `/content/${type.key}/${entry.slug}/page`;
    const aggregateOf = async () =>
      (await publicGet(page)).json<{
        ugc: { reviews: { average: number | null; count: number } };
      }>().ugc.reviews;

    // Warm the cache FIRST. Against a cold cache this scenario passes whatever
    // the code does, because the read after the write rebuilds from the database
    // either way — which is the whole failure mode a cache test has.
    expect(await aggregateOf()).toMatchObject({ average: 5, count: 1 });
    await call("PATCH", `/admin/ugc/${review.id}/private`, { payload: { isPrivate: true } });

    // The hide took effect everywhere that is not cached…
    expect(
      (await publicGet(`/content/${type.key}/${entry.slug}/reviews`)).json<{ total: number }>()
        .total,
    ).toBe(0);
    // …and since W8.4 so does the cached page: `setUgcPrivate` busts it with the
    // same sentence `moderateUgc` has forty lines above.
    expect(await aggregateOf()).toMatchObject({ average: null, count: 0 });
  });

  it("#957 — refuses to hide another tenant's post", async () => {
    const { post, comments } = await anotherTenantsPost();
    const stranger = await moderatorOfAnotherTenant();
    expectError(
      await call("PATCH", `/admin/ugc/${post.id}/private`, {
        payload: { isPrivate: true },
        cookie: undefined,
        headers: stranger.headers,
      }),
      404,
      "NOT_FOUND",
    );
    expect(publicBodies(await publicGet(comments))).toEqual(["<p>beta's comment</p>"]);
  });
});

describe("POST /admin/ugc/{id}/reply — the distinguished staff answer", () => {
  it("posts an approved, official reply into the parent's thread", async () => {
    const { entry } = await ugcEntry();
    const root = await postOn(entry.id, { status: "APPROVED" });

    const res = await call("POST", `/admin/ugc/${root.id}/reply`, {
      payload: { bodySource: "Thanks for writing in." },
    });
    expect(res.statusCode).toBe(201);
    const reply = res.json() as {
      id: string;
      isOfficial: boolean;
      status: string;
      parentId: string;
    };
    expect(reply).toMatchObject({ isOfficial: true, status: "APPROVED", parentId: root.id });
    await expectPersisted(
      "ugcPost",
      { id: reply.id },
      { userId: mod.id, rootId: root.id, isOfficial: true, authorName: null, authorEmail: null },
    );
  });

  it("compiles and sanitizes a markdown reply", async () => {
    const { entry } = await ugcEntry();
    const root = await postOn(entry.id, { status: "APPROVED" });
    const res = await call("POST", `/admin/ugc/${root.id}/reply`, {
      payload: { bodySource: "**bold** and _italic_", bodyFormat: "markdown" },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { bodyHtml: string };
    expect(body.bodyHtml).toContain("<strong>bold</strong>");
    expect(body.bodyHtml).toContain("<em>italic</em>");
  });

  it("shows the reply on the storefront nested under its parent, badged as staff", async () => {
    const { entry, comments } = await ugcEntry();
    const root = await postOn(entry.id, { status: "APPROVED", bodyHtml: "<p>hello</p>" });
    await call("POST", `/admin/ugc/${root.id}/reply`, { payload: { bodySource: "We can help." } });

    const thread = (await publicGet(comments)).json<{
      items: {
        bodyHtml: string;
        replies?: { bodyHtml: string; isOfficial: boolean; authorName: string | null }[];
      }[];
    }>();
    expect(thread.items).toHaveLength(1);
    expect(thread.items[0]!.replies).toHaveLength(1);
    expect(thread.items[0]!.replies![0]).toMatchObject({
      bodyHtml: "We can help.",
      isOfficial: true,
      authorName: null,
    });
  });

  it("🔴 never puts the replying administrator's id or email on the public thread", async () => {
    // AC2. `toPublicItem` is an explicit allow-list and it is the ONLY guard:
    // the public route declares `additionalProperties: true`, so nothing is
    // stripped on the way out. On the media bundle the equivalent assertion
    // stayed green under a sabotaged mapper because the response schema was
    // doing the work — here there is no schema, so this really does test the
    // mapper, which is what the criterion is about.
    const { entry, comments } = await ugcEntry();
    const root = await postOn(entry.id, { status: "APPROVED" });
    await call("POST", `/admin/ugc/${root.id}/reply`, { payload: { bodySource: "We can help." } });

    const raw = (await publicGet(comments)).body;
    expect(raw).not.toContain(mod.id);
    expect(raw).not.toContain(mod.email);
    expectNoPii(JSON.parse(raw));
  });

  it("refuses an empty body with field errors and a whitespace body without them", async () => {
    const { entry } = await ugcEntry();
    const root = await postOn(entry.id, { status: "APPROVED" });
    // AJV's minLength — a field map a client can render beside the input.
    expectValidationError(
      await call("POST", `/admin/ugc/${root.id}/reply`, { payload: { bodySource: "" } }),
      "bodySource",
    );
    // The service's own trim — a BadRequestError, which by contract carries NO
    // details.fields. A client rendering field errors shows nothing for this one,
    // so the two are worth telling apart rather than asserting "a 400".
    const blank = await call("POST", `/admin/ugc/${root.id}/reply`, {
      payload: { bodySource: "   " },
    });
    const envelope = expectError(blank, 400, "BAD_REQUEST");
    expect(envelope.details).toBeUndefined();
  });

  it("🔴 strips a script tag, a javascript: href and an inline handler from an HTML reply", async () => {
    // An administrator is a trusted author on most surfaces, and "trusted" is
    // how a sanitizer gets skipped. This path does not skip it.
    const { entry } = await ugcEntry();
    const root = await postOn(entry.id, { status: "APPROVED" });
    const res = await call("POST", `/admin/ugc/${root.id}/reply`, {
      payload: {
        bodySource:
          '<p>hi</p><script>alert(1)</script><a href="javascript:alert(2)">x</a><img src=x onerror=alert(3)>',
        bodyFormat: "html",
      },
    });
    expect(res.statusCode).toBe(201);
    const html = res.json<{ bodyHtml: string }>().bodyHtml;
    expect(html).toContain("<p>hi</p>");
    expect(html).not.toContain("script");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("onerror");
    await expectPersisted("ugcPost", { id: res.json<{ id: string }>().id }, { bodyHtml: html });
  });

  it("answers 404 for an unknown parent and a soft-deleted parent", async () => {
    const { entry } = await ugcEntry();
    const deleted = await postOn(entry.id, { status: "APPROVED", deletedAt: new Date() });
    const p = { payload: { bodySource: "hi" } };
    expectError(await call("POST", "/admin/ugc/cmzzzzzzzzzzzzzzzzzzzzzzz/reply", p), 404);
    expectError(await call("POST", `/admin/ugc/${deleted.id}/reply`, p), 404);
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const p = { payload: { bodySource: "hi" } };
    expectError(await call("POST", "/admin/ugc/x/reply", { ...p, cookie: undefined }), 401);
    expectError(
      await call("POST", "/admin/ugc/x/reply", { ...p, cookie: "access_token=garbage" }),
      401,
    );
    expectError(
      await call("POST", "/admin/ugc/x/reply", { ...p, cookie: outsider.cookie }),
      403,
      "FORBIDDEN",
    );
  });

  it("makes two replies from two identical submits — there is no idempotency here", async () => {
    // Written down so the absence reads as a decision: there is no natural key
    // for a staff reply, and inventing one would refuse a moderator's genuine
    // second thought.
    const { entry } = await ugcEntry();
    const root = await postOn(entry.id, { status: "APPROVED" });
    const p = { payload: { bodySource: "one" } };
    const first = await call("POST", `/admin/ugc/${root.id}/reply`, p);
    const second = await call("POST", `/admin/ugc/${root.id}/reply`, p);
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(first.json<{ id: string }>().id).not.toBe(second.json<{ id: string }>().id);
    expect(await prisma.ugcPost.count({ where: { parentId: root.id } })).toBe(2);
  });

  it("allows a reply on a rejected post, which stays invisible because its root is", async () => {
    const { entry, comments } = await ugcEntry();
    const root = await postOn(entry.id, { status: "REJECTED" });
    expect(
      (await call("POST", `/admin/ugc/${root.id}/reply`, { payload: { bodySource: "noted" } }))
        .statusCode,
    ).toBe(201);
    expect(publicBodies(await publicGet(comments))).toEqual([]);
  });

  it("#960 — refuses a reply past the type's configured thread depth", async () => {
    const { entry, comments } = await ugcEntry({ maxDepth: 2 });
    const root = await postOn(entry.id, { status: "APPROVED", bodyHtml: "<p>root</p>" });
    const depthTwo = await call("POST", `/admin/ugc/${root.id}/reply`, {
      payload: { bodySource: "depth two" },
    });
    const depthThree = await call(
      "POST",
      `/admin/ugc/${depthTwo.json<{ id: string }>().id}/reply`,
      {
        payload: { bodySource: "depth three" },
      },
    );

    // The public authoring path refuses the identical move with
    // 400 `ugc.reply_too_deep`. This answered 201 until #960, and `nestThread`
    // silently declined to render it — so the moderator was told they answered
    // a customer and the customer never saw it.
    expectError(depthThree, 400, "BAD_REQUEST");
    expect((await publicGet(comments)).body).not.toContain("depth three");
  });

  it("#957 — refuses to speak in another tenant's staff voice", async () => {
    const { post, comments } = await anotherTenantsPost();
    const stranger = await moderatorOfAnotherTenant();
    expectError(
      await call("POST", `/admin/ugc/${post.id}/reply`, {
        payload: { bodySource: "a stranger speaking" },
        cookie: undefined,
        headers: stranger.headers,
      }),
      404,
      "NOT_FOUND",
    );
    // Today the text is published on beta's product page badged `isOfficial`.
    expect((await publicGet(comments)).body).not.toContain("a stranger speaking");
  });
});

/** A member with an opt-in public profile, created through the owner's own route. */
async function memberWithProfile(over: { isPublic?: boolean } = {}) {
  const owner = await asUser(app);
  const handle = `ada${uid()}`;
  const res = await call("PUT", "/me/profile/public", {
    payload: { handle, displayName: "Ada", bio: "hi", isPublic: over.isPublic ?? true },
    cookie: owner.cookie,
  });
  expect(res.statusCode).toBe(200);
  return { owner, handle };
}

describe("GET /admin/ugc/profiles — the public-profile queue", () => {
  it("lists profiles in every status with a total", async () => {
    await memberWithProfile();
    await memberWithProfile();
    const res = await call("GET", "/admin/ugc/profiles");
    expect(res.statusCode).toBe(200);
    expect(res.json<{ total: number; items: unknown[] }>().total).toBe(2);
  });

  it("narrows to one status, rows and total together", async () => {
    const a = await memberWithProfile();
    await memberWithProfile();
    await call("PATCH", `/admin/ugc/profiles/${a.owner.id}/moderate`, {
      payload: { status: "APPROVED" },
    });
    const res = await call("GET", "/admin/ugc/profiles?status=PENDING");
    const body = res.json<{ total: number; items: { profileStatus: string }[] }>();
    expect(body.total).toBe(1);
    expect(body.items.map((i) => i.profileStatus)).toEqual(["PENDING"]);
  });

  it("refuses an out-of-range page, an oversized page, an unknown status and an unknown field", async () => {
    expectValidationError(await call("GET", "/admin/ugc/profiles?page=0"), "page");
    expectValidationError(await call("GET", "/admin/ugc/profiles?pageSize=101"), "pageSize");
    expectValidationError(await call("GET", "/admin/ugc/profiles?status=NOPE"), "status");
    expectValidationError(await call("GET", "/admin/ugc/profiles?nope=1"), "nope");
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    expectError(await call("GET", "/admin/ugc/profiles", { cookie: undefined }), 401);
    expectError(await call("GET", "/admin/ugc/profiles", { cookie: "access_token=garbage" }), 401);
    expectError(
      await call("GET", "/admin/ugc/profiles", { cookie: outsider.cookie }),
      403,
      "FORBIDDEN",
    );
  });

  it("answers a page past the end, and an empty instance, with an empty page", async () => {
    await memberWithProfile();
    const past = await call("GET", "/admin/ugc/profiles?page=2&pageSize=5");
    expect(past.json()).toEqual({ total: 1, items: [], page: 2, pageSize: 5 });

    await prisma.publicProfile.deleteMany({});
    expect((await call("GET", "/admin/ugc/profiles")).json()).toEqual({
      total: 0,
      items: [],
      page: 1,
      pageSize: 20,
    });
  });

  it("carries no email address and no credential material", async () => {
    const { owner } = await memberWithProfile();
    const res = await call("GET", "/admin/ugc/profiles");
    // `moderateProfile` looks the owner's email up to notify them, so it is one
    // mapper edit away from appearing here. It does not.
    expect(res.body).not.toContain(owner.email);
    expectNoPii(res.json());
  });

  it("stays open when public profiles are switched off", async () => {
    const { handle } = await memberWithProfile();
    await setFeature("public_profiles", false);
    // `featureGated` wraps the whole route group, so the refusal lands ahead of
    // auth: a guest gets 404, not 401.
    expect((await publicGet(`/profiles/${handle}`)).statusCode).toBe(404);
    expect((await call("GET", "/admin/ugc/profiles")).statusCode).toBe(200);
    await setFeature("public_profiles", true);
  });

  // 🔒 #957's profile half, decided: a public profile is ONE identity shown on
  // every organisation's storefront (`scoped-tables.ts` — "one public identity
  // per person, whichever organisation they posted under"), so it is moderated
  // by whoever speaks for the whole instance — acting in root, or holding the
  // permission with `:all_orgs`. A tenant moderator keeps the posts on their
  // organisation's content; they no longer judge a person's identity for every
  // other tenant. These two were skipped as "needs a decision"; the decision is
  // on `assertInstanceModerator` in `ugc-admin.service.ts`.
  it("🔒 #957 — a tenant's moderator may not open the profile queue", async () => {
    await memberWithProfile();
    const stranger = await moderatorOfAnotherTenant();
    const res = await call("GET", "/admin/ugc/profiles", {
      cookie: undefined,
      headers: stranger.headers,
    });
    // It used to list every member of every tenant. 403 and not an empty list:
    // an empty queue would read as "nothing to review", which is not the answer.
    expectError(res, 403, "FORBIDDEN");
    expect(res.body).not.toContain("Ada");
  });

  it("#957 — an `:all_orgs` moderator acting in a tenant may, as root's may", async () => {
    await memberWithProfile();
    const supervisor = await moderatorOfAnotherTenant("all_orgs");
    const res = await call("GET", "/admin/ugc/profiles", {
      cookie: undefined,
      headers: supervisor.headers,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json<{ total: number }>().total).toBe(1);
  });
});

describe("PATCH /admin/ugc/profiles/{userId}/moderate — approving a handle", () => {
  it("approving makes the profile public; rejecting takes it away", async () => {
    const { owner, handle } = await memberWithProfile();
    expect((await publicGet(`/profiles/${handle}`)).statusCode).toBe(404);

    const approve = await call("PATCH", `/admin/ugc/profiles/${owner.id}/moderate`, {
      payload: { status: "APPROVED" },
    });
    expect(approve.statusCode).toBe(200);
    expect((await publicGet(`/profiles/${handle}`)).statusCode).toBe(200);

    const reject = await call("PATCH", `/admin/ugc/profiles/${owner.id}/moderate`, {
      payload: { status: "REJECTED", note: "not a real name" },
    });
    expect(reject.statusCode).toBe(200);
    expect((await publicGet(`/profiles/${handle}`)).statusCode).toBe(404);
  });

  it("AC3 — a rejected owner still reads their own profile and sees what happened", async () => {
    // The criterion says "moderating a profile to private", and there is no such
    // status: the enum is APPROVED | REJECTED | SPAM, and privacy is the owner's
    // `isPublic` switch, not a moderator's. REJECTED is the behaviour it was
    // reaching for, and this is it.
    const { owner, handle } = await memberWithProfile();
    await call("PATCH", `/admin/ugc/profiles/${owner.id}/moderate`, {
      payload: { status: "APPROVED" },
    });
    await call("PATCH", `/admin/ugc/profiles/${owner.id}/moderate`, {
      payload: { status: "REJECTED" },
    });

    expect((await publicGet(`/profiles/${handle}`)).statusCode).toBe(404);
    const own = await call("GET", "/me/profile/public", { cookie: owner.cookie });
    expect(own.statusCode).toBe(200);
    expect(
      own.json<{ profile: { handle: string; profileStatus: string } }>().profile,
    ).toMatchObject({ handle, profileStatus: "REJECTED" });
  });

  it("persists the status and audits the actor, the owner and the decision", async () => {
    const { owner } = await memberWithProfile();
    await call("PATCH", `/admin/ugc/profiles/${owner.id}/moderate`, {
      payload: { status: "APPROVED" },
    });
    await expectPersisted("publicProfile", { userId: owner.id }, { profileStatus: "APPROVED" });
    expect(await auditsFor(owner.id)).toEqual([
      {
        action: "ugc.profile_moderated",
        actorId: mod.id,
        targetType: "public_profile",
        metadata: { to: "APPROVED" },
      },
    ]);
  });

  it("does not override the owner's own privacy switch", async () => {
    // Approval is a moderator saying the handle and bio are acceptable. It is
    // not a moderator publishing a profile the owner chose to keep unlisted.
    const { owner, handle } = await memberWithProfile({ isPublic: false });
    expect(
      (
        await call("PATCH", `/admin/ugc/profiles/${owner.id}/moderate`, {
          payload: { status: "APPROVED" },
        })
      ).statusCode,
    ).toBe(200);
    expect((await publicGet(`/profiles/${handle}`)).statusCode).toBe(404);
  });

  it("keeps the user id and the email off the approved public payload", async () => {
    const { owner, handle } = await memberWithProfile();
    await call("PATCH", `/admin/ugc/profiles/${owner.id}/moderate`, {
      payload: { status: "APPROVED" },
    });
    const pub = await publicGet(`/profiles/${handle}`);
    expect(pub.statusCode).toBe(200);
    expect(pub.body).not.toContain(owner.id);
    expect(pub.body).not.toContain(owner.email);
    expectNoPii(pub.json());
  });

  it("refuses a status that is not a decision, a missing status and an unknown field", async () => {
    const { owner } = await memberWithProfile();
    const at = `/admin/ugc/profiles/${owner.id}/moderate`;
    expectValidationError(await call("PATCH", at, { payload: { status: "PENDING" } }), "status");
    expectValidationError(await call("PATCH", at, { payload: {} }), "status");
    expectValidationError(
      await call("PATCH", at, { payload: { status: "APPROVED", nope: 1 } }),
      "nope",
    );
  });

  it("answers 404 for a user who has no public profile", async () => {
    const stranger = await asUser(app);
    expectError(
      await call("PATCH", `/admin/ugc/profiles/${stranger.id}/moderate`, {
        payload: { status: "APPROVED" },
      }),
      404,
      "NOT_FOUND",
    );
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const p = { payload: { status: "APPROVED" } };
    expectError(
      await call("PATCH", "/admin/ugc/profiles/x/moderate", { ...p, cookie: undefined }),
      401,
    );
    expectError(
      await call("PATCH", "/admin/ugc/profiles/x/moderate", {
        ...p,
        cookie: "access_token=garbage",
      }),
      401,
    );
    expectError(
      await call("PATCH", "/admin/ugc/profiles/x/moderate", { ...p, cookie: outsider.cookie }),
      403,
      "FORBIDDEN",
    );
  });

  it("accepts a repeated decision, as the post half does", async () => {
    const { owner } = await memberWithProfile();
    const at = `/admin/ugc/profiles/${owner.id}/moderate`;
    await call("PATCH", at, { payload: { status: "REJECTED" } });
    expect((await call("PATCH", at, { payload: { status: "REJECTED" } })).statusCode).toBe(200);
    expect(await auditsFor(owner.id)).toHaveLength(2);
  });

  it("🔒 #957 — a tenant's moderator may not approve or reject a person's profile", async () => {
    const { owner, handle } = await memberWithProfile();
    const stranger = await moderatorOfAnotherTenant();
    for (const status of ["APPROVED", "REJECTED"] as const) {
      expectError(
        await call("PATCH", `/admin/ugc/profiles/${owner.id}/moderate`, {
          payload: { status },
          cookie: undefined,
          headers: stranger.headers,
        }),
        403,
        "FORBIDDEN",
      );
    }
    // Nothing moved: not public, still PENDING, and no audit row claims a decision.
    expect((await publicGet(`/profiles/${handle}`)).statusCode).toBe(404);
    expect(
      (await prisma.publicProfile.findUniqueOrThrow({ where: { userId: owner.id } })).profileStatus,
    ).toBe("PENDING");
    expect(await auditsFor(owner.id)).toHaveLength(0);

    // The positive control: the same decision from the instance's own team lands.
    const approve = await call("PATCH", `/admin/ugc/profiles/${owner.id}/moderate`, {
      payload: { status: "APPROVED" },
    });
    expect(approve.statusCode).toBe(200);
    expect((await publicGet(`/profiles/${handle}`)).statusCode).toBe(200);
  });
});
