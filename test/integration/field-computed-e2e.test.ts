import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A field whose value is derived, end to end (M58 T58.5, #191).
 *
 * The unit file asserts the calculator. This file asserts the two claims only a
 * real request can make, and both are security claims:
 *
 *   🔒 AC 2 — a client that submits a plausible-but-wrong total is REFUSED, and
 *   the stored value is the computed one. A computed total the client may set
 *   is not a computed total; it is a total with an extra field on the form that
 *   happens to be ignored most of the time, and the day it is not ignored
 *   nothing says so.
 *
 *   🔒 AC 5 — a computed field does not become an oracle for an input the actor
 *   may not read. This is the composition of T58.3 and T58.5 and it is the most
 *   subtle leak in the milestone: `salary` is withheld, `salary_band` is
 *   computed from it, and reading the band is reading the salary to within a
 *   band.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../helpers/actors.js");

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

async function attach(
  cookie: string,
  typeId: string,
  fieldId: string,
  extra: Record<string, unknown> = {},
) {
  return app.inject({
    method: "POST",
    url: `/admin/content-types/${typeId}/fields`,
    headers: { cookie },
    payload: { fieldId, ...extra },
  });
}

/** `first` + `last` → `full`, and a restricted `salary` with a computed `band`. */
async function seed() {
  const admin = await asAdmin(app);
  const type = await prisma.contentType.create({
    data: { key: "person", name: "Person", kind: "COLLECTION" },
  });
  const ids: Record<string, string> = {};
  for (const [key, label, fieldType] of [
    ["first", "First", "TEXT"],
    ["last", "Last", "TEXT"],
    ["full", "Full name", "TEXT"],
    ["salary", "Salary", "NUMBER"],
    ["band", "Band", "NUMBER"],
  ] as const) {
    const created = await prisma.contentFieldDefinition.create({
      data: { key, label, type: fieldType },
    });
    ids[key] = created.id;
  }

  for (const key of ["first", "last", "salary"]) {
    const res = await attach(
      admin.cookie,
      type.id,
      ids[key]!,
      key === "salary" ? { readPermission: "orders.view" } : {},
    );
    expect(res.statusCode, res.payload).toBe(200);
  }
  const full = await attach(admin.cookie, type.id, ids.full!, {
    computed: { op: "concat", args: [{ field: "first" }, " ", { field: "last" }] },
  });
  expect(full.statusCode, full.payload).toBe(200);
  const band = await attach(admin.cookie, type.id, ids.band!, {
    computed: { op: "sum", args: [{ field: "salary" }] },
  });
  expect(band.statusCode, band.payload).toBe(200);

  return { admin, type, ids };
}

describe("a derived field (T58.5)", () => {
  it("computes on write, and the stored value is the computed one", async () => {
    const { admin, type } = await seed();

    const created = await app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: { cookie: admin.cookie },
      payload: {
        contentTypeId: type.id,
        title: "Ada",
        slug: "ada",
        data: { first: "Ada", last: "Lovelace", salary: 90000 },
      },
    });

    expect(created.statusCode, created.payload).toBe(201);
    expect(created.json().entry.data.full).toBe("Ada Lovelace");
    expect(created.json().entry.data.band).toBe(90000);
  });

  it("🔒 AC 2 — a submitted value is REFUSED, and never becomes the stored one", async () => {
    const { admin, type } = await seed();

    const res = await app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: { cookie: admin.cookie },
      payload: {
        contentTypeId: type.id,
        title: "Ada",
        slug: "ada",
        // Plausible, and wrong. This is the whole attack: a client that has
        // worked out the formula and disagrees with it by one digit.
        data: { first: "Ada", last: "Lovelace", full: "Grace Hopper", salary: 1 },
      },
    });

    expect(res.statusCode).toBe(422);
    expect(JSON.stringify(res.json())).toContain("full");
    expect(await prisma.entry.count()).toBe(0);
  });

  it("AC 3 — an input that changes recomputes, and history is NOT rewritten", async () => {
    const { admin, type } = await seed();
    const created = await app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: { cookie: admin.cookie },
      payload: {
        contentTypeId: type.id,
        title: "Ada",
        slug: "ada",
        data: { first: "Ada", last: "Lovelace", salary: 1 },
      },
    });
    const id = created.json().entry.id as string;

    const updated = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${id}`,
      headers: { cookie: admin.cookie },
      payload: { data: { first: "Augusta", last: "King", salary: 2 } },
    });
    expect(updated.statusCode, updated.payload).toBe(200);
    expect(updated.json().entry.data.full).toBe("Augusta King");

    // The version snapshot taken before the edit still says what was true then.
    // A stored computed value is a RECORD, and rewriting one would change what
    // a published page said retroactively, for every reader — including the
    // ones who already acted on it.
    const versions = await prisma.entryVersion.findMany({
      where: { entryId: id },
      orderBy: { createdAt: "asc" },
    });
    const first = versions[0]?.data as { full?: string } | undefined;
    expect(first?.full, "a past version must not be recomputed").toBe("Ada Lovelace");
  });

  it("🔒 AC 5 — a computed field does not leak the input its reader may not see", async () => {
    const { admin, type } = await seed();
    await app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: { cookie: admin.cookie },
      payload: {
        contentTypeId: type.id,
        title: "Ada",
        slug: "ada",
        data: { first: "Ada", last: "Lovelace", salary: 90000 },
      },
    });
    const entry = await prisma.entry.findFirstOrThrow({ where: { slug: "ada" } });

    const stranger = await asAdminWithCapability(app, ["content:manage"]);
    const res = await app.inject({
      method: "GET",
      url: `/admin/entries/${entry.id}`,
      headers: { cookie: stranger.cookie },
    });

    expect(res.statusCode, res.payload).toBe(200);
    const data = res.json().entry.data as Record<string, unknown>;
    expect("salary" in data, "the restricted input itself").toBe(false);
    expect(
      "band" in data,
      "the DERIVED field leaks the input: reading the band is reading the salary to within a band",
    ).toBe(false);
    // …and what does not depend on it is still there, so the rule is a closure
    // and not a blanket refusal of computed fields.
    expect(data.full).toBe("Ada Lovelace");
  });

  it("🔴 AC 4 / AC 7 — a cycle and a type error are refused when the FIELD is attached", async () => {
    const admin = await asAdmin(app);
    const type = await prisma.contentType.create({
      data: { key: "broken", name: "Broken", kind: "COLLECTION" },
    });
    const note = await prisma.contentFieldDefinition.create({
      data: { key: "note", label: "Note", type: "TEXT" },
    });
    const total = await prisma.contentFieldDefinition.create({
      data: { key: "total", label: "Total", type: "NUMBER" },
    });
    expect((await attach(admin.cookie, type.id, note.id)).statusCode).toBe(200);

    // A `sum` over a text field. Caught now, when an operator is present.
    const typeError = await attach(admin.cookie, type.id, total.id, {
      computed: { op: "sum", args: [{ field: "note" }] },
    });
    expect(typeError.statusCode).toBe(422);
    expect(JSON.stringify(typeError.json())).toContain("note");

    // …and a field computed from itself.
    const selfRef = await attach(admin.cookie, type.id, total.id, {
      computed: { op: "sum", args: [{ field: "total" }] },
    });
    expect(selfRef.statusCode).toBe(422);
    expect(await prisma.contentTypeField.count({ where: { fieldId: total.id } })).toBe(0);
  });

  it("AC 8 — the metadata marks it computed, with its inputs, and read-only", async () => {
    const { admin, type } = await seed();

    const res = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/content/${type.key}`,
      headers: { cookie: admin.cookie },
    });

    expect(res.statusCode, res.payload).toBe(200);
    const fields = res.json().fields as {
      key: string;
      computedFrom: string[] | null;
      readOnly: boolean;
    }[];
    const full = fields.find((field) => field.key === "full");
    expect(full?.computedFrom).toEqual(["first", "last"]);
    // A panel that knows nothing about computation still renders it uneditable
    // rather than offering an input whose value the server will overwrite.
    expect(full?.readOnly).toBe(true);
    // …and an entered field is not marked.
    expect(fields.find((field) => field.key === "first")?.computedFrom).toBeNull();
    // The EXPRESSION is not served: a panel needs to know what to watch, not
    // the shape of a calculator that is deliberately allowed to change.
    expect(res.payload).not.toContain('"op"');
  });
});
