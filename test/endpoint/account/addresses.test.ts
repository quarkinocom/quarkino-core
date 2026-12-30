import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — the customer's address book (M30 T30.18).
 *   GET    /me/addresses/          → docs/endpoints/scenarios/profile/GET_me_addresses.md
 *   POST   /me/addresses/          → docs/endpoints/scenarios/profile/POST_me_addresses.md
 *   PATCH  /me/addresses/{id}      → docs/endpoints/scenarios/profile/PATCH_me_addresses_id.md
 *   DELETE /me/addresses/{id}      → docs/endpoints/scenarios/profile/DELETE_me_addresses_id.md
 *   POST   /me/addresses/{id}/default → …/POST_me_addresses_id_default.md
 *
 * An address here is the input to shipping-zone resolution and to tax
 * place-of-supply, so the assertions that matter are about the ROWS, not the
 * responses: exactly one default, a foreign id that changes nothing, and a
 * placed order that still knows where it was going after the address it was
 * copied from is gone.
 *
 * The flow-level coverage is `test/integration/address.test.ts`, referenced
 * from the scenario documents rather than repeated.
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
const { expectError, expectValidationError, expectNoPii, expectFieldValidationError } =
  await import("../../helpers/contract.js");
const { plantDivisionTree, setAddressRequired } = await import("../../helpers/division-tree.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  // Every write checks the country against the ISO reference table, which
  // `resetDatabase()` truncates.
  await prisma.country.createMany({
    data: [
      { code: "IT", name: "Italy", isEu: true },
      { code: "NL", name: "Netherlands", isEu: true },
      { code: "GB", name: "United Kingdom", isEu: false },
    ],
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

const AMSTERDAM = {
  firstName: "Joris",
  lastName: "de Vries",
  address1: "Herengracht 100",
  city: "Amsterdam",
  countryCode: "NL",
  zip: "1015 BS",
};

const list = (cookie?: string, query = "") =>
  app.inject({
    method: "GET",
    url: `/me/addresses${query}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const create = (cookie: string | undefined, body: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/me/addresses",
    payload: body,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const edit = (cookie: string | undefined, id: string, body: Record<string, unknown>) =>
  app.inject({
    method: "PATCH",
    url: `/me/addresses/${id}`,
    payload: body,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const makeDefault = (cookie: string | undefined, id: string) =>
  app.inject({
    method: "POST",
    url: `/me/addresses/${id}/default`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const remove = (cookie: string | undefined, id: string) =>
  app.inject({
    method: "DELETE",
    url: `/me/addresses/${id}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

/** Create through the endpoint, returning the id — the flag logic is the point. */
async function saved(cookie: string, body: Record<string, unknown> = MILAN): Promise<string> {
  const res = await create(cookie, body);
  expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
  return res.json().address.id as string;
}

/** How many of this person's addresses claim to be the default. */
const defaultsOf = (userId: string) => prisma.address.count({ where: { userId, isDefault: true } });

const ADDRESS_KEYS = [
  "address1",
  "address2",
  "city",
  "cityName",
  "company",
  "countryCode",
  "divisionId",
  "firstName",
  "id",
  "isDefault",
  "label",
  "lastName",
  "latitude",
  "longitude",
  "phone",
  "province",
  "provinceName",
  "secondPhone",
  "userPhoneId",
  "zip",
];

describe("GET /me/addresses/ — the book", () => {
  it("S1 200 — the default sorts first, and the page meta is present", async () => {
    const user = await asUser(app);
    await saved(user.cookie, MILAN);
    const second = await saved(user.cookie, AMSTERDAM);
    await makeDefault(user.cookie, second);

    const body = (await list(user.cookie)).json();
    expect(body.addresses).toHaveLength(2);
    expect(body.addresses[0].id, "the default is what checkout prefills").toBe(second);
    expect(body).toMatchObject({ total: 2, page: 1 });
    expect(typeof body.pageSize).toBe("number");
  });

  it("S2 200 — a DIFFERENT input: an account with no addresses", async () => {
    const user = await asUser(app);
    expect((await list(user.cookie)).json()).toMatchObject({ addresses: [], total: 0 });
  });

  it("S3 200 🔴 — the list is scoped by the session, not filtered afterwards", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await saved(bob.cookie, MILAN);

    const body = (await list(alice.cookie)).json();
    expect(body.addresses).toEqual([]);
    expect(body.total, "the count must be scoped too, not just the rows").toBe(0);
  });

  it("S4 200 — pagination bounds", async () => {
    const user = await asUser(app);
    await saved(user.cookie, MILAN);
    await saved(user.cookie, AMSTERDAM);

    const first = (await list(user.cookie, "?page=1&pageSize=1")).json();
    expect(first.addresses).toHaveLength(1);
    expect(first.total, "total counts the whole book, not the page").toBe(2);
    expect((await list(user.cookie, "?page=99&pageSize=1")).json().addresses).toEqual([]);
  });

  it("S5 200 — one sort, applied", async () => {
    const user = await asUser(app);
    const older = await saved(user.cookie, MILAN);
    const newer = await saved(user.cookie, AMSTERDAM);

    const ids = (await list(user.cookie, "?sort=createdAt"))
      .json()
      .addresses.map((a: { id: string }) => a.id);
    expect(ids).toEqual([older, newer]);
  });

  it("S6 400 — an unknown query parameter and an unsortable field", async () => {
    const user = await asUser(app);
    expectValidationError(await list(user.cookie, "?nonsense=1"));
    expect((await list(user.cookie, "?sort=zip")).statusCode).toBe(400);
  });

  it("S7 401 — no credentials, then a garbage token", async () => {
    expectError(await list(), 401, "UNAUTHORIZED");
    expectError(
      await app.inject({
        method: "GET",
        url: "/me/addresses",
        headers: { authorization: "Bearer not-a-token" },
      }),
      401,
    );
  });

  it("S8 200 🔴 — the row's owner and timestamps do not travel with it", async () => {
    const user = await asUser(app);
    await saved(user.cookie, MILAN);

    const res = await list(user.cookie);
    expect(Object.keys(res.json().addresses[0]).sort()).toEqual(ADDRESS_KEYS);
    expect(res.body, "the user id is the row's, not the address's").not.toContain(user.id);
    expectNoPii(res.json());
  });
});

describe("POST /me/addresses/ — save one", () => {
  it("S1 201 round-trip — every field is stored under the caller", async () => {
    const user = await asUser(app);
    const res = await create(user.cookie, {
      ...MILAN,
      label: "Home",
      company: "Acme",
      province: "MI",
    });

    expect(res.statusCode).toBe(201);
    await expectPersisted(
      "address",
      { id: res.json().address.id },
      { ...MILAN, label: "Home", company: "Acme", province: "MI", userId: user.id },
    );
  });

  it("S2 201 — the first address is the default whether or not it asks to be", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, { ...MILAN, isDefault: false });
    // Checkout has to have something to prefill; a book whose only entry is not
    // the default would prefill nothing.
    await expectPersisted("address", { id }, { isDefault: true });
  });

  it("S3 201 🔴 — a second default clears the first, and exactly one survives (AC1)", async () => {
    const user = await asUser(app);
    const first = await saved(user.cookie, MILAN);
    const second = await saved(user.cookie, { ...AMSTERDAM, isDefault: true });

    expect(await defaultsOf(user.id), "exactly one default, over the rows").toBe(1);
    await expectPersisted("address", { id: second }, { isDefault: true });
    await expectPersisted("address", { id: first }, { isDefault: false });
  });

  it("S4 400 — the required fields are named, one at a time", async () => {
    const user = await asUser(app);
    for (const missing of ["firstName", "address1", "city", "countryCode", "zip"] as const) {
      const body: Record<string, unknown> = { ...MILAN };
      delete body[missing];
      expectValidationError(await create(user.cookie, body), missing);
    }
  });

  it("S5 400 — a country the ISO reference table does not have", async () => {
    const user = await asUser(app);
    // Shape-valid, so the schema passes it: the refusal is the service reading
    // the reference table, which is what stops an address naming a country no
    // shipping zone or tax rule can ever match.
    const envelope = expectError(await create(user.cookie, { ...MILAN, countryCode: "ZZ" }), 400);
    expect(envelope.code).toBe("BAD_REQUEST");
    await expectRowCount("address", { userId: user.id }, 0);
  });

  it("S6 400 — a malformed country code is refused by shape, before the lookup", async () => {
    const user = await asUser(app);
    expectValidationError(
      await create(user.cookie, { ...MILAN, countryCode: "it" }),
      "countryCode",
    );
    expectValidationError(
      await create(user.cookie, { ...MILAN, countryCode: "ITA" }),
      "countryCode",
    );
  });

  it("S7 400 — a phone that is not E.164, and an unknown extra field", async () => {
    const user = await asUser(app);
    expectValidationError(await create(user.cookie, { ...MILAN, phone: "0340 1234" }), "phone");
    expectValidationError(await create(user.cookie, { ...MILAN, userId: "somebody-else" }));
    await expectRowCount("address", { userId: user.id }, 0);
  });

  it("S8 201 — a postcode is free text, and #879 closed the money path behind it", async () => {
    /*
     * This scenario used to be pinned 🔴 against #879, on the reasoning that a
     * British postcode on an Italian address is the INPUT side of a money bug:
     * the shipping matcher tested postcode patterns with no country test in
     * front of them, and `postcode` is the top of its ladder, so a French zone
     * priced an Italian address.
     *
     * #879 closed that at the matcher — a zone that names countries only
     * applies inside them, which is the rule the tax resolver had already
     * written down — and decided deliberately (wave 6, §6.7) NOT to validate
     * postcode FORMAT here. Per-country formats are reference data this
     * instance does not carry, and a wrong table refuses real addresses, which
     * is a worse failure than the one it prevents. The route's description says
     * so, and `test/unit/zone-answer-parity.test.ts` holds the matcher and the
     * tax resolver to one answer.
     *
     * So the 201 stays, and it is a decision now rather than a gap.
     */
    const user = await asUser(app);
    const id = await saved(user.cookie, { ...MILAN, countryCode: "IT", zip: "SW1A 1AA" });
    await expectPersisted("address", { id }, { countryCode: "IT", zip: "SW1A 1AA" });
  });

  it("S9 401 — no credentials, whatever the body", async () => {
    const envelope = expectError(await create(undefined, { not: "an address" }), 401);
    expect(envelope.details?.fields, "the guard runs before the schema does").toBeUndefined();
  });

  it("S10 201 — a DIFFERENT input: the minimum body, with every optional absent", async () => {
    const user = await asUser(app);
    const body = (await create(user.cookie, MILAN)).json().address;
    // Nulls rather than omissions, so a form binds to the same shape either way.
    expect(body).toMatchObject({
      label: null,
      company: null,
      address2: null,
      province: null,
      phone: null,
    });
    expect(Object.keys(body).sort()).toEqual(ADDRESS_KEYS);
  });
});

describe("POST and PATCH /me/addresses — a family name is optional", () => {
  it("S11 201 round-trip — an address with no lastName is saved, and reads back null", async () => {
    const user = await asUser(app);
    const { lastName: _dropped, ...oneName } = MILAN;
    const res = await create(user.cookie, oneName);
    expect(res.statusCode, res.body).toBe(201);
    const { address } = res.json();
    expect(address.lastName).toBeNull();
    expect(Object.keys(address).sort()).toEqual(ADDRESS_KEYS);
    await expectPersisted("address", { id: address.id }, { firstName: "Sofia", lastName: null });
  });

  it("S9 200 — a lastName is cleared with null, and an empty one is still refused", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, MILAN);
    const cleared = await edit(user.cookie, id, { lastName: null });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json().address.lastName).toBeNull();
    expectValidationError(await edit(user.cookie, id, { lastName: "" }), "lastName");
  });
});

