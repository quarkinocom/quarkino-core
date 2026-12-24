import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import { parseCsv } from "../helpers/csv.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Prisma } from "../../src/generated/prisma/client.js";
import type { Capability } from "../../src/services/authz/capabilities.js";
import type { ExportActor } from "../../src/services/export/gate.js";

/**
 * Exporting a saved view (M57 T57.8, #375).
 *
 * ## D57.8 reverses M42's answer, and the argument was already in M42's comment
 *
 * T42.1h refused any view the requester did not own, reasoning that "sharing a
 * view is sharing a way to LOOK at rows; it is not sharing a way to extract
 * them". The sentence immediately before it is the one that decides: **scope is
 * applied independently, so a shared view cannot widen what anybody sees.** The
 * rows come from `resolveExportScope`, which resolves the REQUESTER's list
 * permission and knows nothing about who saved the view. A view contributes a
 * filter set and nothing else.
 *
 * So the load-bearing case here is AC3: a view shared by somebody who can see
 * everything, cited by somebody who can see only their own rows, must produce a
 * file of **their own rows**. Asserted by ROW IDENTITY, because a dropped scope
 * predicate and a pagination bug both change the count and only the identity
 * separates them.
 *
 * ## What made AC3 hard to write, stated rather than hidden
 *
 * An `:own` grant cannot be persisted through the coarse capability layer
 * today — `expandAlias` emits unsuffixed permissions, so no `role_capabilities`
 * row can express one until T33.2c lands. `ownership-filter.test.ts` records the
 * same limitation. So the AC3 case builds the actor's grants directly and calls
 * `requestExport`, one layer below the route hook. Everything under that is
 * real: the real gate, the real scope resolution, the real runner, the real
 * file. What it does not exercise is the route's own hook, which the cases
 * around it do.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    objects.set(key ?? "media/0.bin", body);
    return key ?? "media/0.bin";
  },
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
    body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
    contentLength: objects.get(key)?.length,
  }),
  delete: async (key: string) => void objects.delete(key),
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { requestExport, runExport } = await import("../../src/services/export/export.service.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { UTF8_BOM } = await import("../../src/lib/spreadsheet/csv-writer.js");

let app: FastifyInstance;
let sequence = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
});

async function operator(capabilities: Capability[]) {
  sequence += 1;
  const key = `m57_view_role_${process.pid}_${sequence}`;
  const role = await prisma.role.create({
    data: {
      key,
      name: key,
      level: 50,
      sortOrder: 500,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `${key}@actors.test`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  await invalidateUser(user.id);
  return {
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
    id: user.id,
    roleId: role.id,
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

type Operator = Awaited<ReturnType<typeof operator>>;

async function savedView(
  ownerId: string,
  query: Record<string, unknown>,
  overrides: { resource?: string; scope?: "PRIVATE" | "ROLE" | "ALL" } = {},
) {
  sequence += 1;
  return prisma.savedView.create({
    data: {
      ownerId,
      resource: overrides.resource ?? "entries",
      name: `view-${process.pid}-${sequence}`,
      query: query as Prisma.InputJsonValue,
      scope: overrides.scope ?? "PRIVATE",
    },
  });
}

async function contentType(typeKey: string) {
  return prisma.contentType.create({
    data: { key: typeKey, name: typeKey, kind: "COLLECTION" },
  });
}

async function entry(typeId: string, slug: string, authorId: string | null) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: slug,
      slug,
      organizationId: ROOT_ORGANIZATION_ID,
      status: "PUBLISHED",
      data: {},
      ...(authorId ? { authorId } : {}),
    },
  });
}

/** Ask through the ROUTE. */
async function ask(who: Operator, body: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: { definitionKey: "content.entries", ...body },
  });
}

/**
 * The slug column of the file a job produced.
 *
 * The ACTOR is a parameter, not `who.actor`, because `runExport` resolves the
 * scope AGAIN from whoever it is handed — the narrowing is not carried on the
 * job row. Running with a differently-scoped actor from the one that requested
 * it would silently widen the file, which is the very thing the case below is
 * about.
 */
async function slugsOf(actor: ExportActor, jobId: string): Promise<string[]> {
  await runExport(jobId, actor);
  const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
  const text = (objects.get(job.objectKey ?? "") ?? Buffer.alloc(0)).toString("utf8");
  const rows = parseCsv(text.slice(UTF8_BOM.length));
  const slugColumn = (rows[0] ?? []).indexOf("Slug");
  expect(slugColumn, "the file must carry a Slug column").toBeGreaterThanOrEqual(0);
  return rows.slice(1).map((row) => row[slugColumn] ?? "");
}

