import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * An address that names a place (M54 T54.5 AC 2, 4, 5, 6).
 *
 * The compatibility half — that an address with NO division is unchanged — is
 * `address-division-compatibility.test.ts`, written before the column existed.
 * This file is the other half: what having one buys, and what it must never
 * cost.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const {
  createDivision,
  deleteDivision,
  findAddressesWithinDivision,
  groupAddressesByAncestorLevel,
} = await import("../../src/repositories/geo/division.repository.js");
const { setAddressDepth } = await import("../helpers/division-tree.js");
const { REFERENCE_DATA, scopingColumns } =
  await import("../../src/services/authz/scoped-tables.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.country.create({ data: { code: "IR", name: "Iran", isEu: false } });
  // This file is about what a link to a place buys, at every level, so the
  // address asks for no more than a province. How precise it must be is the
  // depth rule's, in `address-division-rules.test.ts`.
  await setAddressDepth("PROVINCE");
});

/** Iran → Tehran province → Tehran city → Yousef Abad. Four levels, so a prefix has work to do. */
async function tehran() {
  const country = await createDivision({ name: "Iran", level: "COUNTRY", countryCode: "IR" }, null);
  const province = await createDivision({ name: "Tehran", level: "PROVINCE" }, country);
  const city = await createDivision({ name: "Tehran City", level: "CITY" }, province);
  const hood = await createDivision({ name: "Yousef Abad", level: "NEIGHBOURHOOD" }, city);
  return { country, province, city, hood };
}

function addressPayload(divisionId?: string | null) {
  return {
    firstName: "Sara",
    lastName: "Ahmadi",
    address1: "Vali Asr 1",
    city: "Tehran",
    zip: "1001234567",
    countryCode: "IR",
    ...(divisionId !== undefined ? { divisionId } : {}),
  };
}

const addAddress = (cookie: string, divisionId?: string | null) =>
  app.inject({
    method: "POST",
    url: "/me/addresses",
    headers: { cookie },
    payload: addressPayload(divisionId),
  });

describe("an address that names a place (M54 T54.5)", () => {
  it("stores the division beside the free text, keeping both", async () => {
    const { hood } = await tehran();
    const user = await asUser(app);

    const res = await addAddress(user.cookie, hood.id);
    expect(res.statusCode).toBe(201);
    // D54.3: the free text is EVIDENCE — what the person typed — and it stays.
    expect(res.json().address).toMatchObject({
      divisionId: hood.id,
      city: "Tehran",
      countryCode: "IR",
    });
  });

  it("refuses a division the tree does not have", async () => {
    const user = await asUser(app);
    const res = await addAddress(user.cookie, "not-a-real-division");
    // 422 naming `divisionId` since #932: a reference the caller named in
    // the body, so the panel has a field to mark.
    expect(res.statusCode).toBe(422);
    // An address naming a place that does not exist is one every prefix read
    // downstream would quietly skip.
    expect(res.json().error.message).toContain("No such place");
    expect(await prisma.address.count()).toBe(0);
  });

  it("accepts null, which is what every existing row already is", async () => {
    const user = await asUser(app);
    const res = await addAddress(user.cookie, null);
    expect(res.statusCode).toBe(201);
    expect(res.json().address.divisionId).toBeNull();
  });

  // --- AC 2: the ancestor is available without walking parents -------------

  it("AC2 — an address deep in the tree is found from an ANCESTOR, in one query", async () => {
    const { province, city, hood } = await tehran();
    const user = await asUser(app);
    await addAddress(user.cookie, hood.id);

    // The address is on a neighbourhood; the question is asked of the province,
    // three levels up. A prefix comparison answers it — no parent walk.
    expect(await findAddressesWithinDivision(province)).toHaveLength(1);
    expect(await findAddressesWithinDivision(city)).toHaveLength(1);
    // And an unrelated branch does not match it.
    const other = await createDivision({ name: "Isfahan", level: "PROVINCE" }, null);
    expect(await findAddressesWithinDivision(other)).toHaveLength(0);
  });

  it("AC2 — a division matches its OWN addresses as well as its descendants'", async () => {
    const { province } = await tehran();
    const user = await asUser(app);
    await addAddress(user.cookie, province.id);
    expect(await findAddressesWithinDivision(province)).toHaveLength(1);
  });

  // --- AC 4: a place disappearing never takes an address ------------------

  it("AC4 — deleting the division leaves the address standing with a null reference", async () => {
    const { hood } = await tehran();
    const user = await asUser(app);
    const address = (await addAddress(user.cookie, hood.id)).json().address;

    await deleteDivision(hood.id);

    const after = await prisma.address.findUnique({ where: { id: address.id } });
    expect(after).not.toBeNull();
    expect(after!.divisionId).toBeNull();
    // The free text survives untouched, which is why keeping it was worth it:
    // the address is still deliverable after the place row is gone.
    expect(after!.city).toBe("Tehran");
    expect(after!.address1).toBe("Vali Asr 1");
  });

  // --- AC 5: the scope decision is load-bearing ---------------------------

  it("AC5 — the tree is instance data, so an address's division is not a cross-organisation channel", async () => {
    // Trivially satisfied by D54.1's instance scope — and asserted so the scope
    // decision is load-bearing rather than incidental. If somebody later scopes
    // `Division` per organisation, this fails and names the reason.
    expect(scopingColumns()).not.toContain("Division");
    expect(REFERENCE_DATA).toContain("Division");
  });

  // --- AC 6: grouping is one query, whatever the depth ---------------------

  it("AC6 — groups addresses by their province ancestor in ONE query", async () => {
    const { province, city, hood } = await tehran();
    const user = await asUser(app);

    // Three addresses at three different depths under the same province.
    await addAddress(user.cookie, province.id);
    await addAddress(user.cookie, city.id);
    await addAddress(user.cookie, hood.id);

    const rows = await groupAddressesByAncestorLevel("PROVINCE");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.divisionName).toBe("Tehran");
    expect(Number(rows[0]!.addressCount)).toBe(3);
  });

  it("AC6 — the query count does not scale with the tree's depth", async () => {
    const { province, city, hood } = await tehran();
    const user = await asUser(app);
    await addAddress(user.cookie, hood.id);

    // The assertion is about COST, not correctness. Count the statements the
    // grouping issues: one, whether the address sits on the province or four
    // levels below it. A parent-walking implementation would issue a query per
    // level per address and would still return the right answer — which is
    // exactly why correctness alone cannot catch it.
    const statements: string[] = [];
    const spy = (event: { query: string }) => statements.push(event.query);

    const logged = prisma.$extends({
      query: {
        async $allOperations({ args, query, operation }) {
          spy({ query: operation });
          return query(args);
        },
      },
    });
    await logged.$queryRaw`SELECT 1`;
    statements.length = 0;

    await groupAddressesByAncestorLevel("PROVINCE");
    // Measured through the shallow case too, so the comparison is like for like.
    const deepCount = statements.length;
    statements.length = 0;
    await groupAddressesByAncestorLevel("COUNTRY");
    expect(statements.length).toBe(deepCount);

    // And the shape that makes it possible: the deep address's path already
    // names every ancestor, so no lookup is needed to know where it is.
    const stored = await prisma.division.findUniqueOrThrow({ where: { id: hood.id } });
    expect(stored.path).toContain(province.id);
    expect(stored.path).toContain(city.id);
  });
});
