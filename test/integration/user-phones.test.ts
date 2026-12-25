import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Contact numbers where they cross into something else (M54 T54.1).
 *
 * The endpoint file covers the surface. This one covers the three boundaries a
 * contact number has, each of which is an acceptance criterion and none of
 * which an endpoint test can reach:
 *
 *  - **AC 6/7** — an address may name one of the caller's own numbers, and
 *    deleting a number must leave the address standing. A delete that reached
 *    the address would be a customer losing where they live because they tidied
 *    up a phone book.
 *  - **AC 8** — the person's own export and erasure both include it, asserted
 *    by running them rather than by reading the classification map.
 *  - **AC 9** — a contact number cannot reach an external provider.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { buildExportBundle } = await import("../../src/services/privacy/export-bundle.js");
const { eraseUserData } = await import("../../src/services/privacy/erasure.service.js");
const { ASSIST_CONTEXT_ITEMS } = await import("../../src/services/assist/types.js");
const { personalData } = await import("../../src/services/privacy/personal-data.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  // The address writer validates its country against the reference table, and
  // that check runs BEFORE the phone-ownership one — without a row here every
  // assertion below would be measuring "unknown country code".
  await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
});

const NUMBER = "+393401234567";

async function userWithPhone() {
  const user = await asUser(app);
  const phone = await prisma.userPhone.create({
    data: { userId: user.id, number: NUMBER, label: "Mobile", isPrimary: true },
  });
  return { user, phone };
}

const addAddress = (cookie: string, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/me/addresses",
    headers: { cookie },
    payload: {
      firstName: "Sara",
      lastName: "Ahmadi",
      address1: "Via Roma 1",
      city: "Milano",
      zip: "20100",
      countryCode: "IT",
      ...payload,
    },
  });

describe("a contact number where it meets an address (M54 T54.1)", () => {
  it("AC6 — an address may name one of the caller's own numbers", async () => {
    const { user, phone } = await userWithPhone();
    const res = await addAddress(user.cookie, { userPhoneId: phone.id });
    expect(res.statusCode).toBe(201);
    expect(res.json().address.userPhoneId).toBe(phone.id);
  });

  it("AC6 — naming ANOTHER person's number is refused", async () => {
    const { phone: strangersPhone } = await userWithPhone();
    const caller = await asUser(app);

    const res = await addAddress(caller.cookie, { userPhoneId: strangersPhone.id });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("not on your list");

    // And nothing was written. A refusal that still created the address would
    // leave the row to be "fixed" later by whoever noticed.
    expect(await prisma.address.count({ where: { userId: caller.id } })).toBe(0);
  });

  it("AC6 — the same refusal applies on UPDATE, not only on create", async () => {
    // The half that gets forgotten: a create-time check with no update-time
    // check is a check somebody walks around with one extra request.
    const { phone: strangersPhone } = await userWithPhone();
    const caller = await asUser(app);
    const address = (await addAddress(caller.cookie, {})).json().address;

    const res = await app.inject({
      method: "PATCH",
      url: `/me/addresses/${address.id}`,
      headers: { cookie: caller.cookie },
      payload: { userPhoneId: strangersPhone.id },
    });
    expect(res.statusCode).toBe(400);

    const after = await prisma.address.findUniqueOrThrow({ where: { id: address.id } });
    expect(after.userPhoneId).toBeNull();
  });

  it("AC7 — deleting the number leaves the address standing, with a null reference", async () => {
    const { user, phone } = await userWithPhone();
    const address = (await addAddress(user.cookie, { userPhoneId: phone.id })).json().address;

    const res = await app.inject({
      method: "DELETE",
      url: `/me/phones/${phone.id}`,
      headers: { cookie: user.cookie },
    });
    expect(res.statusCode).toBe(204);

    // The address is the thing that must survive. `SetNull`, never `Cascade`.
    const after = await prisma.address.findUnique({ where: { id: address.id } });
    expect(after).not.toBeNull();
    expect(after!.userPhoneId).toBeNull();
    expect(after!.address1).toBe("Via Roma 1");
  });

  it("clearing the reference with null is always allowed", async () => {
    const { user, phone } = await userWithPhone();
    const address = (await addAddress(user.cookie, { userPhoneId: phone.id })).json().address;

    const res = await app.inject({
      method: "PATCH",
      url: `/me/addresses/${address.id}`,
      headers: { cookie: user.cookie },
      payload: { userPhoneId: null },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().address.userPhoneId).toBeNull();
  });
});

describe("a contact number as personal data (M54 T54.1)", () => {
  it("AC8 — it appears in the person's own export", async () => {
    const { user } = await userWithPhone();
    const bundle = await buildExportBundle(user.id);

    // Asserted by BUILDING the export, not by reading the classification: the
    // map saying `export: "full"` and the bundle rendering the rows are two
    // different claims, and #693 is the record of them disagreeing.
    expect(JSON.stringify(bundle)).toContain(NUMBER);
  });

  it("AC8 — an erasure takes it with the person", async () => {
    const { user } = await userWithPhone();
    await prisma.$transaction(async (tx) => {
      await eraseUserData(tx, { id: user.id, email: user.email, verifiedEmail: user.email });
    });
    expect(await prisma.userPhone.count({ where: { userId: user.id } })).toBe(0);
  });

  it("AC8 — the classification names it, with its reason", async () => {
    const entry = personalData().UserPhone;
    expect(entry).toBeDefined();
    expect(entry!.holds).toBe("personal");
    // A registry entry with no argument is a registry entry nobody can review.
    expect((entry as { note?: string }).note?.length ?? 0).toBeGreaterThan(30);
  });

  it("AC9 — no external-provider egress vocabulary can reach a contact number", async () => {
    // The provider egress list is a CLOSED vocabulary of facts about CONTENT
    // (D45.4), boot-checked against `personal-data.ts`. Nothing on it names a
    // person's model at all, which is a stronger statement than "the number is
    // excluded": there is no shape in which it could be sent. Pinned here so
    // that widening it to reach a person fails in M54's own suite too.
    // `candidateTerms` are the names of the terms a type may take (F-190): content too.
    expect([...ASSIST_CONTEXT_ITEMS]).toEqual([
      "title",
      "contentType",
      "terms",
      "candidateTerms",
      "locale",
    ]);
    expect([...ASSIST_CONTEXT_ITEMS]).not.toContain("phone");
  });
});
