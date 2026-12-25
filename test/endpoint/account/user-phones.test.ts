import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A person's contact numbers (M54 T54.1, #557).
 *
 * ## The two assertions this file exists for
 *
 * **AC 1** — two different people store the SAME number and both are kept. That
 * is the case the milestone was raised for: `User.phone` is `@unique` across
 * the instance, so a household landline could be held by exactly one of the two
 * people who live there, and the second one's save failed on a form that never
 * mentioned phone numbers.
 *
 * **AC 2** — `User.phone` is untouched. The plausible wrong implementation of
 * this task "simplifies" by making the login identifier the primary contact
 * row, which merges the two jobs again and is the entire defect. The strongest
 * evidence for that is the EXISTING auth suite still passing unchanged, so what
 * is asserted here is narrower and complementary: that the column and its
 * uniqueness are still what they were, and that a contact number does not
 * become a way to log in.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectPersisted, expectGone, expectRowCount } = await import("../../helpers/round-trip.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");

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

const SHARED_LANDLINE = "+390212345678";

const list = (cookie: string) =>
  app.inject({ method: "GET", url: "/me/phones", headers: { cookie } });

const add = (cookie: string, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/me/phones", headers: { cookie }, payload });

const patch = (cookie: string, id: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PATCH", url: `/me/phones/${id}`, headers: { cookie }, payload });

const makePrimary = (cookie: string, id: string) =>
  app.inject({ method: "POST", url: `/me/phones/${id}/primary`, headers: { cookie } });

const remove = (cookie: string, id: string) =>
  app.inject({ method: "DELETE", url: `/me/phones/${id}`, headers: { cookie } });

describe("contact numbers (M54 T54.1)", () => {
  // --- AC 1: the motivating case, and the first test ------------------------

  it("AC1 — two people may store the SAME number, and both are kept", async () => {
    const flatmate = await asUser(app);
    const housemate = await asUser(app);

    const first = await add(flatmate.cookie, { number: SHARED_LANDLINE, label: "Home" });
    const second = await add(housemate.cookie, { number: SHARED_LANDLINE, label: "Home" });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);

    // Both rows really exist, and they are two rows rather than one shared one.
    const rows = await prisma.userPhone.findMany({ where: { number: SHARED_LANDLINE } });
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.userId))).toEqual(new Set([flatmate.id, housemate.id]));
  });

  it("AC1 — the same person may NOT store one number twice, and is told why", async () => {
    const user = await asUser(app);
    expect((await add(user.cookie, { number: SHARED_LANDLINE })).statusCode).toBe(201);

    const again = await add(user.cookie, { number: SHARED_LANDLINE });
    expect(again.statusCode).toBe(400);
    // The refusal names the PER-PERSON rule. Asserted on the rendered message
    // rather than on a key, because the envelope resolves the catalogue before
    // it answers and the message is what a person actually reads — a message
    // saying the number is "in use" would describe the instance-wide constraint
    // this model exists not to have, and would be read as "somebody else has it".
    expect(again.json().error.message).toBe("That number is already on your list.");
  });

  it("AC1 — punctuation does not create a second row", async () => {
    const user = await asUser(app);
    await add(user.cookie, { number: "+39 02 1234 5678" });
    const again = await add(user.cookie, { number: "+390212345678" });
    // Same number, written the two ways a person actually types it. The
    // normalisation happens before the uniqueness check or this passes.
    expect(again.statusCode).toBe(400);
  });

  // --- AC 2: the identity column is not touched ----------------------------

  it("AC2 — storing a contact number leaves User.phone exactly as it was", async () => {
    const user = await asUser(app, { phone: "+393401110000", phoneVerifiedAt: new Date() });

    await add(user.cookie, { number: SHARED_LANDLINE });

    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.phone).toBe("+393401110000");
    expect(after.phoneVerifiedAt).not.toBeNull();
  });

  it("AC2 — a contact number does not become a login identifier", async () => {
    // The uniqueness that governs signing in still lives on `users.phone`, and
    // a contact row does not participate in it. Somebody else registering with
    // that number as their LOGIN identity must still succeed, because the two
    // columns are two facts.
    const owner = await asUser(app);
    await add(owner.cookie, { number: SHARED_LANDLINE });

    const other = await prisma.user.create({
      data: { email: "someone.else@example.com", phone: SHARED_LANDLINE, role: "CUSTOMER" },
    });
    expect(other.phone).toBe(SHARED_LANDLINE);
  });

  it("AC2 — the login identifier stays unique across the instance", async () => {
    await prisma.user.create({
      data: { email: "first@example.com", phone: "+393409990000", role: "CUSTOMER" },
    });
    await expect(
      prisma.user.create({
        data: { email: "second@example.com", phone: "+393409990000", role: "CUSTOMER" },
      }),
    ).rejects.toThrow();
  });

  // --- AC 3: E.164, and a refusal that names the format --------------------

  it("AC3 — stores the E.164 form, whatever punctuation was typed", async () => {
    const user = await asUser(app);
    const res = await add(user.cookie, { number: "+39 340 123 4567" });
    expect(res.statusCode).toBe(201);
    expect(res.json().phone.number).toBe("+393401234567");
  });

  it("stores the E.164 form of a number typed in Persian or Arabic digits", async () => {
    const user = await asUser(app);
    const persian = await add(user.cookie, { number: "+۳۹ ۳۴۰ ۱۲۳ ۴۵۶۷" });
    expect(persian.statusCode, persian.body).toBe(201);
    expect(persian.json().phone.number).toBe("+393401234567");
    const row = await prisma.userPhone.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.number).toBe("+393401234567");
    const arabic = await add(user.cookie, { number: "+٣٩٠٢١٢٣٤٥٦٧٨" });
    expect(arabic.statusCode, arabic.body).toBe(201);
    expect(arabic.json().phone.number).toBe("+390212345678");
  });

  it("AC3 — refuses a number with no country code, NAMING the expected format", async () => {
    const user = await asUser(app);
    const res = await add(user.cookie, { number: "3401234567" });
    expect(res.statusCode).toBe(400);
    // It must say what to DO. "Invalid phone number" tells somebody who typed
    // their number the way their own phone displays it nothing at all.
    expect(res.json().error.message).toContain("country code");
    expect(res.json().error.message).toContain("+393401234567");
  });

  // --- AC 4: at most one primary, swapped atomically -----------------------

  it("AC4 — the first number is primary without being asked", async () => {
    const user = await asUser(app);
    const res = await add(user.cookie, { number: "+393401234567" });
    expect(res.json().phone.isPrimary).toBe(true);
  });

  it("AC4 — making one primary clears the previous one", async () => {
    const user = await asUser(app);
    const first = (await add(user.cookie, { number: "+393401234567" })).json().phone;
    const second = (await add(user.cookie, { number: "+393407654321" })).json().phone;
    expect(second.isPrimary).toBe(false);

    expect((await makePrimary(user.cookie, second.id)).statusCode).toBe(200);

    const rows = await prisma.userPhone.findMany({ where: { userId: user.id } });
    expect(rows.filter((r) => r.isPrimary).map((r) => r.id)).toEqual([second.id]);
    expect(rows.find((r) => r.id === first.id)!.isPrimary).toBe(false);
  });

  it("AC4 — a primary swap never touches another person's rows", async () => {
    // The swap is one statement over `WHERE user_id = …`. A statement that
    // forgot the predicate would clear everybody's primary and this is the only
    // assertion that would notice.
    const user = await asUser(app);
    const stranger = await asUser(app);
    const strangerPhone = (await add(stranger.cookie, { number: "+393405550000" })).json().phone;

    const mine = (await add(user.cookie, { number: "+393401234567" })).json().phone;
    await makePrimary(user.cookie, mine.id);

    const after = await prisma.userPhone.findUniqueOrThrow({ where: { id: strangerPhone.id } });
    expect(after.isPrimary).toBe(true);
  });

  it("AC4 — deleting the primary promotes another, never leaving a list with none", async () => {
    const user = await asUser(app);
    const first = (await add(user.cookie, { number: "+393401234567" })).json().phone;
    await add(user.cookie, { number: "+393407654321" });

    expect((await remove(user.cookie, first.id)).statusCode).toBe(204);

    const rows = await prisma.userPhone.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.isPrimary).toBe(true);
  });

  // --- AC 5: no numbers is an empty list ------------------------------------

  it("AC5 — a person with no numbers gets an empty page, not a 404", async () => {
    const user = await asUser(app);
    const res = await list(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().phones).toEqual([]);
    // Paginated on the address book's precedent, so the empty answer still
    // carries its metadata rather than being a bare array.
    expect(res.json().total).toBe(0);
  });

  it("lists the primary first, and pages like every other list (#531)", async () => {
    const user = await asUser(app);
    await add(user.cookie, { number: "+393401234567" });
    const second = (await add(user.cookie, { number: "+393407654321" })).json().phone;
    await makePrimary(user.cookie, second.id);

    const res = await list(user.cookie);
    expect(res.json().phones[0]!.id).toBe(second.id);
    expect(res.json()).toMatchObject({ total: 2, page: 1 });

    const paged = await app.inject({
      method: "GET",
      url: "/me/phones?page=2&pageSize=1",
      headers: { cookie: user.cookie },
    });
    expect(paged.json().phones).toHaveLength(1);
    expect(paged.json().total).toBe(2);
  });

  it("refuses an unauthenticated caller on every verb", async () => {
    expect((await app.inject({ method: "GET", url: "/me/phones" })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/me/phones",
          payload: { number: "+393401234567" },
        })
      ).statusCode,
    ).toBe(401);
    expect((await app.inject({ method: "DELETE", url: "/me/phones/whatever" })).statusCode).toBe(
      401,
    );
  });

  it("cannot read, edit or delete somebody else's number", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const phone = (await add(owner.cookie, { number: "+393401234567" })).json().phone;

    // 404 rather than 403: the stranger must not learn the id names anything.
    expect((await patch(stranger.cookie, phone.id, { label: "x" })).statusCode).toBe(404);
    expect((await makePrimary(stranger.cookie, phone.id)).statusCode).toBe(404);
    expect((await remove(stranger.cookie, phone.id)).statusCode).toBe(404);
    expect((await list(stranger.cookie)).json().phones).toEqual([]);
  });

  // --- AC 10: verification is a declaration, not an omission ---------------

  it("AC10 — verifiedAt is exposed and is always null in this milestone", async () => {
    const user = await asUser(app);
    const res = await add(user.cookie, { number: "+393401234567" });
    // The field is present so a client can render the distinction the day a
    // verification flow exists; nothing in M54 sets it.
    expect(res.json().phone).toHaveProperty("verifiedAt");
    expect(res.json().phone.verifiedAt).toBeNull();
  });
});