describe("POST and PATCH /me/addresses — an address that names its place", () => {
  const TEHRAN = {
    firstName: "Sara",
    lastName: "Ahmadi",
    address1: "Vali Asr 1",
    zip: "1001234567",
    countryCode: "IR",
  };

  it("S20 201 — 🔴 `city` may be left out when the place names one; the city and province are read from it", async () => {
    const tree = await plantDivisionTree();
    const user = await asUser(app);
    const res = await create(user.cookie, { ...TEHRAN, divisionId: tree.tajrish.id });
    expect(res.statusCode).toBe(201);
    expect(res.json().address).toMatchObject({
      divisionId: tree.tajrish.id,
      city: "Tehran",
      province: "IR-23",
    });
    await expectPersisted("address", { id: res.json().address.id }, { city: "Tehran" });
  });

  it("S21 201 — the customer's own words win over the place's", async () => {
    const tree = await plantDivisionTree();
    const user = await asUser(app);
    const res = await create(user.cookie, {
      ...TEHRAN,
      city: "Tehrān",
      province: "Tehran",
      divisionId: tree.tehran.id,
    });
    expect(res.json().address).toMatchObject({ city: "Tehrān", province: "Tehran" });
  });

  it("S22 422 — a place with no city above it still needs `city`", async () => {
    const tree = await plantDivisionTree();
    const user = await asUser(app);
    // Fars has nothing below it, so it is precise enough; but it names no city.
    expectFieldValidationError(
      await create(user.cookie, { ...TEHRAN, divisionId: tree.fars.id }),
      "city",
    );
    // Without a place, `city` is required by the schema, as it always was.
    expectValidationError(await create(user.cookie, { ...TEHRAN, divisionId: null }), "city");
    await expectRowCount("address", { userId: user.id }, 0);
  });

  it("S23 422 — each refusal names `divisionId`: another country, retired, too shallow", async () => {
    const tree = await plantDivisionTree();
    await prisma.division.update({ where: { id: tree.shemiran.id }, data: { isActive: false } });
    const user = await asUser(app);
    for (const [divisionId, key] of [
      [tree.lombardy.id, "geo.outside_country"],
      [tree.shemiran.id, "geo.retired"],
      [tree.tehranProvince.id, "geo.too_shallow"],
    ] as const) {
      const envelope = expectFieldValidationError(
        await create(user.cookie, { ...TEHRAN, city: "Tehran", divisionId }),
        "divisionId",
      );
      expect(envelope.key, key).toBe(key);
    }
    await expectRowCount("address", { userId: user.id }, 0);
  });

  it("S24 200 — an address keeps a place retired since, but cannot move to another country with it", async () => {
    const tree = await plantDivisionTree();
    const user = await asUser(app);
    const saved = (await create(user.cookie, { ...TEHRAN, divisionId: tree.shemiran.id })).json()
      .address;
    await prisma.division.update({ where: { id: tree.shemiran.id }, data: { isActive: false } });

    // A form that sends every field back, the retired place included.
    const kept = await edit(user.cookie, saved.id, { divisionId: tree.shemiran.id, zip: "222" });
    expect(kept.statusCode).toBe(200);
    expect(kept.json().address.divisionId).toBe(tree.shemiran.id);

    const moved = await edit(user.cookie, saved.id, { countryCode: "IT" });
    expect(expectFieldValidationError(moved, "divisionId").key).toBe("geo.outside_country");
  });

  it("S25 201 — address_division_required false (A, the default): an address with only text is saved", async () => {
    await plantDivisionTree();
    const user = await asUser(app);
    const res = await create(user.cookie, { ...TEHRAN, city: "Tehran" });
    expect(res.statusCode).toBe(201);
    expect(res.json().address).toMatchObject({ city: "Tehran", divisionId: null });
  });

  it("S26 422 — 🔴 required (B): no place, in a country whose tree has cities, names `divisionId`", async () => {
    await plantDivisionTree();
    await setAddressRequired(true);
    const user = await asUser(app);
    const envelope = expectFieldValidationError(
      await create(user.cookie, { ...TEHRAN, city: "Tehran" }),
      "divisionId",
    );
    expect(envelope.key).toBe("geo.division_required");
    await expectRowCount("address", { userId: user.id }, 0);
  });

  it("S27 201 — required (B), in a country whose tree stops above the city: no dead end", async () => {
    await plantDivisionTree();
    await setAddressRequired(true);
    const user = await asUser(app);
    // Italy has Lombardy and nothing below it, so there is no city to choose.
    const res = await create(user.cookie, MILAN);
    expect(res.statusCode).toBe(201);
    expect(res.json().address.divisionId).toBeNull();
  });

  it("S28 200 — required (B): an older text-only address keeps a label edit, and refuses a move without a place", async () => {
    const tree = await plantDivisionTree();
    const user = await asUser(app);
    const saved = (await create(user.cookie, { ...TEHRAN, city: "Tehran" })).json().address;
    await setAddressRequired(true);

    const relabelled = await edit(user.cookie, saved.id, { label: "Home" });
    expect(relabelled.statusCode).toBe(200);

    const moved = await edit(user.cookie, saved.id, { city: "Shemiran" });
    expect(expectFieldValidationError(moved, "divisionId").key).toBe("geo.division_required");

    const placed = await edit(user.cookie, saved.id, { divisionId: tree.shemiran.id });
    expect(placed.statusCode).toBe(200);
    expect(placed.json().address.divisionId).toBe(tree.shemiran.id);
  });
});

