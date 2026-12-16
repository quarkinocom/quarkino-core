import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ModuleDefinition } from "../../src/modules/types.js";

/**
 * Value filters (M76 T76.4): the two slots, the chain, and each of the three
 * points held to its contract where its owner decides the value, the Solidus
 * lesson: an extension point is only as stable as a test that fails when its
 * owner moves it.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { asDeveloper } = await import("../helpers/actors.js");
const { seedSellerIdentity } = await import("../helpers/fiscal.js");
const { guestCheckout, makeProduct, cartCookie, seedShop, setSetting } =
  await import("../endpoint/checkout/_fixtures.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { defineModule } = await import("../../src/modules/define.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { CART_LINE_VALIDATE, PRICE_ADJUST } =
  await import("../../src/modules/commerce/public/filter-points.js");
const { defineFilterPoint, defineValueFilter } =
  await import("../../src/services/value-filters/define.js");
const { applyValueFilters, hasValueFilters, ValueFilterContractError } =
  await import("../../src/services/value-filters/registry.js");
const { runDueContentSchedules } =
  await import("../../src/services/content/content-schedule.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;

// --- the mechanism, over points and handlers of a few probe units ----------------

const WORD = defineFilterPoint<string, { seed: string }>({
  id: "probe_points.word.build",
  since: "1.0.0",
  description: "A word, as the probe builds it.",
  accepts: (value) => typeof value === "string",
});
const points = defineModule({
  id: "probe_points",
  label: "Probe points",
  description: "Declares a point.",
  contributes: { filterPoints: [WORD] },
});
const appending = (id: string, order: number, letter: string) =>
  defineModule({
    id,
    label: id,
    description: `Appends ${letter}.`,
    contributes: {
      valueFilters: [
        defineValueFilter(WORD, { key: `${id}.append`, order, apply: (word) => word + letter }),
      ],
    },
  });
const handlersOnly = (id: string, filters: ReturnType<typeof defineValueFilter>[]) =>
  defineModule({ id, label: id, description: "Handlers.", contributes: { valueFilters: filters } });

const compose = (...modules: (string | ModuleDefinition)[]) =>
  composeUnits(selectModules(modules).units);

describe("a point and a handler are held to their shape where they are defined", () => {
  it("refuses a point whose id is not <unit>.<subject>.<act>, or that says no version", () => {
    const point = { since: "1.0.0", description: "d", accepts: () => true };
    expect(() => defineFilterPoint({ ...point, id: "price" })).toThrow(/<unit>.<subject>.<act>/);
    expect(() => defineFilterPoint({ ...point, id: "a.b.c", since: "soon" })).toThrow(/since/);
  });

  it("refuses a handler with no integer order, or no key of its unit", () => {
    const apply = (word: string) => word;
    expect(() => defineValueFilter(WORD, { key: "probe.x", order: 1.5, apply })).toThrow(/order/);
    expect(() => defineValueFilter(WORD, { key: "NoUnit", order: 1, apply })).toThrow(/key/);
  });
});

describe("the composition refuses what could never run", () => {
  it("refuses a handler for a point no unit composed there declares, naming both", () => {
    const orphan = appending("probe_orphan", 10, "o");
    expect(() => compose(orphan)).toThrow(
      /"probe_orphan" contributes "probe_orphan\.append" to valueFilters, which its registry refuses: it adjusts "probe_points\.word\.build", which no unit composed here declares/,
    );
  });

  it("refuses a point declared under another unit's id", () => {
    const liar = defineModule({
      id: "probe_liar",
      label: "Liar",
      description: "Declares commerce's point.",
      contributes: {
        filterPoints: [defineFilterPoint({ ...WORD, id: "commerce.price.cut" })],
      },
    });
    expect(() => compose(liar)).toThrow(
      /"probe_liar" declares the filter point "commerce\.price\.cut", whose id names "commerce"/,
    );
  });

  it("refuses two handlers at one order on one point, naming both (AC1)", () => {
    expect(() =>
      compose(points, appending("probe_a", 10, "a"), appending("probe_b", 10, "b")),
    ).toThrow(/"probe_a\.append" and "probe_b\.append" both run at order 10 on probe_points/);
  });
});

describe("the chain", () => {
  it("runs the handlers by their order, whatever order the modules were listed in (AC1)", () => {
    const early = appending("probe_early", 10, "a");
    const late = appending("probe_late", 20, "b");
    for (const listed of [
      [points, early, late],
      [points, late, early],
      [late, points, early],
    ]) {
      const composition = compose(...listed);
      expect(runInComposition(composition, () => applyValueFilters(WORD, "x", { seed: "s" }))).toBe(
        "xab",
      );
    }
  });

  it("throws naming the handler that answers with another type (AC2)", () => {
    const nulls = handlersOnly("probe_nulls", [
      defineValueFilter(PRICE_ADJUST, {
        key: "probe_nulls.nothing",
        order: 10,
        apply: () => null as never,
      }),
    ]);
    const composition = compose(...FIRST_PARTY, nulls);
    const amounts = { amountMinor: 100, compareAtMinor: null };
    const read = () =>
      runInComposition(composition, () => applyValueFilters(PRICE_ADJUST, amounts, {} as never));
    expect(read).toThrow(ValueFilterContractError);
    expect(read).toThrow(/"probe_nulls\.nothing" answered commerce\.price\.adjust/);
  });

  it("lets a handler add a refusal and never take one away", () => {
    const refusal = { messageKey: "probe_refuse.no" };
    const modules = handlersOnly("probe_refuse", [
      defineValueFilter(CART_LINE_VALIDATE, {
        key: "probe_refuse.first",
        order: 10,
        apply: (refusals) => [...refusals, refusal],
      }),
      defineValueFilter(CART_LINE_VALIDATE, {
        key: "probe_refuse.eraser",
        order: 20,
        apply: () => [],
      }),
    ]);
    const composition = compose(...FIRST_PARTY, modules);
    expect(() =>
      runInComposition(composition, () => applyValueFilters(CART_LINE_VALIDATE, [], {} as never)),
    ).toThrow(/"probe_refuse\.eraser" answered commerce\.cartLine\.validate/);
  });

  it("hands a handler a frozen value and a frozen context: it cannot change either", () => {
    const touches = (what: "value" | "context") =>
      handlersOnly(`probe_touch_${what}`, [
        defineValueFilter(PRICE_ADJUST, {
          key: `probe_touch_${what}.write`,
          order: 10,
          apply: (amounts, context) => {
            if (what === "value") (amounts as { amountMinor: number }).amountMinor = 0;
            else (context as { currency: string }).currency = "XXX";
            return amounts;
          },
        }),
      ]);
    for (const what of ["value", "context"] as const) {
      const composition = compose(...FIRST_PARTY, touches(what));
      expect(() =>
        runInComposition(composition, () =>
          applyValueFilters(PRICE_ADJUST, { amountMinor: 100, compareAtMinor: null }, {
            currency: "EUR",
          } as never),
        ),
      ).toThrow(TypeError);
    }
  });

  it("is a no-op where no handler is composed: the value itself, untouched (AC5)", () => {
    const composition = compose(...FIRST_PARTY);
    const amounts = { amountMinor: 100, compareAtMinor: null };
    runInComposition(composition, () => {
      expect(hasValueFilters(PRICE_ADJUST)).toBe(false);
      expect(applyValueFilters(PRICE_ADJUST, amounts, {} as never)).toBe(amounts);
    });
    // Not frozen: nothing was built or walked for a point nobody filters.
    expect(Object.isFrozen(amounts)).toBe(false);
  });
});

// --- each point, where its owner decides the value --------------------------------

/**
 * A module outside the core with a handler on each of the three points. A
 * folder of its own since #1419, so its refusals' keys have a list.
 */
