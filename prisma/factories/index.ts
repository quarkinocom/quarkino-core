import {
  defineFactory,
  dummyEmail,
  dummyMarker,
  dummyOrderNumber,
  tailedLength,
  type AnyFactory,
  type FactoryContext,
} from "./define.js";

/**
 * The factory registry (M30 T30.4). One entry per model that matters to a query
 * plan — the models the perf harness needs at volume, not every table in the
 * schema. Adding a model here is how it becomes available to `npm run dummy`.
 *
 * Every factory is pure: it builds a row and touches nothing. The runner in
 * `scripts/dummy.ts` owns the database, the chunking and the safety rails.
 */

/** Words that read as real text in either locale, rather than ASCII filler. */
function sentence(context: FactoryContext, words: number): string {
  return context.locale === "fa"
    ? context.faker.lorem.sentence({ min: words, max: words * 2 })
    : context.faker.lorem.sentence({ min: words, max: words * 2 });
}

const userFactory = defineFactory({
  model: "user",
  build(context) {
    const first = context.faker.person.firstName();
    const last = context.faker.person.lastName();
    return {
      email: dummyEmail(context.sequence),
      firstName: first,
      lastName: last,
      role: "CUSTOMER" as const,
      // A realistic mix: most accounts verified, a minority never completed it.
      emailVerifiedAt: context.faker.datatype.boolean({ probability: 0.8 })
        ? context.faker.date.past()
        : null,
      // The column is `locale`; `preferredLocale` is only its DTO alias (M27).
      locale: context.locale,
    };
  },
});

const entryFactory = defineFactory({
  model: "entry",
  needs: ["contentType"],
  build(context) {
    const title = context.faker.commerce.productName();
    const published = context.faker.datatype.boolean({ probability: 0.75 });
    return {
      contentTypeId: context.refs.contentType?.[0],
      title: `${title} ${context.sequence}`,
      slug: `dummy-entry-${context.sequence}`,
      urlEncode: `dummy-entry-${context.sequence}`,
      locale: context.locale,
      status: published ? ("PUBLISHED" as const) : ("DRAFT" as const),
      publishedAt: published ? context.faker.date.past() : null,
      data: {
        ...dummyMarker(),
        headline: title,
        body: context.faker.lorem.paragraphs(tailedLength(context, 2, 12)),
      },
    };
  },
});

const translationFactory = defineFactory({
  model: "translation",
  needs: ["entry"],
  build(context) {
    const entryIds = context.refs.entry ?? [];
    return {
      entityType: "entry",
      entityId: entryIds[context.sequence % Math.max(entryIds.length, 1)],
      field: "title",
      locale: context.locale === "fa" ? "fa" : "en",
      value: sentence(context, 3),
    };
  },
});

const orderFactory = defineFactory({
  model: "order",
  needs: ["user"],
  chunkSize: 2_000,
  build(context) {
    const userIds = context.refs.user ?? [];
    const subtotal = context.faker.number.int({ min: 5_000, max: 900_000 });
    const shipping = context.faker.helpers.arrayElement([0, 0, 0, 990, 1_490]);
    const total = subtotal + shipping;
    // VAT-inclusive pricing: the tax is inside the total, never added on top.
    const vat = Math.round(total - total / 1.22);
    return {
      orderNumber: dummyOrderNumber(context.sequence),
      userId: userIds.length ? userIds[context.sequence % userIds.length] : null,
      email: dummyEmail(context.sequence),
      stateKey: context.faker.helpers.arrayElement([
        "pending_payment",
        "paid",
        "paid",
        "shipped",
        "delivered",
      ]),
      currency: "EUR",
      subtotalCents: subtotal,
      shippingCents: shipping,
      totalCents: total,
      netCents: total - vat,
      vatCents: vat,
    };
  },
});

const REGISTRY: AnyFactory[] = [
  userFactory,
  entryFactory,
  translationFactory,
  orderFactory,
] as unknown as AnyFactory[];

export const factories = new Map(REGISTRY.map((f) => [f.model, f]));

export function getFactory(model: string): AnyFactory {
  const factory = factories.get(model);
  if (!factory) {
    throw new Error(
      `No factory for "${model}". Available: ${[...factories.keys()].sort().join(", ")}`,
    );
  }
  return factory;
}

/**
 * Named volume profiles. `small` reproduces the dataset the M25 harness used;
 * `large` is the one perf numbers should be measured against, because a p95
 * taken over a few hundred rows says nothing about behaviour at scale.
 */
export const PROFILES: Record<string, Record<string, number>> = {
  small: { user: 200, entry: 300, translation: 300, order: 200 },
  large: { user: 5_000, entry: 20_000, translation: 40_000, order: 20_000 },
};
