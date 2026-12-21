import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Managing an item field-set (M35 T35.2c).
 *
 * The destructive path made loud. Removing an item field takes its values with
 * it — no version history covers a field nobody declares any more — so it is
 * refused by default, the refusal says HOW MANY items it would affect, and the
 * forced path leaves an audit entry naming who chose it.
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

const ITEM_FIELDS = [
  { key: "photographer", label: "Photographer", type: "TEXT" },
  { key: "shot_on", label: "Shot on", type: "DATE" },
];

/** An ALBUM definition with a custom item field-set, plus one entry using it. */
async function albumWithValues(cookie: string, itemValues: Record<string, unknown>) {
  const field = await app.inject({
    method: "POST",
    url: "/admin/content-fields",
    headers: { cookie },
    payload: {
      key: "shots",
      label: "Shots",
      type: "ALBUM",
      config: { assetKind: "IMAGE", itemFields: ITEM_FIELDS },
    },
  });
  expect(field.statusCode).toBe(201);
  const type = await prisma.contentType.create({
    data: { key: `gal-${unique()}`, name: "Gallery", kind: "COLLECTION" },
  });
  await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      slug: `e-${unique()}`,
      title: "One",
      // Written straight to the database: this is about a definition change
      // meeting values that already exist, not about how they got there.
      data: { shots: [{ assetId: "a1", ...itemValues }] },
    },
  });
  return field.json().field.id as string;
}

async function patchField(cookie: string, id: string, body: Record<string, unknown>) {
  return app.inject({
    method: "PATCH",
    url: `/admin/content-fields/${id}`,
    headers: { cookie },
    payload: body,
  });
}

describe("DELETE /admin/content-fields/{id} — removing an item field that holds values", () => {
  it("is refused, and the refusal names how many items (AC1)", async () => {
    const admin = await asAdmin(app);
    const id = await albumWithValues(admin.cookie, { photographer: "Ansel" });

    const refused = await patchField(admin.cookie, id, {
      config: { assetKind: "IMAGE", itemFields: [ITEM_FIELDS[1]] },
    });
    expect(refused.statusCode).toBe(409);
    // The count is what lets an operator judge it. "Some data would be lost"
    // is a warning nobody can act on.
    expect(refused.json().error.message).toMatch(/photographer/);
    expect(refused.json().error.message).toMatch(/1 item/);

    const stored = await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { id } });
    expect((stored.config as { itemFields: unknown[] }).itemFields).toHaveLength(2);
  });

  it("proceeds with the force flag, and audits it (AC2)", async () => {
    const admin = await asAdmin(app);
    const id = await albumWithValues(admin.cookie, { photographer: "Ansel" });

    const forced = await patchField(admin.cookie, id, {
      force: true,
      config: { assetKind: "IMAGE", itemFields: [ITEM_FIELDS[1]] },
    });
    expect(forced.statusCode).toBe(200);
    expect(forced.json().field.config.itemFields).toHaveLength(1);

    const audit = await prisma.auditLog.findFirst({
      where: { action: "content.item_field_removed" },
    });
    expect(audit).toBeTruthy();
    // An irreversible act is answerable to somebody.
    expect(audit?.actorId).toBe(admin.id);
    expect(audit?.metadata).toMatchObject({ removed: ["photographer"], forced: true });
  });

  it("allows removing a field nobody ever answered, with no force", async () => {
    const admin = await asAdmin(app);
    const id = await albumWithValues(admin.cookie, { photographer: "Ansel" });

    // `shot_on` is declared but unanswered — there is nothing to discard, so
    // there is nothing to warn about.
    const removed = await patchField(admin.cookie, id, {
      config: { assetKind: "IMAGE", itemFields: [ITEM_FIELDS[0]] },
    });
    expect(removed.statusCode).toBe(200);
    const audits = await prisma.auditLog.count({ where: { action: "content.item_field_removed" } });
    expect(audits).toBe(0);
  });
});