/**
 * ─── The endpoint contract (M30 T30.185) ─────────────────────────────────────
 *
 * The block above covers #794's criteria 1, 2, 3, 4 and 6 against M54 T54.1, and
 * none of it is repeated. 🔴 Its title has no em dash, and
 * `_meta/conventions.test.ts` reads a file's endpoints out of its `describe`
 * titles by splitting on one — so eighteen tests across five endpoints
 * registered as covering nothing, and the bundle's "Current state" counted all
 * five as reached.
 *
 * AC 5 — an address surviving the deletion of the number it names — was proved
 * only in `test/integration/user-phones.test.ts`. B-AC2 asks for it at the
 * endpoint level, so it is asserted here through the routes rather than moved.
 */

const PHONE_KEYS = ["id", "isPrimary", "label", "number", "verifiedAt"];

const listWith = (cookie: string, query: string) =>
  app.inject({ method: "GET", url: `/me/phones${query}`, headers: { cookie } });

const addAddressNaming = (cookie: string, userPhoneId: string) =>
  app.inject({
    method: "POST",
    url: "/me/addresses",
    headers: { cookie },
    payload: {
      firstName: "Sofia",
      lastName: "Rossi",
      address1: "Via Roma 8",
      city: "Milano",
      countryCode: "IT",
      zip: "20121",
      userPhoneId,
    },
  });