describe("AC1, AC2 — the filters are dereferenced and recorded", () => {
  it("runs with the view's filters and records the resolved values, not the id", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType("article");
    const view = await savedView(who.id, { typeKey: "article", sort: "-createdAt", page: 2 });

    const created = await ask(who, { savedViewId: view.id });
    expect(created.statusCode).toBe(202);
    // The grid's paging and sort are dropped: an export is not one screen of
    // the answer, and a sort is the file's own business.
    expect(created.json().job.filters).toEqual({ typeKey: "article" });
    // The view is named beside the filters (#222) and is no part of them.
    expect(JSON.stringify(created.json().job.filters)).not.toContain(view.id);
    void type;
  });

  it("leaves the job's filters unchanged when the view is edited afterwards (AC2)", async () => {
    const who = await operator(["content:manage"]);
    await contentType("article");
    await contentType("guide");
    const view = await savedView(who.id, { typeKey: "article" });

    const jobId = (await ask(who, { savedViewId: view.id })).json().job.id as string;
    await prisma.savedView.update({
      where: { id: view.id },
      data: { query: { typeKey: "guide" } },
    });

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    // Recording "saved view 7" would stop explaining anything the moment
    // somebody edited view 7. This is what "resolved" buys.
    expect(job.filters).toEqual({ typeKey: "article" });
  });
});

describe("an export says which saved view it came from (#222)", () => {
  it("🔴 on the 202, the list and the single read; the name goes when the view does", async () => {
    const owner = await operator(["content:manage"]);
    const who = await operator(["content:manage"]);
    await contentType("article");
    const mine = await savedView(who.id, { typeKey: "article" });
    const shared = await savedView(owner.id, { typeKey: "article" }, { scope: "ALL" });

    const read = async () => {
      const get = async (url: string) =>
        (await app.inject({ method: "GET", url, headers: { cookie: who.cookie } })).json();
      const listed = (await get("/admin/exports/jobs")).jobs as {
        id: string;
        savedView: { id: string; name: string | null } | null;
      }[];
      for (const job of listed) {
        const one = (await get(`/admin/exports/jobs/${job.id}`)).job;
        expect(one.savedView).toEqual(job.savedView);
      }
      return new Map(listed.map((job) => [job.id, job.savedView]));
    };

    const first = await ask(who, { savedViewId: mine.id });
    expect(first.json().job.savedView).toEqual({ id: mine.id, name: mine.name });
    const second = await ask(who, { savedViewId: shared.id });
    const plain = await ask(who, { filters: { typeKey: "article" } });
    expect(plain.json().job.savedView).toBeNull();

    const [a, b, c] = [first, second, plain].map((res) => res.json().job.id as string);
    let views = await read();
    expect(views.get(a!)).toEqual({ id: mine.id, name: mine.name });
    expect(views.get(b!)).toEqual({ id: shared.id, name: shared.name });
    expect(views.get(c!)).toBeNull();

    // Deleted, and no longer shared: both came from a view all the same.
    await prisma.savedView.delete({ where: { id: mine.id } });
    await prisma.savedView.update({ where: { id: shared.id }, data: { scope: "PRIVATE" } });
    views = await read();
    expect(views.get(a!)).toEqual({ id: mine.id, name: null });
    expect(views.get(b!)).toEqual({ id: shared.id, name: null });
  });
});

