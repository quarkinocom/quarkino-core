import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asUser, giveSystemRole } = await import("../../helpers/actors.js");
const { countQueries } = await import("../../helpers/count-queries.js");
const { nameInPersian, plantDivisionTree } = await import("../../helpers/division-tree.js");
const { seedShop, makeProduct } = await import("../checkout/_fixtures.js");
const { bustWorkflowCache } =
  await import("../../../src/services/order/workflow/workflow.service.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { bustEntityTranslations } = await import("../../../src/lib/cache/translation-cache.js");

/**
 * An address stores its city and its province as text, and one filled from its
 * place stores the place's base name: a Persian reader was shown "Tehran" and
 * "IR-23". `cityName` and `provinceName` say the two in the reader's language,
 * beside the stored ones, on every answer that carries an address.
 */
describe("GET /me/addresses/ — `cityName` and `provinceName` on an address", () => {
  let app: FastifyInstance;
  let desk: string;
  let tree: Awaited<ReturnType<typeof plantDivisionTree>>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    bustWorkflowCache();
    vi.clearAllMocks();
    await seedShop();
    await bustCurrencyCache();
    tree = await plantDivisionTree();
    await nameInPersian(tree.tehran.id, "تهران");
    await nameInPersian(tree.tehranProvince.id, "استان تهران");
    for (const { id } of Object.values(tree)) await bustEntityTranslations("division", id);
    const operator = await prisma.user.create({
      data: { email: "desk@example.test", role: "ADMIN" },
    });
    await giveSystemRole(operator.id, "super_admin");
    desk = `access_token=${app.jwt.sign({ userId: operator.id })}`;
  });

  type Method = "GET" | "POST" | "PUT" | "PATCH";
  const send = (
    method: Method,
    url: string,
    cookie: string,
    payload?: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie, "accept-language": "fa", ...headers },
      ...(payload ? { payload } : {}),
    });

  const IN_TEHRAN = () => ({
    firstName: "Sara",
    address1: "Vali Asr 1",
    zip: "1001234567",
    countryCode: "IR",
    divisionId: tree.tajrish.id,
  });
  const PERSIAN = { cityName: "تهران", provinceName: "استان تهران" };

  async function draftFor(userId: string) {
    const product = await makeProduct(`lamp-${userId.slice(-4)}`, 10_000);
    const created = await send("POST", "/admin/orders/drafts", desk, {
      userId,
      lines: [{ productEntryId: product.id }],
    });
    expect(created.statusCode, created.body).toBe(201);
    return (created.json() as { order: { id: string } }).order.id;
  }
  async function putDraftAddress(id: string, address: Record<string, unknown>) {
    const { version } = await prisma.order.findUniqueOrThrow({ where: { id } });
    return send(
      "PUT",
      `/admin/orders/drafts/${id}/address`,
      desk,
      { address },
      {
        "if-match": String(version),
      },
    );
  }

  it("the book: on a write and on the list, in the reader's language; the stored text stays", async () => {
    const user = await asUser(app);
    const made = await send("POST", "/me/addresses", user.cookie, IN_TEHRAN());
    expect(made.statusCode, made.body).toBe(201);
    const stored = { city: "Tehran", province: "IR-23" };
    expect(made.json().address).toMatchObject({ ...stored, ...PERSIAN });

    const list = async (language: string) =>
      (
        await send("GET", "/me/addresses", user.cookie, undefined, { "accept-language": language })
      ).json().addresses[0];
    expect(await list("fa")).toMatchObject({ ...stored, ...PERSIAN });
    // No English translation of its own: the base name.
    expect(await list("en")).toMatchObject({ cityName: "Tehran", provinceName: "Tehran" });
  });

  it("null for text alone, and for the half a place does not say; a retired place keeps its names", async () => {
    const user = await asUser(app);
    const { divisionId: _none, ...text } = IN_TEHRAN();
    await send("POST", "/me/addresses", user.cookie, { ...text, city: "Tehran" });
    await send("POST", "/me/addresses", user.cookie, {
      ...text,
      city: "Shiraz",
      divisionId: tree.fars.id,
    });
    await send("POST", "/me/addresses", user.cookie, IN_TEHRAN());
    await prisma.division.update({ where: { id: tree.tehran.id }, data: { isActive: false } });
    const { addresses } = (await send("GET", "/me/addresses?sort=createdAt", user.cookie)).json();
    expect(
      addresses.map((one: Record<string, unknown>) => [one.city, one.cityName, one.provinceName]),
    ).toEqual([
      ["Tehran", null, null],
      ["Shiraz", null, "Fars"],
      ["Tehran", "تهران", "استان تهران"],
    ]);
  });

  it("the desk's: a person's page and list, and the address lookup", async () => {
    const user = await asUser(app);
    await send("POST", "/me/addresses", user.cookie, IN_TEHRAN());
    const id = user.id;
    for (const url of [
      `/admin/users/${id}/addresses`,
      `/admin/orders/drafts/lookup/customers/${id}/addresses`,
    ]) {
      const res = await send("GET", url, desk);
      expect(res.statusCode, `${url} ${res.body}`).toBe(200);
      expect(res.json().addresses, url).toMatchObject([
        { ...PERSIAN, divisionId: tree.tajrish.id },
      ]);
    }
    const page = await send("GET", `/admin/users/${id}`, desk);
    expect(page.json().user.addresses).toMatchObject([PERSIAN]);
  });

  it("🔴 an order's `shipTo`: on its page and in the list; frozen without them, and an address sent back as it came is taken", async () => {
    const user = await asUser(app);
    const id = await draftFor(user.id);
    const { firstName, address1, zip, countryCode, divisionId } = IN_TEHRAN();
    const set = await putDraftAddress(id, {
      firstName,
      address1,
      zip,
      countryCode,
      divisionId,
      city: "Tehran",
    });
    expect(set.statusCode, set.body).toBe(200);
    const { shipTo } = (await send("GET", `/admin/orders/${id}`, desk)).json().order;
    expect(shipTo).toMatchObject({ city: "Tehran", ...PERSIAN });
    const listed = (await send("GET", "/admin/orders?status=draft", desk)).json();
    expect(listed.orders).toHaveLength(1);
    expect(listed.orders[0].shipTo).toMatchObject(PERSIAN);

    const again = await putDraftAddress(id, shipTo as Record<string, unknown>);
    expect(again.statusCode, again.body).toBe(200);
    const row = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(row.shipTo).toMatchObject({ city: "Tehran", divisionId });
    expect(Object.keys(row.shipTo as object)).not.toContain("cityName");
    expect(Object.keys(row.shipTo as object)).not.toContain("provinceName");
  });

  it("five addresses cost the statements one does", async () => {
    const one = await asUser(app);
    const five = await asUser(app);
    await send("POST", "/me/addresses", one.cookie, IN_TEHRAN());
    for (let i = 0; i < 5; i += 1) {
      await send("POST", "/me/addresses", five.cookie, IN_TEHRAN());
    }
    const read = (cookie: string) => send("GET", "/me/addresses", cookie);
    await read(one.cookie);
    await read(five.cookie);
    const forOne = await countQueries(() => read(one.cookie));
    expect(forOne).toBeGreaterThan(0);
    expect(await countQueries(() => read(five.cookie))).toBe(forOne);
  });
});
