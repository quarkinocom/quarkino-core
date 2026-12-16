import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InjectBody } from "../helpers/http.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

function caseConfig(guestTracking: boolean) {
  return {
    case: {
      enabled: true,
      label: "Migration case",
      formSlug: "intake",
      statuses: ["draft", "submitted", "approved"],
      initialStatus: "draft",
      transitions: { draft: ["submitted"], submitted: ["approved"] },
      guestTracking,
    },
  };
}

describe("customer cases /me/cases (M22 T22.3)", () => {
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

  async function customer(email = `c-${Math.random().toString(36).slice(2)}@x.com`) {
    const u = await prisma.user.create({ data: { email, role: "CUSTOMER" } });
    return { id: u.id, email, cookie: `access_token=${app.jwt.sign({ userId: u.id })}` };
  }

  async function intakeForm() {
    const nameField = await prisma.formFieldDefinition.create({
      data: {
        key: `full_name_${Math.random().toString(36).slice(2)}`,
        label: "Full name",
        type: "TEXT",
        requiredByDefault: true,
      },
    });
    await prisma.form.create({
      data: {
        slug: "intake",
        title: "Intake",
        status: "PUBLISHED",
        fields: { create: [{ fieldId: nameField.id, sortOrder: 0, required: true }] },
      },
    });
    return nameField.key;
  }

  async function caseEntry(guestTracking = true) {
    const type = await prisma.contentType.create({
      data: {
        key: `program-${Math.random().toString(36).slice(2)}`,
        name: "Program",
        kind: "COLLECTION",
        config: caseConfig(guestTracking),
      },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Study visa",
        slug: `study-${Math.random().toString(36).slice(2)}`,
        status: "PUBLISHED",
        data: {},
      },
    });
    return { type, entry };
  }

  const create = (cookie: string, body: InjectBody) =>
    app.inject({ method: "POST", url: "/me/cases", headers: { cookie }, payload: body });

  it("creates → edits → submits a case, notifying + writing a feed row", async () => {
    const nameKey = await intakeForm();
    const { type, entry } = await caseEntry();
    const c = await customer();

    const created = await create(c.cookie, {
      type: type.key,
      slug: entry.slug,
      data: { [nameKey]: "Ada" },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect(created.json().status).toBe("draft");

    // edit while draft
    const patched = await app.inject({
      method: "PATCH",
      url: `/me/cases/${id}`,
      headers: { cookie: c.cookie },
      payload: { data: { [nameKey]: "Ada Lovelace" } },
    });
    expect(patched.statusCode).toBe(200);

    // submit
    const submitted = await app.inject({
      method: "POST",
      url: `/me/cases/${id}/submit`,
      headers: { cookie: c.cookie },
    });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json().status).toBe("submitted");
    expect(submitted.json().trackingCode).toMatch(/^CASE-/);
    // The customer email, the ops copy, and — since M41 T41.3b — the inbox row,
    // all from ONE event rather than an event plus a direct write. `notify` is
    // mocked here, so this asserts the event and the id the inbox row's `data`
    // is built from.
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "case.submitted",
      expect.objectContaining({ caseId: expect.any(String) }),
      expect.anything(),
    );
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "case.submitted.ops",
      expect.anything(),
      expect.anything(),
    );

    // can't edit after submit
    const late = await app.inject({
      method: "PATCH",
      url: `/me/cases/${id}`,
      headers: { cookie: c.cookie },
      payload: { data: { [nameKey]: "x" } },
    });
    expect(late.statusCode).toBe(409);
  });

  it("rejects invalid data (422) and a non-case entry (400)", async () => {
    await intakeForm();
    const { type, entry } = await caseEntry();
    const c = await customer();
    expect(
      (await create(c.cookie, { type: type.key, slug: entry.slug, data: {} })).statusCode,
    ).toBe(422);

    const plain = await prisma.contentType.create({
      data: { key: `plain-${Math.random().toString(36).slice(2)}`, name: "P", kind: "COLLECTION" },
    });
    const pe = await prisma.entry.create({
      data: { contentTypeId: plain.id, title: "x", slug: "x", status: "PUBLISHED", data: {} },
    });
    expect((await create(c.cookie, { type: plain.key, slug: pe.slug, data: {} })).statusCode).toBe(
      400,
    );
  });

  it("scopes cases to their owner (a foreign case is 404)", async () => {
    const nameKey = await intakeForm();
    const { type, entry } = await caseEntry();
    const a = await customer();
    const b = await customer();
    const id = (
      await create(a.cookie, { type: type.key, slug: entry.slug, data: { [nameKey]: "Ada" } })
    ).json().id as string;
    expect(
      (await app.inject({ method: "GET", url: `/me/cases/${id}`, headers: { cookie: b.cookie } }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: `/me/cases/${id}`, headers: { cookie: a.cookie } }))
        .statusCode,
    ).toBe(200);
  });

  it("public tracking respects the guestTracking toggle + owner email", async () => {
    const nameKey = await intakeForm();
    const { type, entry } = await caseEntry(true);
    const c = await customer("owner@x.com");
    const id = (
      await create(c.cookie, { type: type.key, slug: entry.slug, data: { [nameKey]: "Ada" } })
    ).json().id as string;
    await app.inject({
      method: "POST",
      url: `/me/cases/${id}/submit`,
      headers: { cookie: c.cookie },
    });
    const code = (
      await app.inject({ method: "GET", url: `/me/cases/${id}`, headers: { cookie: c.cookie } })
    ).json().trackingCode as string;

    const track = (body: InjectBody) =>
      app.inject({ method: "POST", url: "/cases/track", payload: body });
    expect((await track({ trackingCode: code, email: "owner@x.com" })).statusCode).toBe(200);
    expect((await track({ trackingCode: code, email: "wrong@x.com" })).statusCode).toBe(404);

    // a login-only case type → tracking is 404 even with the right pair
    const nameKey2 = nameKey;
    const { type: t2, entry: e2 } = await caseEntry(false);
    const c2 = await customer("owner2@x.com");
    const id2 = (
      await create(c2.cookie, { type: t2.key, slug: e2.slug, data: { [nameKey2]: "Bob" } })
    ).json().id as string;
    const code2 = (
      await app.inject({ method: "GET", url: `/me/cases/${id2}`, headers: { cookie: c2.cookie } })
    ).json().trackingCode as string;
    expect((await track({ trackingCode: code2, email: "owner2@x.com" })).statusCode).toBe(404);
  });
});