describe("PATCH /me/addresses/{id} — change one", () => {
  it("S1 200 round-trip — only the named fields move", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, MILAN);

    const res = await edit(user.cookie, id, { city: "Roma", zip: "00184" });

    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "address",
      { id },
      { city: "Roma", zip: "00184", address1: MILAN.address1, countryCode: "IT" },
    );
  });

  it("S2 200 — a DIFFERENT input: clearing an optional field", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, { ...MILAN, label: "Home" });
    await edit(user.cookie, id, { label: null });
    await expectPersisted("address", { id }, { label: null });
  });

  it("S3 200 🔴 — promoting through the patch keeps exactly one default (AC1)", async () => {
    const user = await asUser(app);
    const first = await saved(user.cookie, MILAN);
    const second = await saved(user.cookie, AMSTERDAM);

    await edit(user.cookie, second, { isDefault: true });

    expect(await defaultsOf(user.id)).toBe(1);
    await expectPersisted("address", { id: first }, { isDefault: false });
  });

  it("S4 404 🔴 — another account's id is a 404 and leaves the row byte-identical (AC2)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const bobs = await saved(bob.cookie, MILAN);
    const before = await prisma.address.findUniqueOrThrow({ where: { id: bobs } });

    // 404, never 403: a 403 would confirm the id exists.
    expectError(await edit(alice.cookie, bobs, { city: "Somewhere else" }), 404);

    const after = await prisma.address.findUniqueOrThrow({ where: { id: bobs } });
    // Byte-identical, `updatedAt` included — a write that was then rolled back
    // still moves the timestamp, and that is the difference this catches.
    expect(after).toEqual(before);
  });

  it("S5 404 — an id nobody has", async () => {
    const user = await asUser(app);
    expectError(await edit(user.cookie, "not-a-real-id", { city: "Roma" }), 404);
  });

  it("S6 400 — an empty body, and an unknown field", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, MILAN);
    // `minProperties: 1` — a PATCH that names nothing is a mistake, not a no-op.
    expectValidationError(await edit(user.cookie, id, {}));
    expectValidationError(await edit(user.cookie, id, { userId: "somebody-else" }));
  });

  it("S7 400 — the same country check applies to an edit", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, MILAN);
    expectError(await edit(user.cookie, id, { countryCode: "ZZ" }), 400);
    await expectPersisted("address", { id }, { countryCode: "IT" });
  });

  it("S8 401 — no credentials", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, MILAN);
    expectError(await edit(undefined, id, { city: "Roma" }), 401);
  });
});