describe("🔒 AC3 — a shared view runs under the REQUESTER's scope", () => {
  it("gives an :own-scoped requester their own rows and nobody else's, by identity", async () => {
    const owner = await operator(["content:manage"]);
    const requester = await operator(["content:manage"]);
    const type = await contentType("article");
    await entry(type.id, "theirs-one", owner.id);
    await entry(type.id, "theirs-two", owner.id);
    await entry(type.id, "mine", requester.id);

    const view = await savedView(owner.id, { typeKey: "article" }, { scope: "ALL" });

    // The PREMISE, asserted first, so this case cannot pass vacuously: the
    // view really does belong to somebody else and really is shared.
    const stored = await prisma.savedView.findUniqueOrThrow({ where: { id: view.id } });
    expect(stored.ownerId).toBe(owner.id);
    expect(stored.ownerId).not.toBe(requester.id);
    expect(stored.scope).toBe("ALL");

    // Built here rather than through a role: an `:own` suffix cannot be
    // persisted through the coarse capability layer yet — see the note at the
    // top of this file. Everything below this line is the real engine.
    const narrowed: ExportActor = {
      id: requester.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: ["content_types.export", "content_types.list:own"],
    };
    const job = await requestExport(
      {
        definitionKey: "content.entries",
        format: "csv",
        columns: null,
        filters: {},
        savedViewId: view.id,
        requesterRoleIds: [requester.roleId],
        presetId: null,
        reason: null,
        requestedIp: null,
      },
      narrowed,
    );

    // IDENTITY, not a count: a dropped scope predicate and a pagination bug
    // both change the count, and only the identity says which happened.
    expect(await slugsOf(narrowed, job.id)).toEqual(["mine"]);

    // ⚠️ And the ROW, which is the assertion that actually guards the class.
    //
    // The file above is written under an actor this test hands to `runExport`,
    // so it can only ever show what THIS test asked for. In production the
    // runner builds that actor from `job.requestedById` — which means a leak
    // through the view's owner would arrive here, silently, as a job requested
    // by somebody who did not request it, and the file would widen a batch
    // later with nothing in the response to show for it.
    //
    // This was found by a sabotage that PASSED: resolving the request-time
    // scope from the view's owner changed no file at all, because the
    // request-time scope decides the refusal and the run-time one decides the
    // rows. The sabotage was wrong about where the damage would be, not about
    // whether it could happen.
    const row = await prisma.transferJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.requestedById).toBe(requester.id);
    expect(row.requestedById).not.toBe(owner.id);
  });

  it("still refuses a requester who could have listed NOTHING, shared view or not", async () => {
    // The request-time scope is not decorative: a caller with no list scope is
    // refused rather than handed an empty file, and citing somebody else's
    // shared view must not become the way around that.
    const owner = await operator(["content:manage"]);
    await contentType("article");
    const view = await savedView(owner.id, { typeKey: "article" }, { scope: "ALL" });

    await expect(
      requestExport(
        {
          definitionKey: "content.entries",
          format: "csv",
          columns: null,
          filters: {},
          savedViewId: view.id,
          requesterRoleIds: [],
          presetId: null,
          reason: null,
          requestedIp: null,
        },
        // Holds the export permission and NO list scope at all.
        { id: owner.id, organizationId: ROOT_ORGANIZATION_ID, grants: ["content_types.export"] },
      ),
    ).rejects.toThrow();
    expect(await prisma.transferJob.count()).toBe(0);
  });

  it("runs a view shared with a role the requester holds", async () => {
    const owner = await operator(["content:manage"]);
    const type = await contentType("article");
    await entry(type.id, "one", owner.id);

    // Two operators sharing ONE role, which is what a ROLE-scoped view keys on.
    sequence += 1;
    const shared = await prisma.role.create({
      data: {
        key: `m57_shared_${process.pid}_${sequence}`,
        name: "shared",
        level: 50,
        sortOrder: 500,
      },
    });
    await prisma.roleAssignment.create({ data: { roleId: shared.id, userId: owner.id } });
    const requester = await operator(["content:manage"]);
    await prisma.roleAssignment.create({ data: { roleId: shared.id, userId: requester.id } });
    await invalidateUser(requester.id);

    const view = await savedView(owner.id, { typeKey: "article" }, { scope: "ROLE" });
    expect((await ask(requester, { savedViewId: view.id })).statusCode).toBe(202);

    // And an operator who does NOT hold that role gets the 404, which is what
    // makes the case above about the sharing rather than about the scope word.
    const outsider = await operator(["content:manage"]);
    expect((await ask(outsider, { savedViewId: view.id })).statusCode).toBe(404);
  });
});

describe("🔒 AC4 — a private view belonging to somebody else does not exist", () => {
  it("is the same answer as an id that never was", async () => {
    const owner = await operator(["content:manage"]);
    const stranger = await operator(["content:manage"]);
    await contentType("article");
    const view = await savedView(owner.id, { typeKey: "article" }, { scope: "PRIVATE" });

    const refused = await ask(stranger, { savedViewId: view.id });
    const ghost = await ask(stranger, { savedViewId: "does-not-exist" });

    expect(refused.statusCode).toBe(404);
    // A comparison, so a later change that gives one of them its own reason
    // fails here rather than quietly turning this into an oracle.
    expect(refused.json().error.code).toBe(ghost.json().error.code);
    expect(refused.json().error.message).toBe(ghost.json().error.message);
  });
});