describe("GET /me/phones/ — the numbers a person has", () => {
  it("S1 200 — the exact row shape, and the page meta beside it", async () => {
    const user = await asUser(app);
    await add(user.cookie, { number: "+393401234567", label: "Mobile" });

    const body = (await list(user.cookie)).json();
    expect(Object.keys(body.phones[0]).sort()).toEqual(PHONE_KEYS);
    expect(body).toMatchObject({ total: 1, page: 1 });
  });

  it("S2 200 🔴 — the total is scoped as well as the rows", async () => {
    // A list that returns none of somebody else's rows but counts them has
    // still told the caller how many numbers a stranger holds.
    const owner = await asUser(app);
    const stranger = await asUser(app);
    await add(owner.cookie, { number: SHARED_LANDLINE });

    const body = (await list(stranger.cookie)).json();
    expect(body.phones).toEqual([]);
    expect(body.total).toBe(0);
  });

  it("S3 200 — pagination bounds", async () => {
    const user = await asUser(app);
    await add(user.cookie, { number: "+393401234567" });
    await add(user.cookie, { number: "+393401234568" });

    const first = (await listWith(user.cookie, "?page=1&pageSize=1")).json();
    expect(first.phones).toHaveLength(1);
    expect(first.total, "total counts the whole list, not the page").toBe(2);
    expect((await listWith(user.cookie, "?page=99&pageSize=1")).json().phones).toEqual([]);
  });

  it("S4 400 🔴 — the number is not a sortable field, and the query is closed", async () => {
    // Sorting by number would order a person's contacts by their country code,
    // which is meaningless — but the reason it is refused is the allow-list,
    // and an allow-list that accepts anything is not one.
    const user = await asUser(app);
    expect((await listWith(user.cookie, "?sort=number")).statusCode).toBe(400);
    expectValidationError(await listWith(user.cookie, "?nonsense=1"));
  });

  it("S5 401 — a garbage token is refused like no token at all", async () => {
    expectError(
      await app.inject({
        method: "GET",
        url: "/me/phones",
        headers: { cookie: "access_token=not-a-token" },
      }),
      401,
    );
  });
});