const { probeFilters } = await import("../fixtures/modules/probe-filters/module.js");
const { expectError } = await import("../helpers/contract.js");
const { installPublishedErrorKeys, publishedErrorKeys } =
  await import("../../src/i18n/error-keys.js");

const WITH = {
  modules: [...FIRST_PARTY, probeFilters],
  composition: compose(...FIRST_PARTY, probeFilters),
  app: undefined as unknown as FastifyInstance,
  /** What the instance with the module publishes, which `expectError` reads. */
  keys: [] as readonly string[],
};

/** Hold a refusal to the list of the instance with the module, not of the last one built. */
function expectRefusalWith(res: Parameters<typeof expectError>[0]) {
  installPublishedErrorKeys(WITH.keys);
  return expectError(res, 422, "VALIDATION_FAILED");
}
const WITHOUT = { modules: [...FIRST_PARTY], app: undefined as unknown as FastifyInstance };

beforeAll(async () => {
  WITH.app = await buildApp({ modules: WITH.modules });
  WITH.keys = publishedErrorKeys();
  WITHOUT.app = await buildApp({ modules: WITHOUT.modules });
  await Promise.all([WITH.app.ready(), WITHOUT.app.ready()]);
});
afterAll(async () => {
  await WITH.app?.close();
  await WITHOUT.app?.close();
  await resetDatabase();
});
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("commerce.price.adjust: the adjusted price is the one charged, taxed and invoiced (AC3)", () => {
  let shop: Awaited<ReturnType<typeof seedShop>>;
  beforeEach(async () => {
    await seedOrderWorkflowForTest();
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
    await seedSellerIdentity();
  });

  it("reaches the storefront, the order line, its tax and the invoice line alike", async () => {
    const { orderId, response } = await guestCheckout(WITH.app, shop, "adjusted");
    expect(response.statusCode, response.body).toBe(201);

    const shown = await WITH.app.inject({ method: "GET", url: "/content/product/adjusted" });
    expect(shown.json().price.amountMinor).toBe(108_000);

    const [line] = (await findOrderById(orderId))!.lines;
    expect(line!.unitPriceCents).toBe(108_000);
    expect(line!.netCents! + line!.taxCents!).toBe(108_000);

    // An invoice is issued for a paid order; how it was paid is not this test's.
    await prisma.order.update({ where: { id: orderId }, data: { paidAt: new Date() } });
    const paid = (await findOrderById(orderId))!;
    await prisma.$transaction((tx) => issueInvoiceForOrder(tx, paid));
    const invoiced = await prisma.legalDocumentLine.findFirstOrThrow({
      where: { document: { orderId, kind: "INVOICE" }, reference: line!.reference },
    });
    expect(invoiced.unitPriceMinor).toBe(108_000);
    expect(invoiced.grossMinor).toBe(108_000);
  });

  it("is the price as it was where the module is not", async () => {
    const { orderId } = await guestCheckout(WITHOUT.app, shop, "plain");
    const order = (await findOrderById(orderId))!;
    expect(order.lines[0]!.unitPriceCents).toBe(120_000);
  });
});

