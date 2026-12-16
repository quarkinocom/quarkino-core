import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { Prisma } from "../../src/generated/prisma/client.js";

/**
 * Where an export's filters come from (M42 T42.1h).
 *
 * The precedent's `withElectors()` idea: an export produces what the operator
 * is looking at, using the filters they already set. Two failures matter and
 * both are quiet — a filter that is IGNORED produces a file with more rows than
 * anybody asked for and looks entirely correct, and a saved view read from
 * somebody else's account produces a file the operator cannot explain.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { seedSubmissionsCorpus } = await import("../helpers/submissions-export-corpus.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;
let formId: string;

const EXPORTER = "engagement.form_submissions";

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  ({ formId } = await seedSubmissionsCorpus(prisma, ROOT_ORGANIZATION_ID));
});

async function ask(cookie: string, body: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie },
    payload: { definitionKey: EXPORTER, ...body },
  });
}

/** A saved view owned by `ownerId`, carrying a whole grid query. */
async function savedView(ownerId: string, query: Record<string, unknown>) {
  return prisma.savedView.create({
    data: {
      ownerId,
      resource: "submissions",
      name: `view-${Date.now()}-${Math.random()}`,
      query: query as Prisma.InputJsonValue,
    },
  });
}

describe("an explicit filter set (AC2)", () => {
  it("records the RESOLVED filters on the job, so the file stays explainable", async () => {
    const { cookie } = await asAdmin(app, ["submissions:manage"]);
    const res = await ask(cookie, { filters: { formId } });

    expect(res.statusCode).toBe(202);
    expect(res.json().job.filters).toEqual({ formId });
  });

  it("REFUSES a filter the exporter does not declare, rather than ignoring it", async () => {
    // An ignored filter is the quiet failure: the operator gets a file with
    // more rows than they asked for and nothing tells them.
    const { cookie } = await asAdmin(app, ["submissions:manage"]);
    const res = await ask(cookie, { filters: { formId, sneaky: "yes" } });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("sneaky");
  });

  it("refuses a request missing a filter the exporter requires", async () => {
    const { cookie } = await asAdmin(app, ["submissions:manage"]);
    expect((await ask(cookie, { filters: {} })).statusCode).toBe(400);
  });
});

describe("a saved view (AC1, AC3, AC4)", () => {
  it("takes its filters, and records them resolved rather than by reference", async () => {
    const admin = await asAdmin(app, ["submissions:manage"]);
    const view = await savedView(admin.id, { formId, sort: "-createdAt", page: 2, pageSize: 10 });

    const res = await ask(admin.cookie, { savedViewId: view.id });

    expect(res.statusCode).toBe(202);
    // The FILTERS, dereferenced. Recording "saved view 7" would stop explaining
    // anything the moment somebody edits view 7.
    expect(res.json().job.filters).toEqual({ formId });
  });

  it("drops the grid's paging and sort — an export is not one screen of the answer", async () => {
    const admin = await asAdmin(app, ["submissions:manage"]);
    const view = await savedView(admin.id, { formId, sort: "-createdAt", page: 3, pageSize: 5 });

    const filters = (await ask(admin.cookie, { savedViewId: view.id })).json().job.filters;

    expect(filters).not.toHaveProperty("page");
    expect(filters).not.toHaveProperty("pageSize");
    expect(filters).not.toHaveProperty("sort");
  });

  it("refuses a PRIVATE saved view belonging to another operator, as a 404 (D57.8)", async () => {
    // This case asserted 403 under M42 T42.1h, which refused ANY view the
    // requester did not own. D57.8 narrows the refusal to views they cannot
    // SEE — a shared one now runs, under their own scope — and turns the
    // answer into a 404, because a private record whose existence is not
    // disclosed cannot be told apart from an id that never was.
    const owner = await asAdmin(app, ["submissions:manage"]);
    const stranger = await asAdmin(app, ["submissions:manage"]);
    const view = await savedView(owner.id, { formId });

    const res = await ask(stranger.cookie, { savedViewId: view.id });
    const ghost = await ask(stranger.cookie, { savedViewId: "nope" });

    expect(res.statusCode).toBe(404);
    // The comparison is the assertion: two responses that agree today and are
    // required to keep agreeing. The full shared-view behaviour is in
    // `export-saved-view.test.ts`.
    expect(res.json().error.code).toBe(ghost.json().error.code);
  });

  it("refuses a saved view that does not exist", async () => {
    const { cookie } = await asAdmin(app, ["submissions:manage"]);
    expect((await ask(cookie, { savedViewId: "nope" })).statusCode).toBe(404);
  });

  it("refuses a view AND an explicit filter set, rather than silently picking one", async () => {
    // Two ideas about what the operator wants. Choosing one for them produces
    // a file matching neither, and nothing says which was used.
    const admin = await asAdmin(app, ["submissions:manage"]);
    const view = await savedView(admin.id, { formId });

    const res = await ask(admin.cookie, { savedViewId: view.id, filters: { formId } });

    expect(res.statusCode).toBe(400);
  });

  it("refuses a view whose stored query is not an object", async () => {
    const admin = await asAdmin(app, ["submissions:manage"]);
    const view = await prisma.savedView.create({
      data: {
        ownerId: admin.id,
        resource: "submissions",
        name: "broken",
        query: ["not", "an", "object"],
      },
    });

    expect((await ask(admin.cookie, { savedViewId: view.id })).statusCode).toBe(400);
  });
});