describe("🔴 F-174 — removing a member nested inside a group", () => {
  const NESTED = [
    { key: "name", label: "Name", type: "TEXT" },
    {
      key: "place",
      label: "Place",
      type: "GROUP",
      config: {
        subFields: [
          { key: "street", label: "Street", type: "TEXT" },
          { key: "city", label: "City", type: "TEXT" },
        ],
      },
    },
  ];

  async function groupWithNestedValues(cookie: string) {
    const field = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: { cookie },
      payload: { key: "stops", label: "Stops", type: "GROUP", config: { subFields: NESTED } },
    });
    expect(field.statusCode, field.payload).toBe(201);
    const type = await prisma.contentType.create({
      data: { key: `grp-${unique()}`, name: "Trip", kind: "COLLECTION" },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: `e-${unique()}`,
        title: "One",
        data: { stops: [{ name: "A", place: [{ street: "Via Roma 1" }] }] },
      },
    });
    return field.json().field.id as string;
  }

  it("is refused with the count, and the path says where", async () => {
    const admin = await asAdmin(app);
    const id = await groupWithNestedValues(admin.cookie);
    const withoutStreet = [
      NESTED[0],
      { ...NESTED[1], config: { subFields: [{ key: "city", label: "City", type: "TEXT" }] } },
    ];

    const refused = await patchField(admin.cookie, id, { config: { subFields: withoutStreet } });
    expect(refused.statusCode, refused.payload).toBe(409);
    expect(refused.json().error.message).toMatch(/place\.street/);
    expect(refused.json().error.message).toMatch(/1 item/);

    const forced = await patchField(admin.cookie, id, {
      force: true,
      config: { subFields: withoutStreet },
    });
    expect(forced.statusCode, forced.payload).toBe(200);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "content.item_field_removed" },
    });
    expect(audit.metadata).toMatchObject({ removed: ["place.street"], forced: true });
  });

  it("lets go of a nested member nobody answered", async () => {
    const admin = await asAdmin(app);
    const id = await groupWithNestedValues(admin.cookie);
    const withoutCity = [
      NESTED[0],
      { ...NESTED[1], config: { subFields: [{ key: "street", label: "Street", type: "TEXT" }] } },
    ];
    const ok = await patchField(admin.cookie, id, { config: { subFields: withoutCity } });
    expect(ok.statusCode, ok.payload).toBe(200);
  });
});

describe("an item field's label speaks the reader's language (AC4)", () => {
  it("returns the translated label from the metadata endpoint", async () => {
    const admin = await asAdmin(app);
    const id = await albumWithValues(admin.cookie, { photographer: "Ansel" });
    const type = await prisma.contentType.findFirstOrThrow();
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: id, required: false, sortOrder: 0 },
    });
    await prisma.translation.create({
      data: {
        entityType: "contentField",
        entityId: id,
        field: "itemLabels",
        locale: "fa",
        value: JSON.stringify({ photographer: "عکاس" }),
      },
    });

    const farsi = await app.inject({
      method: "GET",
      url: `/admin/field-metadata/content/${type.key}?locale=fa`,
      headers: { cookie: admin.cookie },
    });
    expect(farsi.statusCode).toBe(200);
    const itemFields = farsi.json().fields[0].config.itemFields as {
      key: string;
      label: string;
    }[];
    expect(itemFields.find((f) => f.key === "photographer")?.label).toBe("عکاس");
    // The KEY addresses every stored value and is never translated; only what
    // it is called changes. And a field with no translation keeps its authored
    // label rather than going blank.
    expect(itemFields.find((f) => f.key === "shot_on")?.label).toBe("Shot on");
  });
});

describe("PATCH /admin/content-fields/{id} — changes that are not removals", () => {
  it("leaves stored values untouched when the set is reordered (AC3)", async () => {
    const admin = await asAdmin(app);
    const id = await albumWithValues(admin.cookie, {
      photographer: "Ansel",
      shot_on: "1941-11-01",
    });
    const before = await prisma.entry.findFirstOrThrow();

    const reordered = await patchField(admin.cookie, id, {
      config: { assetKind: "IMAGE", itemFields: [ITEM_FIELDS[1], ITEM_FIELDS[0]] },
    });
    expect(reordered.statusCode).toBe(200);

    const after = await prisma.entry.findFirstOrThrow();
    // Items are addressed by KEY, never by the order of their declarations, so
    // reordering is a display decision and nothing more.
    expect(after.data).toEqual(before.data);
  });

  it("allows marking an item field required over existing items (AC5)", async () => {
    const admin = await asAdmin(app);
    const id = await albumWithValues(admin.cookie, { photographer: "Ansel" });

    const tightened = await patchField(admin.cookie, id, {
      config: {
        assetKind: "IMAGE",
        itemFields: [ITEM_FIELDS[0], { ...ITEM_FIELDS[1], required: true }],
      },
    });
    // The documented behaviour: a `required` is a rule about what may be SAVED,
    // not a claim about what is already stored. Refusing the change would mean
    // an instance can never tighten a rule once it has data — the same reading
    // profile fields take (T34.5b).
    expect(tightened.statusCode).toBe(200);

    const stored = await prisma.entry.findFirstOrThrow();
    // Nothing was rewritten, and nothing was refused. The next SAVE of this
    // entry is where the new rule applies.
    expect(stored.data).toEqual({ shots: [{ assetId: "a1", photographer: "Ansel" }] });
  });
});