describe("POST /me/addresses/{id}/default — choose the one checkout prefills", () => {
  it("S1 200 🔴 — exactly one default afterwards, whatever the book held (AC1)", async () => {
    const user = await asUser(app);
    const a = await saved(user.cookie, MILAN);
    const b = await saved(user.cookie, AMSTERDAM);
    const c = await saved(user.cookie, { ...MILAN, address1: "Via Torino 1" });

    const res = await makeDefault(user.cookie, c);

    expect(res.statusCode).toBe(200);
    expect(await defaultsOf(user.id)).toBe(1);
    await expectPersisted("address", { id: c }, { isDefault: true });
    for (const id of [a, b]) await expectPersisted("address", { id }, { isDefault: false });
  });

  it("S2 200 — a DIFFERENT input: promoting the one that is already default", async () => {
    const user = await asUser(app);
    const only = await saved(user.cookie, MILAN);
    expect((await makeDefault(user.cookie, only)).statusCode).toBe(200);
    expect(await defaultsOf(user.id)).toBe(1);
  });

  it("S3 404 🔴 — another account's id changes nothing on either side (AC2)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await saved(alice.cookie, MILAN);
    const bobs = await saved(bob.cookie, AMSTERDAM);
    const before = await prisma.address.findUniqueOrThrow({ where: { id: bobs } });

    expectError(await makeDefault(alice.cookie, bobs), 404);

    expect(await prisma.address.findUniqueOrThrow({ where: { id: bobs } })).toEqual(before);
    expect(
      await defaultsOf(alice.id),
      "and the caller's own book is not disturbed by the attempt",
    ).toBe(1);
  });

  it("S4 404 — an id nobody has", async () => {
    const user = await asUser(app);
    expectError(await makeDefault(user.cookie, "not-a-real-id"), 404);
  });

  it("S5 401 — no credentials", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, MILAN);
    expectError(await makeDefault(undefined, id), 401);
  });
});