describe("🔒 a report favourite whose report the requester cannot run does not exist (#406)", () => {
  it("is the same answer as an id that never was, and a runnable one is refused as the wrong screen", async () => {
    const owner = await operator(["content:manage", "orders:manage", "inventory_cost:manage"]);
    const cannotRunMargin = await operator(["content:manage", "orders:manage"]);
    await contentType("article");
    // Shared with everybody, so the saved-view scope does not hide it: only
    // the report's own permission can.
    const margin = await savedView(
      owner.id,
      { reportKey: "commerce.margin" },
      { resource: "reports", scope: "ALL" },
    );

    const refused = await ask(cannotRunMargin, { savedViewId: margin.id });
    const ghost = await ask(cannotRunMargin, { savedViewId: "does-not-exist" });

    expect(refused.statusCode).toBe(404);
    expect(refused.body).toBe(ghost.body);
    // The owner may run it, so for them it is a view — of the wrong screen.
    const wrongScreen = await ask(owner, { savedViewId: margin.id });
    expect(wrongScreen.statusCode).toBe(400);
    expect(wrongScreen.json().error.message).toContain("reports");
  });
});

describe("AC5, AC6, AC7 — what a view may not be used for", () => {
  it("refuses a view of another screen, naming both (AC5)", async () => {
    const who = await operator(["content:manage", "users:manage"]);
    await contentType("article");
    // A view of the USERS grid, cited on a content-entry export. Its query
    // might well coerce — which is exactly why the screen has to be checked.
    const view = await savedView(who.id, { typeKey: "article" }, { resource: "users" });

    const res = await ask(who, { savedViewId: view.id });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("users");
    expect(res.json().error.message).toContain("entries");
  });

  it("refuses any view on an exporter that has no grid at all", async () => {
    // `catalog.prices` declares no `savedViewResource` — there is no prices
    // screen, so no view could belong to it. Declaring one to make this work
    // would be inventing a screen.
    const who = await operator(["content:manage"]);
    const view = await savedView(who.id, {}, { resource: "entries" });
    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: who.cookie },
      payload: { definitionKey: "catalog.prices", savedViewId: view.id },
    });
    expect(res.statusCode).toBe(400);
  });

  it("refuses a filter the exporter does not declare, naming it (AC6)", async () => {
    const who = await operator(["content:manage"]);
    await contentType("article");
    // A saved view is not a way past `filterSchema`. Its query is free JSON
    // written by an older feature, so it is coerced through the exporter's own
    // schema exactly as a request body is — never trusted because it is stored.
    const view = await savedView(who.id, { typeKey: "article", sneaky: "yes" });

    const res = await ask(who, { savedViewId: view.id });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("sneaky");
  });

  it("refuses a view AND an explicit filter set (AC7)", async () => {
    const who = await operator(["content:manage"]);
    await contentType("article");
    const view = await savedView(who.id, { typeKey: "article" });
    expect(
      (await ask(who, { savedViewId: view.id, filters: { typeKey: "article" } })).statusCode,
    ).toBe(400);
  });
});

describe("AC8 — a view and a preset answer different questions", () => {
  it("applies both: the view decides which rows, the preset which columns", async () => {
    const who = await operator(["content:manage"]);
    const type = await contentType("article");
    await entry(type.id, "one", who.id);
    const view = await savedView(who.id, { typeKey: "article" });

    const preset = await app.inject({
      method: "POST",
      url: "/admin/export-presets/",
      headers: { cookie: who.cookie },
      payload: {
        exporterKey: "content.entries",
        name: "Just the identity",
        columnKeys: ["typeKey", "slug"],
      },
    });
    expect(preset.statusCode).toBe(201);

    const created = await ask(who, {
      savedViewId: view.id,
      presetId: preset.json().preset.id,
    });
    expect(created.statusCode).toBe(202);

    const job = await prisma.transferJob.findUniqueOrThrow({
      where: { id: created.json().job.id },
    });
    // Both took effect. Refusing the pair would have been the easy reading and
    // the wrong one — they are orthogonal, and an operator who wants three
    // columns of one saved filter set is asking for something coherent.
    expect(job.filters).toEqual({ typeKey: "article" });
    expect(job.columnKeys).toEqual(["typeKey", "slug"]);
  });
});
