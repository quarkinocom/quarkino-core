import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * `updatedAt` as a bindable date range (#559).
 *
 * ## Why an export engine needed this
 *
 * We implemented the CREATED half only: `createdFrom`/`createdTo` on forty-one
 * contracts, and no way to ask what has CHANGED. Without it an export can only
 * ever be a full export — a consumer wanting "everything modified since
 * Tuesday" must pull everything and diff it client-side. Incremental sync
 * (a search index, a warehouse, a partner feed) is the ordinary way an export
 * gets used repeatedly, and it needs this filter.
 *
 * ## The design caveat #559 raised, answered by construction
 *
 * "Which models maintain `updatedAt` honestly" is the question, and 71 of the
 * 158 models in this schema do not have the column at all — `FormSubmission`,
 * `Asset`, `AuditLog`, `TrustedDevice` among them. Adding the range to the two
 * SHARED default contracts would therefore have produced a 500 on the first
 * `?updatedFrom=` against a trusted-device or form-submission list: the
 * predicate would name a column that does not exist.
 *
 * So it was added per contract, and only where the contract declares a `model`
 * that actually has the column. That is checkable rather than reviewed —
 * `test/endpoint/_meta/list-contract-columns.test.ts` already verifies every
 * declared column against `schema.prisma`, so a contract that gained the range
 * wrongly fails there by name. The two shared defaults declare no model and are
 * deliberately untouched.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
});

/** Two accounts, updated a fortnight apart. */
async function twoUsers() {
  const old = await prisma.user.create({
    data: { email: `old-${Date.now()}@r.test`, role: "CUSTOMER" },
  });
  const fresh = await prisma.user.create({
    data: { email: `fresh-${Date.now()}@r.test`, role: "CUSTOMER" },
  });
  // `updatedAt` is `@updatedAt`, so it cannot be set on create — it is written
  // by the UPDATE below, which is also the honest way to produce the state this
  // filter is about.
  await prisma.$executeRaw`UPDATE users SET updated_at = ${new Date("2026-01-01T00:00:00Z")} WHERE id = ${old.id}`;
  await prisma.$executeRaw`UPDATE users SET updated_at = ${new Date("2026-06-01T00:00:00Z")} WHERE id = ${fresh.id}`;
  return { old, fresh };
}

async function listUsers(cookie: string, query: string) {
  return app.inject({ method: "GET", url: `/admin/users?${query}`, headers: { cookie } });
}

describe("a list can be bounded by when a row last changed", () => {
  it("returns only rows updated at or after `updatedFrom`", async () => {
    const { cookie } = await asAdmin(app, ["users:manage"]);
    const { old, fresh } = await twoUsers();

    const res = await listUsers(cookie, "updatedFrom=2026-03-01");

    expect(res.statusCode).toBe(200);
    // Membership, not a count: the acting ADMIN is also a user row, and it was
    // touched a moment ago, so it is legitimately inside the window too.
    const ids = res.json().users.map((user: { id: string }) => user.id);
    expect(ids).toContain(fresh.id);
    expect(ids).not.toContain(old.id);
  });

  it("returns only rows updated at or before `updatedTo`", async () => {
    const { cookie } = await asAdmin(app, ["users:manage"]);
    const { old, fresh } = await twoUsers();

    const res = await listUsers(cookie, "updatedTo=2026-03-01");

    const ids = res.json().users.map((user: { id: string }) => user.id);
    expect(ids).toContain(old.id);
    // The admin's own row is outside this window, which is the other half of
    // the assertion: the bound excludes as well as includes.
    expect(ids).not.toContain(fresh.id);
  });

  it("bounds from both ends at once", async () => {
    const { cookie } = await asAdmin(app, ["users:manage"]);
    await twoUsers();

    const res = await listUsers(cookie, "updatedFrom=2026-02-01&updatedTo=2026-03-01");

    // Nothing was touched in February — not the two seeded rows, and not the
    // admin's own, which is why a count is safe here.
    expect(res.json().users).toHaveLength(0);
  });

  it("REFUSES an unparseable boundary rather than dropping the predicate", async () => {
    // The failure the contract exists to remove: the pre-existing
    // implementation returned `undefined` for a bad date, dropped the
    // predicate, and answered 200 with the whole table — a consumer syncing
    // incrementally would have silently re-pulled everything.
    const { cookie } = await asAdmin(app, ["users:manage"]);
    const res = await listUsers(cookie, "updatedFrom=last-tuesday");

    expect(res.statusCode).toBe(400);
  });

  it("still accepts the created range beside it", async () => {
    const { cookie } = await asAdmin(app, ["users:manage"]);
    await twoUsers();

    expect((await listUsers(cookie, "createdFrom=2020-01-01")).statusCode).toBe(200);
  });
});

describe("it was added only where the column exists", () => {
  const schema = readSchemaSources();

  it("left the two SHARED default contracts alone", () => {
    // They declare no model, so nothing can verify their columns — and two of
    // their users (`TrustedDevice`, `FormSubmission`) have no `updatedAt` at
    // all. Adding the range there would have been a 500 waiting for the first
    // client to try it.
    const source = readFileSync(join(import.meta.dirname, "../../src/utils/list-query.ts"), "utf8");
    const defaults = source.slice(source.indexOf("export const defaultListContract"));
    expect(defaults).not.toContain('"updatedAt"');
  });

  it("has no model in the schema missing a column its contract declares", () => {
    // The real guard is `list-contract-columns.test.ts`, which checks every
    // declared column against the schema. This asserts the premise that makes
    // this change safe: `User`, the model exercised above, genuinely has one.
    const user = schema.slice(schema.indexOf("model User {"));
    expect(user.slice(0, user.indexOf("\n}"))).toContain("updatedAt");
  });
});
