import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A text field's check digit (`config.checksum`): a generic algorithm named on
 * the definition, checked wherever the text type is answered.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

const declare = (cookie: string, body: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/admin/profile-fields",
    headers: { cookie },
    payload: { key: "id_number", type: "text", label: "Identity number", ...body },
  });

const answer = (cookie: string, value: string) =>
  app.inject({
    method: "PATCH",
    url: "/me/profile",
    headers: { cookie },
    payload: { metadata: { id_number: value } },
  });

describe("POST /admin/profile-fields — a text field's checksum", () => {
  it("stores a known algorithm with the definition", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await declare(admin.cookie, { config: { checksum: "mod11_descending" } });
    expect(res.statusCode, res.body).toBe(201);
    const row = await expectPersisted("profileFieldDefinition", { key: "id_number" });
    expect(row.config).toMatchObject({ checksum: "mod11_descending" });
  });

  it("refuses an algorithm it does not know, at config.checksum", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await declare(admin.cookie, { config: { checksum: "mod97" } });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.details.fields).toHaveProperty("config.checksum");
    expect(await prisma.profileFieldDefinition.count()).toBe(0);
  });

  it("refuses one on a type that does not take it", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const res = await declare(admin.cookie, { type: "number", config: { checksum: "luhn" } });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.details.fields).toHaveProperty("config.checksum");
  });
});

describe("PATCH /me/profile — a value is checked against its field's checksum", () => {
  it("refuses a mistyped number by field, stores a right one", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    expect(
      (await declare(admin.cookie, { config: { checksum: "mod11_descending" } })).statusCode,
    ).toBe(201);
    const me = await asUser(app);

    const bad = await answer(me.cookie, "0013542894");
    expect(bad.statusCode, bad.body).toBe(422);
    expect(bad.json().error.details.fields.id_number).toBe(
      "This number is not valid: check its digits.",
    );

    const good = await answer(me.cookie, "0013542893");
    expect(good.statusCode, good.body).toBe(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
    expect(row.metadata).toMatchObject({ id_number: "0013542893" });
  });

  it("reads Persian and Arabic digits, and stores the number in ASCII digits", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await declare(admin.cookie, { config: { checksum: "mod11_descending", pattern: "^\\d{10}$" } });
    const me = await asUser(app);

    const persian = await answer(me.cookie, "۰۰۱۳۵۴۲۸۹۳");
    expect(persian.statusCode, persian.body).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).metadata).toMatchObject({
      id_number: "0013542893",
    });

    const arabic = await answer(me.cookie, "٠٠١٣٥٤٢٨٩٣");
    expect(arabic.statusCode, arabic.body).toBe(200);
  });

  it("refuses what is not a number at all", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await declare(admin.cookie, { config: { checksum: "luhn" } });
    const me = await asUser(app);
    const res = await answer(me.cookie, "4111-1111-1111-1111");
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.details.fields.id_number).toBe(
      "This number is not valid: check its digits.",
    );
    expect((await answer(me.cookie, "4111111111111111")).statusCode).toBe(200);
  });

  it("leaves a field with no checksum as it was", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await declare(admin.cookie, {});
    const me = await asUser(app);
    expect((await answer(me.cookie, "0013542894")).statusCode).toBe(200);
  });

  it("clears with an empty answer, as every text field does", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    await declare(admin.cookie, { config: { checksum: "mod11_descending" } });
    const me = await asUser(app);
    expect((await answer(me.cookie, "")).statusCode).toBe(200);
  });
});
