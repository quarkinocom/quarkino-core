import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-280 — a change of a delivery address is traced.
 *   PATCH  /me/addresses/{id}  → docs/endpoints/scenarios/profile/PATCH_me_addresses_id.md
 *   POST   /me/addresses/      → docs/endpoints/scenarios/profile/POST_me_addresses.md
 *   DELETE /me/addresses/{id}  → docs/endpoints/scenarios/profile/DELETE_me_addresses_id.md
 */
vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await prisma.country.createMany({
    data: [{ code: "IT", name: "Italy", isEu: true }],
    skipDuplicates: true,
  });
});

const MILAN = {
  firstName: "Sofia",
  lastName: "Rossi",
  address1: "Via Roma 8",
  city: "Milano",
  countryCode: "IT",
  zip: "20121",
};

describe("PATCH /me/addresses/{id} — F-280: the change history of an address", () => {
  it("🔴 F-280: an edit of the street leaves a change record naming the actor, without the values", async () => {
    const user = await asUser(app);
    const created = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers: { cookie: user.cookie },
      payload: MILAN,
    });
    const id = created.json().address.id as string;
    const res = await app.inject({
      method: "PATCH",
      url: `/me/addresses/${id}`,
      headers: { cookie: user.cookie },
      payload: { address1: "Via Torino 1" },
    });
    expect(res.statusCode, res.body).toBe(200);

    const records = await prisma.changeRecord.findMany({
      where: { targetType: "address", targetId: id },
      include: { fields: true },
      orderBy: { occurredAt: "asc" },
    });
    expect(records.map((r) => r.operation)).toEqual(["CREATE", "UPDATE"]);
    const update = records[1]!;
    expect(update.actorId).toBe(user.id);
    expect(update.fields.map((f) => f.field)).toEqual(["address1"]);
    // An address is personal data an erasure deletes: the history says THAT it changed.
    expect(update.fields[0]!.valuesRecorded).toBe(false);
    expect(update.fields[0]!.newValue).toBeNull();
  });

  it("F-280: deleting an address is recorded too", async () => {
    const user = await asUser(app);
    const a = await prisma.address.create({ data: { userId: user.id, ...MILAN } });
    const res = await app.inject({
      method: "DELETE",
      url: `/me/addresses/${a.id}`,
      headers: { cookie: user.cookie },
    });
    expect(res.statusCode, res.body).toBe(204);
    const gone = await prisma.changeRecord.findMany({
      where: { targetType: "address", targetId: a.id, operation: "DELETE" },
    });
    expect(gone).toHaveLength(1);
    expect(gone[0]!.actorId).toBe(user.id);
  });
});