describe("POST /me/phones/ — add one", () => {
  it("S1 201 round-trip — the row is the caller's, and normalised", async () => {
    const user = await asUser(app);
    const res = await add(user.cookie, { number: "+39 340 123 4567", label: "Mobile" });

    expect(res.statusCode).toBe(201);
    await expectPersisted(
      "userPhone",
      { id: res.json().phone.id },
      { userId: user.id, number: "+393401234567", label: "Mobile", isPrimary: true },
    );
  });

  it("S2 400 — a body with no number, and one with an unknown property", async () => {
    const user = await asUser(app);
    expectValidationError(await add(user.cookie, { label: "Mobile" }), "number");
    expectValidationError(await add(user.cookie, { number: "+393401234567", userId: "someone" }));
    await expectRowCount("userPhone", { userId: user.id }, 0);
  });

  it("S3 400 🔴 — a megabyte of text never reaches the normaliser", async () => {
    // The schema bounds the length precisely so the service's regex is never
    // handed something pathological. That is a decision worth a test: the
    // service's own refusal is a 400 too, so only the FIELD map distinguishes
    // which layer answered.
    const user = await asUser(app);
    expectValidationError(await add(user.cookie, { number: "+3934012345".repeat(50) }), "number");
  });

  it("S4 401 — no credentials, whatever the body", async () => {
    const envelope = expectError(
      await app.inject({ method: "POST", url: "/me/phones", payload: { not: "a number" } }),
      401,
    );
    expect(envelope.details?.fields, "the guard runs before the schema does").toBeUndefined();
  });

  it("S5 201 — the answer carries the row and nothing about its owner", async () => {
    const user = await asUser(app);
    const res = await add(user.cookie, { number: "+393401234567" });
    expect(Object.keys(res.json().phone).sort()).toEqual(PHONE_KEYS);
    expect(res.body).not.toContain(user.id);
    expectNoPii(res.json());
  });
});

describe("PATCH /me/phones/{id} — change one", () => {
  it("S1 200 round-trip — a new number is re-normalised, not stored as typed", async () => {
    const user = await asUser(app);
    const phone = (await add(user.cookie, { number: "+393401234567" })).json().phone;

    const res = await patch(user.cookie, phone.id, { number: "+39 (02) 1234 5678" });

    expect(res.statusCode).toBe(200);
    await expectPersisted("userPhone", { id: phone.id }, { number: "+390212345678" });
  });

  it("S2 200 — a DIFFERENT input: relabelling without touching the number", async () => {
    const user = await asUser(app);
    const phone = (await add(user.cookie, { number: "+393401234567", label: "Mobile" })).json()
      .phone;

    await patch(user.cookie, phone.id, { label: null });

    await expectPersisted("userPhone", { id: phone.id }, { label: null, number: "+393401234567" });
  });

  it("S3 400 — an empty body, and an unknown property", async () => {
    const user = await asUser(app);
    const phone = (await add(user.cookie, { number: "+393401234567" })).json().phone;
    // `minProperties: 1` — a PATCH naming nothing is a mistake, not a no-op.
    expectValidationError(await patch(user.cookie, phone.id, {}));
    expectValidationError(await patch(user.cookie, phone.id, { userId: "someone" }));
  });

  it("S4 404 — an id nobody has", async () => {
    const user = await asUser(app);
    expectError(await patch(user.cookie, "not-a-real-id", { label: "x" }), 404);
  });

  it("S5 401 — no credentials", async () => {
    const user = await asUser(app);
    const phone = (await add(user.cookie, { number: "+393401234567" })).json().phone;
    expectError(
      await app.inject({
        method: "PATCH",
        url: `/me/phones/${phone.id}`,
        payload: { label: "x" },
      }),
      401,
    );
  });
});

