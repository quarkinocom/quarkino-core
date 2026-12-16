import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T14.1 — type-level relation config (reverseRelations + inheritsFrom) + the
// REFERENCE target-type enforcement it relies on.

describe("content-type relation config (T14.1)", () => {
  let app: FastifyInstance;
  let cookie: string;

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
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: H(), payload });

  /** Build country/method/program types + a REFERENCE field on program. */
  async function scaffold() {
    const country = (
      await post("/admin/content-types", { key: "country", name: "Country", kind: "COLLECTION" })
    ).json().contentType;
    const method = (
      await post("/admin/content-types", { key: "method", name: "Method", kind: "COLLECTION" })
    ).json().contentType;
    const program = (
      await post("/admin/content-types", { key: "program", name: "Program", kind: "COLLECTION" })
    ).json().contentType;

    const methodRef = (
      await post("/admin/content-fields", {
        key: "method",
        label: "Method",
        type: "REFERENCE",
        config: { refContentTypeKey: "method" },
      })
    ).json().field;
    const title = (
      await post("/admin/content-fields", { key: "title", label: "Title", type: "TEXT" })
    ).json().field;
    await post(`/admin/content-types/${program.id}/fields`, { fieldId: methodRef.id });
    await post(`/admin/content-types/${program.id}/fields`, { fieldId: title.id });
    return { country, method, program };
  }

  it("sets + returns reverseRelations and inheritsFrom", async () => {
    const { method, program } = await scaffold();

    const res = await patch(`/admin/content-types/${program.id}`, {
      config: { inheritsFrom: { fieldKey: "method" } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().contentType.config).toEqual({ inheritsFrom: { fieldKey: "method" } });

    // a reverse relation on the method type: programs that reference it
    const rev = await patch(`/admin/content-types/${method.id}`, {
      config: {
        reverseRelations: [{ key: "programs", fromTypeKey: "program", fromFieldKey: "method" }],
      },
    });
    expect(rev.statusCode).toBe(200);
    expect(rev.json().contentType.config.reverseRelations[0].key).toBe("programs");

    // read-back persists
    const read = await app.inject({
      method: "GET",
      url: `/admin/content-types/${method.id}`,
      headers: H(),
    });
    expect(read.json().contentType.config.reverseRelations).toHaveLength(1);
  });

  it("rejects a reverse relation naming an unknown type or non-REFERENCE field", async () => {
    const { method } = await scaffold();
    // 422 naming the path INSIDE the array, not a bare 400 (#1099).
    const unknownType = await patch(`/admin/content-types/${method.id}`, {
      config: {
        reverseRelations: [{ key: "x", fromTypeKey: "ghost", fromFieldKey: "method" }],
      },
    });
    expect(unknownType.statusCode).toBe(422);
    expect(unknownType.json().error.details.fields).toHaveProperty(
      "config.reverseRelations[0].fromTypeKey",
    );
    // `title` exists on program but is TEXT, not REFERENCE — a different path,
    // because it is a different half of the same relation.
    const notReference = await patch(`/admin/content-types/${method.id}`, {
      config: {
        reverseRelations: [{ key: "x", fromTypeKey: "program", fromFieldKey: "title" }],
      },
    });
    expect(notReference.statusCode).toBe(422);
    expect(notReference.json().error.details.fields).toHaveProperty(
      "config.reverseRelations[0].fromFieldKey",
    );
  });

  it("rejects inheritsFrom that isn't a REFERENCE field of the type", async () => {
    const { program } = await scaffold();
    for (const fieldKey of ["title", "ghost"]) {
      // `title` is TEXT; `ghost` is no field at all. Both are 422 naming
      // `config.inheritsFrom.fieldKey` since #1099 — one message for the wrong
      // TYPE and one for the missing field would be two answers to one
      // question, and the panel marks the same input either way.
      const res = await patch(`/admin/content-types/${program.id}`, {
        config: { inheritsFrom: { fieldKey } },
      });
      expect(res.statusCode, fieldKey).toBe(422);
      expect(res.json().error.details.fields).toHaveProperty("config.inheritsFrom.fieldKey");
    }
  });

  it("a null config clears relations; default types read back an empty config", async () => {
    const { program } = await scaffold();
    await patch(`/admin/content-types/${program.id}`, {
      config: { inheritsFrom: { fieldKey: "method" } },
    });
    const cleared = await patch(`/admin/content-types/${program.id}`, { config: null });
    expect(cleared.json().contentType.config).toEqual({});
  });

  it("enforces a REFERENCE's target content type at entry write (top-level + GROUP)", async () => {
    const { country, method, program } = await scaffold();

    // a country field on program + a GROUP holding a nested country REFERENCE
    const countryRef = (
      await post("/admin/content-fields", {
        key: "country",
        label: "Country",
        type: "REFERENCE",
        config: { refContentTypeKey: "country" },
      })
    ).json().field;
    const group = (
      await post("/admin/content-fields", {
        key: "links",
        label: "Links",
        type: "GROUP",
        config: {
          subFields: [{ key: "ref", type: "REFERENCE", config: { refContentTypeKey: "country" } }],
        },
      })
    ).json().field;
    await post(`/admin/content-types/${program.id}/fields`, { fieldId: countryRef.id });
    await post(`/admin/content-types/${program.id}/fields`, { fieldId: group.id });

    const aCountry = await prisma.entry.create({
      data: { contentTypeId: country.id, title: "Italy", slug: "italy", data: {} },
    });
    const aMethod = await prisma.entry.create({
      data: { contentTypeId: method.id, title: "Study", slug: "study", data: {} },
    });

    // wrong type (a method where a country is required) → 422, top-level
    const wrong = await post("/admin/entries", {
      contentTypeId: program.id,
      title: "P1",
      slug: "p1",
      data: { country: aMethod.id },
    });
    expect(wrong.statusCode).toBe(422);

    // wrong type nested inside a GROUP → 422
    const wrongGroup = await post("/admin/entries", {
      contentTypeId: program.id,
      title: "P2",
      slug: "p2",
      data: { country: aCountry.id, links: [{ ref: aMethod.id }] },
    });
    expect(wrongGroup.statusCode).toBe(422);

    // correct types → created
    const ok = await post("/admin/entries", {
      contentTypeId: program.id,
      title: "P3",
      slug: "p3",
      data: { country: aCountry.id, links: [{ ref: aCountry.id }] },
    });
    expect(ok.statusCode).toBe(201);
  });
});