describe("DELETE /me/addresses/{id} — remove one", () => {
  it("S1 204 round-trip — the row is gone, not hidden", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, MILAN);

    expect((await remove(user.cookie, id)).statusCode).toBe(204);
    await expectGone("address", { id });
  });

  it("S2 204 🔴 — deleting the default promotes another, so checkout still prefills", async () => {
    const user = await asUser(app);
    const first = await saved(user.cookie, MILAN);
    const second = await saved(user.cookie, AMSTERDAM);
    await makeDefault(user.cookie, first);

    await remove(user.cookie, first);

    expect(await defaultsOf(user.id)).toBe(1);
    await expectPersisted("address", { id: second }, { isDefault: true });
  });

  it("S3 204 — a DIFFERENT input: deleting the last address leaves an empty book", async () => {
    const user = await asUser(app);
    const only = await saved(user.cookie, MILAN);
    await remove(user.cookie, only);
    await expectRowCount("address", { userId: user.id }, 0);
    expect((await list(user.cookie)).json()).toMatchObject({ addresses: [], total: 0 });
  });

  it("S4 404 🔴 — another account's id is a 404 and their row survives (AC2)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    const bobs = await saved(bob.cookie, MILAN);
    const before = await prisma.address.findUniqueOrThrow({ where: { id: bobs } });

    expectError(await remove(alice.cookie, bobs), 404);

    expect(await prisma.address.findUniqueOrThrow({ where: { id: bobs } })).toEqual(before);
  });

  it("S5 404 — an id nobody has, and a repeated delete", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, MILAN);
    await remove(user.cookie, id);
    // The second delete is a 404, not a 204: the resource is named by id, so
    // "it is gone" and "it was never yours" are the same answer.
    expectError(await remove(user.cookie, id), 404);
  });

  it("S6 401 — no credentials", async () => {
    const user = await asUser(app);
    const id = await saved(user.cookie, MILAN);
    expectError(await remove(undefined, id), 401);
  });

  it("S7 204 🔴 — a placed order still knows where it was going (AC3)", async () => {
    // The order carries a SNAPSHOT, not a reference: `Order.shipTo` is a JSON
    // column and there is no foreign key from an order to an address. That is
    // what makes this safe, and it is worth an assertion precisely because it
    // is invisible — nothing in the delete path mentions orders, so a future
    // change to a relation would break it silently.
    const user = await asUser(app);
    const id = await saved(user.cookie, MILAN);
    const snapshot = await prisma.address.findUniqueOrThrow({ where: { id } });
    const order = await prisma.order.create({
      data: {
        orderNumber: `QC-2026-${Math.floor(Math.random() * 900000) + 100000}`,
        userId: user.id,
        email: user.email,
        subtotalCents: 10_000,
        totalCents: 12_200,
        netCents: 10_000,
        vatCents: 2_200,
        shipTo: {
          firstName: snapshot.firstName,
          lastName: snapshot.lastName,
          address1: snapshot.address1,
          city: snapshot.city,
          zip: snapshot.zip,
          countryCode: snapshot.countryCode,
        },
      },
    });

    expect((await remove(user.cookie, id)).statusCode).toBe(204);

    await expectGone("address", { id });
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.shipTo).toMatchObject({
      address1: "Via Roma 8",
      city: "Milano",
      zip: "20121",
      countryCode: "IT",
    });

    // And the customer still reads it back through their own order.
    const read = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}`,
      headers: { cookie: user.cookie },
    });
    expect(read.statusCode).toBe(200);
    expect(read.json().order.shipTo).toMatchObject({ city: "Milano", zip: "20121" });
  });
});