describe("POST /me/phones/{id}/primary — choose the one that leads", () => {
  it("S1 200 🔴 — exactly one primary afterwards, counted over the rows (AC4)", async () => {
    const user = await asUser(app);
    const a = (await add(user.cookie, { number: "+393401234567" })).json().phone;
    const b = (await add(user.cookie, { number: "+393401234568" })).json().phone;
    const c = (await add(user.cookie, { number: "+393401234569" })).json().phone;

    expect((await makePrimary(user.cookie, c.id)).statusCode).toBe(200);

    // Three rows, not two: with two, a handler that SWAPPED the flag rather
    // than clearing all of them would pass.
    expect(await prisma.userPhone.count({ where: { userId: user.id, isPrimary: true } })).toBe(1);
    await expectPersisted("userPhone", { id: c.id }, { isPrimary: true });
    for (const row of [a, b])
      await expectPersisted("userPhone", { id: row.id }, { isPrimary: false });
  });

  it("S2 200 — a DIFFERENT input: promoting the one that already leads", async () => {
    const user = await asUser(app);
    const only = (await add(user.cookie, { number: "+393401234567" })).json().phone;
    expect((await makePrimary(user.cookie, only.id)).statusCode).toBe(200);
    expect(await prisma.userPhone.count({ where: { userId: user.id, isPrimary: true } })).toBe(1);
  });

  it("S3 404 🔴 — a stranger's id leaves the caller's own list undisturbed", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const theirs = (await add(owner.cookie, { number: SHARED_LANDLINE })).json().phone;
    await add(stranger.cookie, { number: "+393401234567" });

    expectError(await makePrimary(stranger.cookie, theirs.id), 404);

    // A handler that cleared its own primaries before discovering the target
    // was not its own would leave the caller with none.
    expect(await prisma.userPhone.count({ where: { userId: stranger.id, isPrimary: true } })).toBe(
      1,
    );
    await expectPersisted("userPhone", { id: theirs.id }, { isPrimary: true });
  });

  it("S4 401 — no credentials", async () => {
    const user = await asUser(app);
    const phone = (await add(user.cookie, { number: "+393401234567" })).json().phone;
    expectError(await app.inject({ method: "POST", url: `/me/phones/${phone.id}/primary` }), 401);
  });
});

describe("DELETE /me/phones/{id} — remove one", () => {
  it("S1 204 round-trip 🔴 — an address naming it is left standing (AC5)", async () => {
    // `Address.userPhone` is `onDelete: SetNull`, and the schema says why: a
    // number disappearing must never take an address with it. The relation is
    // the only thing enforcing that, and nothing in the delete path mentions
    // addresses — so this assertion is the notice if the relation ever changes.
    const user = await asUser(app);
    await prisma.country.createMany({
      data: [{ code: "IT", name: "Italy", isEu: true }],
      skipDuplicates: true,
    });
    const phone = (await add(user.cookie, { number: "+393401234567" })).json().phone;
    const address = (await addAddressNaming(user.cookie, phone.id)).json().address;
    expect(address.userPhoneId, "the fixture has to actually name it").toBe(phone.id);

    expect((await remove(user.cookie, phone.id)).statusCode).toBe(204);

    await expectGone("userPhone", { id: phone.id });
    await expectPersisted(
      "address",
      { id: address.id },
      { userPhoneId: null, address1: "Via Roma 8" },
    );
  });

  it("S2 404 — a DIFFERENT input: an id nobody has, then a repeated delete", async () => {
    const user = await asUser(app);
    const phone = (await add(user.cookie, { number: "+393401234567" })).json().phone;
    expectError(await remove(user.cookie, "not-a-real-id"), 404);
    expect((await remove(user.cookie, phone.id)).statusCode).toBe(204);
    // Gone and never-yours are deliberately one answer.
    expectError(await remove(user.cookie, phone.id), 404);
  });

  it("S3 404 🔴 — a stranger's number survives the attempt byte-identically", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const theirs = (await add(owner.cookie, { number: SHARED_LANDLINE })).json().phone;
    const before = await prisma.userPhone.findUniqueOrThrow({ where: { id: theirs.id } });

    expectError(await remove(stranger.cookie, theirs.id), 404);

    expect(await prisma.userPhone.findUniqueOrThrow({ where: { id: theirs.id } })).toEqual(before);
  });
});

