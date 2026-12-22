import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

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

const send = (method: "GET" | "PUT" | "PATCH", url: string, cookie?: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    ...(cookie ? { headers: { cookie } } : {}),
    ...(payload === undefined ? {} : { payload }),
  } as never);

async function makeLabel(cookie: string, key: string, name = key) {
  const res = await send("POST" as "GET", "/admin/labels", cookie, { key, name });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; key: string };
}

async function makeEntry(slug: string) {
  const type = await prisma.contentType.create({
    data: { key: `t-${slug}`, name: "T", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: { contentTypeId: type.id, title: slug, slug, urlEncode: `u-${slug}`, data: {} },
  });
}

describe("GET /admin/labels/records/{ownerType}/{ownerId} — #133: the labels on one record", () => {
  it("🔴 #133: lists what is on the record, with its name and whether the caller may apply it", async () => {
    const owner = await asAdmin(app, ["content:manage"]);
    const other = await asAdmin(app, ["content:manage"]);
    const open = await makeLabel(owner.cookie, "routine", "Routine");
    const kept = await makeLabel(owner.cookie, "escalated", "Escalated");
    await makeLabel(owner.cookie, "unused", "Unused");
    const entry = await makeEntry("rec-1");
    for (const label of [open, kept]) {
      expect(
        (await send("PUT", `/admin/labels/${label.key}/on/entries/${entry.id}`, owner.cookie))
          .statusCode,
      ).toBe(200);
    }
    await send("PUT", `/admin/labels/${kept.id}/operators`, owner.cookie, { userIds: [owner.id] });

    const res = await send("GET", `/admin/labels/records/entries/${entry.id}`, other.cookie);
    expect(res.statusCode).toBe(200);
    const rows = res.json().labels as { key: string; displayName: string; canApply: boolean }[];
    // Only what is on the record, and the restricted one is there, flagged.
    expect(rows.map((row) => [row.key, row.displayName, row.canApply])).toEqual([
      ["escalated", "Escalated", false],
      ["routine", "Routine", true],
    ]);
  });

  it("404 for a record that is not there, 400 for an unknown kind of record, 403 without the desk, 401 without a session", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    expectError(
      await send("GET", "/admin/labels/records/entries/clnever00000000000000000", admin.cookie),
      404,
    );
    expectError(await send("GET", "/admin/labels/records/nonsense/x", admin.cookie), 400);
    const entry = await makeEntry("rec-2");
    const without = await asAdminWithout(app, "content:manage");
    expectError(
      await send("GET", `/admin/labels/records/entries/${entry.id}`, without.cookie),
      403,
    );
    expectError(await send("GET", `/admin/labels/records/entries/${entry.id}`), 401);
  });
});

describe("PATCH /admin/labels/{id} — #133: renaming a label", () => {
  it("🔴 #133: renames it, names it in another language, keeps the key, and audits it", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    const label = await makeLabel(admin.cookie, "escalated", "Escalated");

    const res = await send("PATCH", `/admin/labels/${label.id}`, admin.cookie, {
      name: "Escalated to a manager",
      translations: { fa: { name: "ارجاع شده" } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      key: "escalated",
      name: "Escalated to a manager",
      translations: { fa: "ارجاع شده" },
      canApply: true,
    });
    expect((await prisma.label.findUniqueOrThrow({ where: { id: label.id } })).key).toBe(
      "escalated",
    );

    // The list reads the name in the language it is asked in.
    const fa = await send("GET", "/admin/labels?locale=fa", admin.cookie);
    expect(fa.json().labels[0]).toMatchObject({
      name: "Escalated to a manager",
      displayName: "ارجاع شده",
    });

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { targetId: label.id, action: "label.write" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit.metadata).toMatchObject({
      operation: "update",
      before: { name: "Escalated" },
      after: { name: "Escalated to a manager" },
      translatedLocales: ["fa"],
    });
  });

  it("changes nothing when one of the languages is refused", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    const label = await makeLabel(admin.cookie, "routine", "Routine");
    const res = await send("PATCH", `/admin/labels/${label.id}`, admin.cookie, {
      name: "New name",
      translations: { xx: { name: "nope" } },
    });
    expect(res.statusCode).toBe(422);
    expect((await prisma.label.findUniqueOrThrow({ where: { id: label.id } })).name).toBe(
      "Routine",
    );
  });

  it("refuses a body that names anything but the name and its translations, and an empty one", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    const label = await makeLabel(admin.cookie, "routine");
    expectError(
      await send("PATCH", `/admin/labels/${label.id}`, admin.cookie, { key: "renamed" }),
      400,
    );
    expectError(await send("PATCH", `/admin/labels/${label.id}`, admin.cookie, {}), 400);
  });

  it("404 for an unknown label, 403 without the labels gate, 401 without a session", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    expectError(
      await send("PATCH", "/admin/labels/clnever00000000000000000", admin.cookie, { name: "X" }),
      404,
    );
    const without = await asAdminWithout(app, "content:manage");
    const label = await makeLabel(admin.cookie, "routine");
    expectError(
      await send("PATCH", `/admin/labels/${label.id}`, without.cookie, { name: "X" }),
      403,
    );
    expectError(await send("PATCH", `/admin/labels/${label.id}`, undefined, { name: "X" }), 401);
  });

  it("takes the translations with the label when it is deleted", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    const label = await makeLabel(admin.cookie, "routine");
    await send("PATCH", `/admin/labels/${label.id}`, admin.cookie, {
      translations: { fa: { name: "عادی" } },
    });
    expect(
      await prisma.translation.count({ where: { entityType: "label", entityId: label.id } }),
    ).toBe(1);
    await app.inject({
      method: "DELETE",
      url: `/admin/labels/${label.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(
      await prisma.translation.count({ where: { entityType: "label", entityId: label.id } }),
    ).toBe(0);
  });
});