describe("commerce.cartLine.validate: a refusal answers in the module's words (AC4)", () => {
  beforeEach(async () => {
    await seedShop();
  });

  async function addTwo(app: FastifyInstance, language: string) {
    const first = await makeProduct(`first-${language}`, 1000);
    const second = await makeProduct(`second-${language}`, 1000);
    const cookie = cartCookie(await app.inject({ method: "GET", url: "/cart" }));
    const add = (productId: string) =>
      app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie, "accept-language": language },
        payload: { productId },
      });
    return { first: await add(first.id), second: await add(second.id) };
  }

  it("refuses the second line with the module's message key, localised", async () => {
    const en = await addTwo(WITH.app, "en");
    expect(en.first.statusCode).toBeLessThan(300);
    // The key is the module's, and in the list the instance publishes (#1419):
    // the core throws it, and the module declares it beside its module.ts.
    expect(expectRefusalWith(en.second).key).toBe("probe_filters.one_per_cart");
    expect(en.second.json().error.message).toBe("Only 1 piece fits in a cart.");
    // The field names the same refusal, localised like the message.
    expect(en.second.json().error.details.fields.productEntryId).toBe(
      "Only 1 piece fits in a cart.",
    );

    const fa = await addTwo(WITH.app, "fa");
    expect(fa.second.json().error.message).toBe("فقط 1 قطعه در سبد جا می‌شود.");
  });

  it("adds both where the module is not", async () => {
    const { second } = await addTwo(WITHOUT.app, "en");
    expect(second.statusCode).toBeLessThan(300);
  });
});

describe("content.entry.beforePublish: both doors meet the refusal", () => {
  async function article(summary: string | null, scheduled = false) {
    const type = await prisma.contentType.upsert({
      where: { key: "article" },
      update: {},
      create: { key: "article", name: "Article", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "An article",
        slug: `article-${summary ?? "none"}-${scheduled}`,
        data: summary === null ? {} : { summary },
        ...(scheduled ? { scheduledPublishAt: new Date(Date.now() - 60_000) } : {}),
      },
    });
  }

  const publish = async (app: FastifyInstance, id: string) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${id}/publish`,
      headers: { cookie: (await asDeveloper(app)).cookie },
      payload: {},
    });

  it("refuses an editor, in the module's words, and the entry stays a draft", async () => {
    const entry = await article(null);
    const res = await publish(WITH.app, entry.id);
    expect(expectRefusalWith(res).key).toBe("probe_filters.needs_summary");
    expect(res.json().error.message).toBe("Write a summary before publishing.");
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).status).toBe(
      "DRAFT",
    );

    const written = await article("A summary.");
    expect((await publish(WITH.app, written.id)).statusCode).toBe(200);
  });

  it("skips a schedule and tells the operator why, where the module is", async () => {
    const entry = await article(null, true);
    const result = await runInComposition(WITH.composition, () =>
      runDueContentSchedules(new Date()),
    );
    expect(result).toMatchObject({ published: 0, skipped: 1 });
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).status).toBe(
      "DRAFT",
    );
    expect(notifyMock.notify).toHaveBeenCalledWith(
      "content.schedule_failed",
      expect.objectContaining({ reason: "Write a summary before publishing." }),
      expect.anything(),
    );
  });

  it("publishes both ways where the module is not", async () => {
    const edited = await article(null);
    expect((await publish(WITHOUT.app, edited.id)).statusCode).toBe(200);
    await article(null, true);
    const result = await runInComposition(compose(...FIRST_PARTY), () =>
      runDueContentSchedules(new Date()),
    );
    expect(result).toMatchObject({ published: 1, skipped: 0 });
  });
});
