import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Profile fields, served through the shared contract and in the reader's
 * language (M35 T34.5c).
 *
 * The contract itself is T35.3a's and is tested next door. What this file
 * asserts is the part that is profile fields': that they go out through THAT
 * shape rather than one of their own, that the copy is translatable, that the
 * fallback is the documented one, and that a person reading their own fields
 * sees the set they are actually asked.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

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

const unique = () => Math.random().toString(36).slice(2, 10);

async function declare(cookie: string, body: Record<string, unknown>) {
  const response = await app.inject({
    method: "POST",
    url: "/admin/profile-fields",
    headers: { cookie },
    payload: { type: "text", label: "A field", ...body },
  });
  expect(response.statusCode).toBe(201);
  return response.json().field as { id: string; key: string };
}

async function translate(entityId: string, field: string, locale: string, value: string) {
  await prisma.translation.create({
    data: { entityType: "profileField", entityId, field, locale, value },
  });
}

describe("GET /admin/field-metadata/profile — profile fields speak the reader's language", () => {
  it("returns Farsi copy for ?locale=fa (AC2)", async () => {
    const admin = await asAdmin(app);
    const field = await declare(admin.cookie, {
      key: "national_id",
      label: "National ID",
      helpText: "Ten digits, no dashes.",
    });
    await translate(field.id, "label", "fa", "کد ملی");
    await translate(field.id, "helpText", "fa", "ده رقم، بدون خط تیره.");

    const farsi = await app.inject({
      method: "GET",
      url: "/admin/field-metadata/profile?locale=fa",
      headers: { cookie: admin.cookie },
    });
    expect(farsi.statusCode).toBe(200);
    expect(farsi.json().fields[0]).toMatchObject({
      key: "national_id",
      label: "کد ملی",
      help: "ده رقم، بدون خط تیره.",
    });
  });

  it("falls back to the authored copy when a translation is missing (AC3)", async () => {
    const admin = await asAdmin(app);
    const field = await declare(admin.cookie, {
      key: "national_id",
      label: "National ID",
      helpText: "Ten digits.",
    });
    // Label translated, help not — the fallback is per FIELD, not per row, so a
    // half-finished translation shows the authored help rather than nothing.
    await translate(field.id, "label", "fa", "کد ملی");

    const farsi = await app.inject({
      method: "GET",
      url: "/admin/field-metadata/profile?locale=fa",
      headers: { cookie: admin.cookie },
    });
    expect(farsi.json().fields[0]).toMatchObject({ label: "کد ملی", help: "Ten digits." });
  });

  it("relabels a choice field's options without touching their values", async () => {
    const admin = await asAdmin(app);
    const field = await declare(admin.cookie, {
      key: "shirt",
      type: "select",
      label: "Shirt size",
      config: { options: [{ value: "s", label: "Small" }] },
    });
    await translate(field.id, "options", "fa", JSON.stringify({ s: "کوچک" }));

    const farsi = await app.inject({
      method: "GET",
      url: "/admin/field-metadata/profile?locale=fa",
      headers: { cookie: admin.cookie },
    });
    // The VALUE is what is stored in somebody's account. Translating it would
    // change the answer rather than what the answer is called.
    expect(farsi.json().fields[0].config.options).toEqual([{ value: "s", label: "کوچک" }]);
  });
});

describe("a person reads the fields they are actually asked", () => {
  async function person(roleId?: string) {
    const user = await prisma.user.create({
      data: {
        email: `c-${unique()}@x.com`,
        ...(roleId ? { roleAssignments: { create: { roleId } } } : {}),
      },
    });
    return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  it("narrows to their effective set, with per-person obligation", async () => {
    const admin = await asAdmin(app);
    const accountant = await prisma.role.create({
      data: { key: `r_${unique()}`, name: "Accountant", level: 20 },
    });
    await declare(admin.cookie, { key: "nickname", label: "Nickname" });
    await declare(admin.cookie, {
      key: "vat",
      label: "VAT number",
      involvedRoleIds: [accountant.id],
      requiredRoleIds: [accountant.id],
    });
    await declare(admin.cookie, {
      key: "internal_note",
      label: "Internal note",
      surfaces: ["operator"],
    });

    const outsider = await person();
    const theirs = await app.inject({
      method: "GET",
      url: "/me/profile-fields",
      headers: { cookie: outsider.cookie },
    });
    expect(theirs.statusCode).toBe(200);
    expect(theirs.json().fields.map((f: { key: string }) => f.key)).toEqual(["nickname"]);

    const holder = await person(accountant.id);
    const asked = await app.inject({
      method: "GET",
      url: "/me/profile-fields",
      headers: { cookie: holder.cookie },
    });
    const keys = asked.json().fields.map((f: { key: string }) => f.key);
    expect(keys.sort()).toEqual(["nickname", "vat"]);
    // Obligation is per-person (T34.5b), and that is the ONLY thing that
    // differs between this document and the operator's — not its shape.
    const vat = asked.json().fields.find((f: { key: string }) => f.key === "vat");
    expect(vat.required).toBe(true);
  });

  it("is the same document shape the panel reads (AC1)", async () => {
    const admin = await asAdmin(app);
    await declare(admin.cookie, { key: "nickname", label: "Nickname" });
    const customer = await person();

    const mine = await app.inject({
      method: "GET",
      url: "/me/profile-fields",
      headers: { cookie: customer.cookie },
    });
    const panel = await app.inject({
      method: "GET",
      url: "/admin/field-metadata/profile",
      headers: { cookie: admin.cookie },
    });
    expect(Object.keys(mine.json()).sort()).toEqual(Object.keys(panel.json()).sort());
    expect(Object.keys(mine.json().fields[0]).sort()).toEqual(
      Object.keys(panel.json().fields[0]).sort(),
    );
  });

  it("refuses a signed-out caller", async () => {
    const anonymous = await app.inject({ method: "GET", url: "/me/profile-fields" });
    expect(anonymous.statusCode).toBe(401);
  });
});
