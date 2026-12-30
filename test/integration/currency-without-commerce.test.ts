import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * Currencies without commerce (M76 T76.2, IDEA-76.4 #1315).
 *
 * The currencies, their rates, the base currency and the spend converter are
 * the kernel's, so an instance running content alone has its base currency,
 * lists it in `/config` under the `commerce` key a client has always read, and
 * converts a metered spend in another currency. Before the move the base
 * currency was commerce's reference data: a content-only install had no
 * currency, `/config` answered `defaultCurrency: null`, and every row of a
 * foreign-currency spend came back `unknown_currency`.
 *
 * `/admin/currencies` is the kernel's too, so it runs without commerce, and
 * it still refuses what commerce's kept rows forbid: the kernel asks every
 * known unit's `currencyUses`, a disabled commerce's included, so an order
 * stored while the shop ran keeps its currency's minor unit (M76 T76.2).
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", async () => Object.assign(queues, makeQueueMocks()));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { convertSpend } = await import("../../src/services/currency/spend-conversion.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { asAdmin } = await import("../helpers/actors.js");

const CONTEXT = { siteName: "Quarkino Demo", baseCurrency: "EUR", defaultLocale: "en" };

let contentOnly: FastifyInstance;

beforeAll(async () => {
  contentOnly = await buildApp({ modules: ["content"] });
  await contentOnly.ready();
});

afterAll(async () => {
  await contentOnly?.close();
});

beforeEach(async () => {
  await resetDatabase();
  const report = await syncReferenceData(prisma, { modules: ["content"], context: CONTEXT });
  expect(report.failed).toEqual([]);
  await bustCurrencyCache();
});

describe("an instance running content alone", () => {
  it("has the install's base currency, which `/config` lists", async () => {
    const response = await contentOnly.inject({ method: "GET", url: "/config" });
    expect(response.statusCode).toBe(200);
    expect(response.json().commerce).toEqual({
      defaultCurrency: "EUR",
      currencies: [
        { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, symbolPosition: "BEFORE" },
      ],
    });
    // 11.2 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);

  it("converts a metered spend in another currency through the kernel's rates", async () => {
    await prisma.currency.create({
      data: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2 },
    });
    await prisma.exchangeRate.create({
      data: { fromCode: "USD", toCode: "EUR", rate: "0.5", effectiveAt: new Date("2026-01-01") },
    });
    await bustCurrencyCache();

    const composition = composeSelection(selectModules(["content"]), undefined);
    const converted = await runInComposition(composition, () =>
      convertSpend([{ currencyCode: "USD", costMinor: 1000 }], "EUR", new Date("2026-03-15")),
    );

    expect(converted.convertedMinor).toBe(500);
    expect(converted.unconvertible).toEqual([]);
  });
});

describe("/admin/currencies on an instance running content alone", () => {
  const patch = async (code: string, payload: object) =>
    contentOnly.inject({
      method: "PATCH",
      url: `/admin/currencies/${code}`,
      headers: { cookie: (await asAdmin(contentOnly)).cookie },
      payload,
    });

  beforeEach(async () => {
    await prisma.currency.createMany({
      data: [
        { code: "USD", name: "US dollar", symbol: "$", minorUnit: 2 },
        { code: "GBP", name: "Pound sterling", symbol: "£", minorUnit: 2 },
      ],
    });
    // Stored while commerce ran, and kept while it is off (M72 T72.3).
    await prisma.order.create({
      data: {
        orderNumber: "ORD-KEPT-1",
        email: "buyer@x.test",
        currency: "USD",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 820,
        vatCents: 180,
      },
    });
    await bustCurrencyCache();
  });

  it("runs: the currencies are listed", async () => {
    const res = await contentOnly.inject({
      method: "GET",
      url: "/admin/currencies/",
      headers: { cookie: (await asAdmin(contentOnly)).cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(
      res
        .json()
        .currencies.map((c: { code: string }) => c.code)
        .sort(),
    ).toEqual(["EUR", "GBP", "USD"]);
  });

  it("refuses USD's minor unit while commerce's kept order holds amounts in it, saying why", async () => {
    const res = await patch("USD", { minorUnit: 3 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toBe(
      "“USD” already has money recorded in it, so its minor unit can no longer change.",
    );
    expect((await prisma.currency.findUniqueOrThrow({ where: { code: "USD" } })).minorUnit).toBe(2);
  });

  it("refuses to switch USD off, naming the kept orders", async () => {
    const res = await patch("USD", { isActive: false });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toBe(
      "Currency “USD” is still in use: 1 order(s). Change those first.",
    );
    expect(res.json().error.details.uses).toEqual([{ use: "orders", count: 1 }]);
  });

  it("changes a currency nothing uses", async () => {
    const res = await patch("GBP", { minorUnit: 3, isActive: false });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ code: "GBP", minorUnit: 3, isActive: false });
  });
});