/**
 * Hold a lock in another connection until `release` is called, and wait until
 * `waiting` statements are queued behind it, so both requests are known to have
 * passed their checks before either writes (a rendezvous, not a delay).
 */
async function holdUntilQueued(
  lock: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<unknown>,
  waiting: number,
  during: () => Promise<unknown>,
) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const isLocked = new Promise<void>((resolve) => (locked = resolve));
  const holder = prisma.$transaction(
    async (tx) => {
      await lock(tx);
      locked();
      await held;
    },
    { timeout: 30_000 },
  );
  await isLocked;
  const running = during();
  for (let i = 0; i < 200; i += 1) {
    const rows = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND state = 'active'`;
    if (Number(rows[0]!.n) >= waiting) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  release();
  await holder;
  return running;
}

describe("POST /me/phones and DELETE /me/phones/{id} — F-269, F-270: two at once, and a national number", () => {
  it("🔴 F-269: two adds of one number at once are one 201 and one duplicate refusal, never a 500", async () => {
    const user = await asUser(app);
    const results = (await holdUntilQueued(
      (tx) => tx.$executeRaw`LOCK TABLE user_phones IN SHARE ROW EXCLUSIVE MODE`,
      2,
      () =>
        Promise.all([
          add(user.cookie, { number: SHARED_LANDLINE }),
          add(user.cookie, { number: SHARED_LANDLINE }),
        ]),
    )) as { statusCode: number; json: () => { error?: { code?: string } } }[];

    const statuses = results.map((r) => r.statusCode).sort();
    expect(statuses, "the second of two adds at once was not answered as a duplicate").toEqual([
      201, 400,
    ]);
    const refused = results.find((r) => r.statusCode === 400)!;
    expect(JSON.stringify(refused.json())).toContain("contact.phone_duplicate");
    expect(await prisma.userPhone.count({ where: { userId: user.id } })).toBe(1);
  });

  it("🔴 F-269: two deletes of one number at once are one 204 and one 404, never a 500", async () => {
    const user = await asUser(app);
    const created = await add(user.cookie, { number: SHARED_LANDLINE });
    const id = created.json().phone.id as string;

    const results = (await holdUntilQueued(
      (tx) => tx.$queryRaw`SELECT id FROM user_phones WHERE id = ${id} FOR UPDATE`,
      2,
      () => Promise.all([remove(user.cookie, id), remove(user.cookie, id)]),
    )) as { statusCode: number }[];

    expect(
      results.map((r) => r.statusCode).sort(),
      "the second of two deletes at once was not answered as a missing number",
    ).toEqual([204, 404]);
  });

  const setCallingCode = (value: string | null) =>
    value === null
      ? prisma.setting.deleteMany({ where: { key: "auth_default_calling_code" } })
      : prisma.setting.upsert({
          where: { key: "auth_default_calling_code" },
          update: { value },
          create: {
            key: "auth_default_calling_code",
            group: "auth",
            label: "auth_default_calling_code",
            type: "TEXT",
            value,
          },
        });

  it("🔴 F-270: a national number is completed with the instance's default calling code, as at sign-in", async () => {
    await setCallingCode("98");
    const user = await asUser(app);
    const res = await add(user.cookie, { number: "0912 123 4567" });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(201);
    expect(res.json().phone.number).toBe("+989121234567");
  });

  it("F-270: with no default calling code a national number is still refused, naming the format", async () => {
    await setCallingCode(null);
    const user = await asUser(app);
    const res = await add(user.cookie, { number: "0912 123 4567" });
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.json())).toContain("contact.phone_malformed");
  });
});
