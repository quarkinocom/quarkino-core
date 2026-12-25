import "dotenv/config";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "../../src/generated/prisma/client.js";
import {
  ORDER_RULES_SNAPSHOT_VERSION,
  type OrderRulesSnapshot,
} from "../../src/services/order/order-rules-snapshot.js";
import { assertSafeTarget, databaseName } from "../dummy/plan.js";
import { encryptSecret } from "../../src/lib/crypto/secret-box.js";
import { PERF_ADMIN_EMAIL, PERF_MEMBER_EMAIL } from "./accounts.js";
import { installProcessComposition } from "../../src/modules/composed.js";
import { instanceComposition } from "../../src/cli/instance-composition.js";

/**
 * Realistic-volume seed for performance benchmarking (M25 T25.5). Inflates a
 * dedicated `perf-article` content type with N published entries plus M demo
 * users, so `npm run perf:bench` measures latency against a non-trivial dataset
 * instead of the tiny functional seed. Idempotent: it only tops up to the
 * requested counts, and never touches real content.
 *
 *   npm run perf:seed -- --entries 500 --users 200
 *   npm run perf:seed -- --products 2000 --orders 6000   # the commerce slice (#11)
 *
 * ## The commerce slice (#11)
 *
 * `--products` also writes one guest cart, cookie `cart_token=perf-cart-token-0001`,
 * holding five of those pieces — what `GET /cart/` is benchmarked against —
 * and what `GET /cart/suggestions` draws from for them: a few saved-together
 * pairs per piece and every perf product's brand edge (`seedSuggestionSources`).
 *
 * `--products` clones the functional seed's first product — its data shape,
 * its media references, its brand — into N published pieces that vary in the
 * columns the catalogue filters and sorts on, each with an authored price in
 * the instance's default currency. `--orders` writes a year of paid orders
 * carrying the frozen tax snapshot the VAT report reads. Both need the
 * functional seed (`npm run prisma:seed`) to have run first, because the
 * `product` type, its brands and the currencies are its.
 *
 * ## The member slice (#1134)
 *
 * `--member` gives `perf-member@perf.test` the history a customer has: forty of
 * the perf orders, addresses, phones, a notification feed, saved articles and
 * searches, a wallet with its ledger, reviews, one return and one case. Every
 * `/me` read in the bench manifest acts as this account, so it is measured over
 * rows rather than over an empty account. Needs `--orders` to have run. It also
 * switches the wallet feature on, which is off by default.
 *
 * ## The media bytes (#1134)
 *
 * Run with the perf server's `MEDIA_STORAGE_MODE=in_process` and
 * `MEDIA_LOCAL_ROOT`, the seed writes the first public image's object and its
 * variants into that root (`seedMediaBytes`).
 *
 * ## The back-office slice (#1134)
 *
 * `--back-office` fills the operator lists that grow with activity and that no
 * other slice touches: subscribers, login attempts, redirects, 404 paths,
 * remarks, labels, glossary terms, campaigns, coupons, price lists, curated
 * collections, short links and their clicks, link-check results, payment
 * transactions, invitations, entry versions, form submissions, export jobs,
 * an import's touched records and service clients with their keys. It also writes the ONE parent each
 * parameterised list needs (a collection, a link-check run, an import job…),
 * without which the list could only be benchmarked as a 404. Every row is
 * keyed so a second run writes nothing.
 *
 * ## It refuses a database that is not disposable
 *
 * The seed writes to `DATABASE_URL`, and `dotenv` fills that from `.env` — the
 * development database — whenever the caller forgets to override it. So it
 * runs `npm run dummy`'s own guard first (`assertSafeTarget`): not in
 * production, and only into a `*_dev`, `*_test`, `*_perf`, `*_dummy` or
 * `qc_wt*` database unless `--force` says the caller meant it. It used to
 * write wherever it was pointed.
 */
/**
 * It was `perf_article`, and `GET /content/perf_article` answered 400 while
 * `/content/perf_article/{slug}` answered 200 (#1134): the public list took the
 * write's `-`-only grammar and every seed wrote `_`. #1144 widened the grammar
 * to both. The key stays hyphenated because the benchmark records name it.
 */
const PERF_TYPE_KEY = "perf-article";

/** The guest cart `GET /cart/` is benchmarked with: `--cookie "cart_token=<this>"`. */
const PERF_CART_TOKEN = "perf-cart-token-0001";
const PERF_CART_LINES = 5;

/** Values the catalogue filters on, cycled so every facet has a spread. */
const COLORS = ["black", "white", "brown", "red", "beige", "blue", "green"];
const MATERIALS = ["calfskin", "canvas", "lambskin", "suede", "patent"];
const CONDITIONS = ["new", "excellent", "very_good", "good"];
const COUNTRIES = ["IT", "DE", "FR", "ES", "NL", "AT"];

async function main(): Promise<void> {
  // What this instance runs, composed as the app composes it: the registries
  // the services read are the modules' (M76 D76.4).
  installProcessComposition(instanceComposition().composition);
  const { values } = parseArgs({
    options: {
      entries: { type: "string", default: "500" },
      users: { type: "string", default: "200" },
      products: { type: "string", default: "0" },
      orders: { type: "string", default: "0" },
      member: { type: "boolean", default: false },
      "back-office": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
    },
  });
  const targetEntries = Number(values.entries);
  const targetUsers = Number(values.users);
  const targetProducts = Number(values.products);
  const targetOrders = Number(values.orders);

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set.");
  assertSafeTarget({ databaseUrl, nodeEnv: process.env.NODE_ENV, force: values.force });
  const database = databaseName(databaseUrl);

  const adapter = new PrismaPg({ connectionString: databaseUrl });
  const prisma = new PrismaClient({ adapter });

  try {
    const type = await prisma.contentType.upsert({
      where: { key: PERF_TYPE_KEY },
      update: {},
      create: {
        key: PERF_TYPE_KEY,
        name: "Perf Article",
        kind: "COLLECTION",
        isRoutable: true,
        isActive: true,
        searchable: true,
      },
    });

    const haveEntries = await prisma.entry.count({ where: { contentTypeId: type.id } });
    if (haveEntries < targetEntries) {
      const now = new Date();
      const rows = Array.from({ length: targetEntries - haveEntries }, (_, k) => {
        const i = haveEntries + k;
        return {
          organizationId: ROOT_ORGANIZATION_ID,
          contentTypeId: type.id,
          title: `Perf Article ${i}`,
          slug: `perf-article-${i}`,
          locale: "en",
          status: "PUBLISHED" as const,
          publishedAt: now,
          data: { headline: `Perf Article ${i}`, body: "Lorem ipsum ".repeat(20) },
        };
      });
      await prisma.entry.createMany({ data: rows, skipDuplicates: true });
    }

    const haveUsers = await prisma.user.count({
      where: { email: { startsWith: "perf-user-" } },
    });
    if (haveUsers < targetUsers) {
      const rows = Array.from({ length: targetUsers - haveUsers }, (_, k) => {
        const i = haveUsers + k;
        return {
          email: `perf-user-${i}@perf.test`,
          firstName: "Perf",
          lastName: `User ${i}`,
          role: "CUSTOMER" as const,
        };
      });
      await prisma.user.createMany({ data: rows, skipDuplicates: true });
    }

    const products = targetProducts > 0 ? await seedProducts(prisma, targetProducts) : 0;
    if (products > 0) {
      await seedCart(prisma);
      await seedSuggestionSources(prisma);
    }
    const orders = targetOrders > 0 ? await seedOrders(prisma, targetOrders) : 0;
    if (values.member) await seedMember(prisma);
    if (values["back-office"]) await seedBackOffice(prisma);
    await seedMediaBytes(prisma);

    const [entries, users] = await Promise.all([
      prisma.entry.count({ where: { contentTypeId: type.id } }),
      prisma.user.count({ where: { email: { startsWith: "perf-user-" } } }),
    ]);
    console.log(
      `perf seed ready in "${database}": content type "${PERF_TYPE_KEY}" with ${entries} entries, ` +
        `${users} demo users, ${products} perf products, ${orders} perf orders.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * N published products shaped like the functional seed's, each priced.
 *
 * Cloned from a real seeded product rather than invented, so the listing reads
 * the same JSON — media references, a brand id, the section bodies — that a
 * real piece carries; a perf product with an empty `data` would make the card
 * mapper look free.
 */
async function seedProducts(prisma: PrismaClient, target: number): Promise<number> {
  const productType = await prisma.contentType.findUnique({ where: { key: "product" } });
  const template = productType
    ? await prisma.entry.findFirst({
        where: { contentTypeId: productType.id, slug: { not: { startsWith: "perf-bag-" } } },
        orderBy: { createdAt: "asc" },
      })
    : null;
  const currency = await prisma.currency.findFirst({ where: { isDefault: true } });
  if (!productType || !template || !currency) {
    throw new Error(
      "The commerce slice needs the functional seed: a `product` type with at least one product " +
        "and a default currency. Run `npm run prisma:seed` against this database first.",
    );
  }
  const brands = await prisma.entry.findMany({
    where: { contentType: { key: "brand" }, status: "PUBLISHED" },
    select: { id: true },
  });

  const have = await prisma.entry.count({
    where: { contentTypeId: productType.id, slug: { startsWith: "perf-bag-" } },
  });
  const base = template.data as Record<string, unknown>;
  const now = Date.now();
  for (let start = have; start < target; start += 500) {
    const rows = Array.from({ length: Math.min(500, target - start) }, (_, k) => {
      const i = start + k;
      return {
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: productType.id,
        title: `Perf Bag ${i}`,
        slug: `perf-bag-${i}`,
        urlEncode: `perf-bag-${i}`,
        locale: template.locale,
        status: "PUBLISHED" as const,
        // Spread over time, so "newest" sorts on real differences.
        publishedAt: new Date(now - i * 60_000),
        data: {
          ...base,
          ...(brands.length > 0 ? { brand: brands[i % brands.length]!.id } : {}),
          price_cents: 50_000 + (i % 97) * 1_000,
          availability: i % 5 === 0 ? "sold_out" : "in_stock",
          featured: i % 11 === 0,
          color: COLORS[i % COLORS.length],
          material: MATERIALS[i % MATERIALS.length],
          condition: CONDITIONS[i % CONDITIONS.length],
          reference: `PERF-${i}`,
        },
      };
    });
    await prisma.entry.createMany({ data: rows, skipDuplicates: true });
  }

  // One authored price per perf product, in the default currency — the row
  // the listing's price resolver reads.
  const unpriced = await prisma.entry.findMany({
    where: {
      contentTypeId: productType.id,
      slug: { startsWith: "perf-bag-" },
      prices: { none: {} },
    },
    select: { id: true, data: true },
  });
  for (let start = 0; start < unpriced.length; start += 1_000) {
    await prisma.entryPrice.createMany({
      data: unpriced.slice(start, start + 1_000).map((entry) => ({
        entryId: entry.id,
        currencyCode: currency.code,
        amountMinor: Number((entry.data as { price_cents?: number }).price_cents ?? 0),
      })),
      skipDuplicates: true,
    });
  }

  return prisma.entry.count({
    where: { contentTypeId: productType.id, slug: { startsWith: "perf-bag-" } },
  });
}

/**
 * One guest cart of perf products, so the cart read has lines to price.
 *
 * An empty cart answers 200 too, and a benchmark of it would measure the path
 * that does nothing. Five lines is a full basket for a one-of-one shop.
 */
async function seedCart(prisma: PrismaClient): Promise<void> {
  const pieces = await prisma.entry.findMany({
    where: { slug: { in: Array.from({ length: PERF_CART_LINES }, (_, i) => `perf-bag-${i + 1}`) } },
    select: { id: true, slug: true, data: true },
  });
  await prisma.cart.upsert({
    where: { token: PERF_CART_TOKEN },
    update: {},
    create: { id: "perf-cart", token: PERF_CART_TOKEN, organizationId: ROOT_ORGANIZATION_ID },
  });
  await prisma.cartLine.createMany({
    data: pieces.map((piece) => ({
      id: `perf-line-${piece.slug}`,
      cartId: "perf-cart",
      productEntryId: piece.id,
      unitPriceCents: Number((piece.data as { price_cents?: number }).price_cents ?? 0),
    })),
    skipDuplicates: true,
  });
}

/** Products each of the perf cart's pieces is saved together with. */
const PERF_PAIRS_PER_LINE = 3;

/**
 * What `GET /cart/suggestions` draws from, for the perf cart's pieces.
 *
 * Without it the read finds nothing and answers an empty list, so its bench
 * would measure the path that builds no card. Two sources, as the read has:
 *
 * - **The brand edges** every perf product implies. `createMany` skips the
 *   reference sync a real write runs, so a perf product's `brand` id had no
 *   `EntryReference` row; the second source reads those rows. Written for every
 *   perf product, so the edges the basket shares number in the hundreds and the
 *   read meets its cap of 500.
 * - **A few saved-together pairs** per piece, fewer than the row asks for, so
 *   the first source does not fill it alone and the second is read too.
 *
 * Idempotent: both writes skip the rows that exist.
 */
async function seedSuggestionSources(prisma: PrismaClient): Promise<void> {
  const products = await prisma.entry.findMany({
    where: { slug: { startsWith: "perf-bag-" }, contentType: { key: "product" } },
    select: { id: true, slug: true, data: true },
  });
  const brands = new Set(
    (
      await prisma.entry.findMany({
        where: { contentType: { key: "brand" } },
        select: { id: true },
      })
    ).map((row) => row.id),
  );
  const edges = products.flatMap((product) => {
    const brand = (product.data as { brand?: unknown }).brand;
    return typeof brand === "string" && brands.has(brand)
      ? [{ fromEntryId: product.id, toEntryId: brand, fieldKey: "brand", sortOrder: 0 }]
      : [];
  });
  for (let start = 0; start < edges.length; start += 1_000) {
    await prisma.entryReference.createMany({
      data: edges.slice(start, start + 1_000),
      skipDuplicates: true,
    });
  }

  const bySlug = new Map(products.map((product) => [product.slug, product.id]));
  const pairs = Array.from({ length: PERF_CART_LINES }, (_, line) => {
    const entryId = bySlug.get(`perf-bag-${line + 1}`);
    return Array.from({ length: PERF_PAIRS_PER_LINE }, (_, k) => {
      // Pieces past the cart's own, distinct per line, strongest first.
      const relatedId = bySlug.get(`perf-bag-${100 + line * PERF_PAIRS_PER_LINE + k}`);
      return entryId && relatedId ? [{ entryId, relatedId, support: 50 - k * 10 }] : [];
    }).flat();
  }).flat();
  await prisma.entryRelatedEntry.createMany({ data: pairs, skipDuplicates: true });
}

/**
 * A year of paid orders carrying the frozen tax snapshot the VAT report reads.
 *
 * `createMany` rather than checkout, for the reason the report budget test
 * gives: this is a volume fixture, and six thousand checkouts would make the
 * seed the slowest thing in the run.
 */
async function seedOrders(prisma: PrismaClient, target: number): Promise<number> {
  const currency = await prisma.currency.findFirst({ where: { isDefault: true } });
  if (!currency) {
    throw new Error("The order slice needs a default currency. Run `npm run prisma:seed` first.");
  }
  const have = await prisma.order.count({ where: { orderNumber: { startsWith: "PERF-" } } });
  const now = Date.now();
  for (let start = have; start < target; start += 1_000) {
    const rows = Array.from({ length: Math.min(1_000, target - start) }, (_, k) => {
      const i = start + k;
      const net = 20_000 + (i % 50) * 1_000;
      const vat = Math.round(net * 0.22);
      return {
        id: `perf-order-${i}`,
        organizationId: ROOT_ORGANIZATION_ID,
        orderNumber: `PERF-${i}`,
        email: `perf-buyer-${i % 900}@perf.test`,
        stateKey: "processing",
        // One order roughly every ninety minutes over the last year.
        paidAt: new Date(now - (i % 365) * 86_400_000 - (i % 16) * 5_400_000),
        currency: currency.code,
        subtotalCents: net + vat,
        shippingCents: 0,
        totalCents: net + vat,
        netCents: net,
        vatCents: vat,
        refundedCents: 0,
        rulesSnapshot: orderSnapshot(i, currency, new Date(now - (i % 365) * 86_400_000)),
        taxBreakdown: [{ key: "vat", label: "VAT", percent: 22, amountMinor: vat }],
      };
    });
    await prisma.order.createMany({ data: rows, skipDuplicates: true });
  }
  return prisma.order.count({ where: { orderNumber: { startsWith: "PERF-" } } });
}

/**
 * The rules snapshot checkout freezes onto an order, whole.
 *
 * Typed as the real `OrderRulesSnapshot` so the compiler keeps this fixture the
 * shape checkout writes. It matters for the VAT report specifically: that
 * report materialises every order in the window WITH its snapshot, so the
 * snapshot's size is part of what is being measured. The first version of this
 * seed froze only `tax.place` and `tax.zone` — 164 bytes where checkout writes
 * a couple of kilobytes — and a report timed against it looked cheaper than it
 * is.
 */
function orderSnapshot(
  i: number,
  currency: { code: string; minorUnit: number; symbol: string; symbolPosition: string },
  at: Date,
): Prisma.InputJsonObject {
  const country = COUNTRIES[i % COUNTRIES.length]!;
  const snapshot: OrderRulesSnapshot = {
    version: ORDER_RULES_SNAPSHOT_VERSION,
    at: at.toISOString(),
    currency: {
      code: currency.code,
      minorUnit: currency.minorUnit,
      symbol: currency.symbol,
      symbolPosition: currency.symbolPosition === "AFTER" ? "AFTER" : "BEFORE",
    },
    money: {
      taxBehavior: "INCLUSIVE",
      rounding: "per_line",
      discountTreatment: "before_tax",
      shippingBasis: "proportional",
      defaultTaxClassKey: "standard",
    },
    tax: {
      at: at.toISOString(),
      supplyKind: "PHYSICAL",
      behavior: "INCLUSIVE",
      originCountry: "IT",
      place: {
        countryCode: country,
        regionCode: null,
        postcode: `${10_000 + (i % 89_999)}`,
        basisUsed: "shipping",
        reason: "basis",
      },
      evidence: {
        policy: "require_two_matching",
        items: [
          { source: "billingCountry", countryCode: country },
          { source: "ipCountry", countryCode: country },
        ],
        countryCode: country,
        agreeing: 2,
        conflict: false,
        satisfied: true,
      },
      zone: { key: "eu", level: "union" },
      treatment: {
        kind: "standard",
        reverseCharge: false,
        zeroRatedReason: null,
        noteKey: null,
        exemptionReference: null,
        reverseChargeDenied: "not_business",
        certificateExpired: false,
      },
      buyer: {
        isBusiness: false,
        vatIdCountry: null,
        vatIdValid: null,
        vatIdSource: null,
        vatIdUnverified: null,
      },
      rates: {
        standard: [{ key: "vat", percent: 22, compound: false, kind: "vat" }],
        reduced: [{ key: "vat_reduced", percent: 10, compound: false, kind: "vat" }],
        shipping: [{ key: "vat", percent: 22, compound: false, kind: "vat" }],
      },
    },
    pricing: {
      priceListId: null,
      customerGroupKey: i % 7 === 0 ? "vip" : null,
      campaignKeys: i % 13 === 0 ? ["autumn-sale"] : [],
      baseCurrencyCode: currency.code,
    },
    workflowVersion: 1,
    couponCodes: [],
    shipping: {
      methodKey: "courier",
      zoneKey: "eu",
      appliedRules: ["flat_rate", "free_over_threshold"],
      amountMinor: 0,
      taxClassKey: "standard",
    },
  };
  return snapshot as unknown as Prisma.InputJsonObject;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/** How much history the perf member carries: a busy customer, not an outlier. */
const MEMBER = {
  email: PERF_MEMBER_EMAIL,
  orders: 40,
  addresses: 5,
  phones: 2,
  notifications: 60,
  saved: 20,
  searches: 3,
  ledger: 40,
  reviews: 10,
} as const;

/**
 * The member slice. Idempotent: each part is written once, keyed on something
 * the part owns, so a second run changes nothing.
 */
async function seedMember(prisma: PrismaClient): Promise<void> {
  const member = await prisma.user.upsert({
    where: { email: MEMBER.email },
    update: {},
    create: {
      email: MEMBER.email,
      firstName: "Perf",
      lastName: "Member",
      role: "CUSTOMER",
      emailVerifiedAt: new Date(),
    },
  });
  const userId = member.id;

  const orderIds = Array.from({ length: MEMBER.orders }, (_, i) => `perf-order-${i}`);
  const attached = await prisma.order.updateMany({
    where: { id: { in: orderIds } },
    data: { userId, email: MEMBER.email },
  });
  if (attached.count === 0) {
    throw new Error("The member slice needs the perf orders. Run with --orders first.");
  }

  // The wallet is a feature an instance switches on, and it is off by default:
  // every `/me/wallets` read answers 404 until it is. The perf database is
  // disposable, so the slice switches it on rather than the runbook asking.
  await prisma.featureFlag.upsert({
    where: { key: "wallet" },
    create: { key: "wallet", enabled: true },
    update: { enabled: true },
  });

  if ((await prisma.address.count({ where: { userId } })) === 0) {
    await prisma.address.createMany({
      data: Array.from({ length: MEMBER.addresses }, (_, i) => ({
        userId,
        address1: `Via Perf ${i + 1}`,
        city: "Milano",
        zip: `2012${i}`,
        countryCode: "IT",
        isDefault: i === 0,
      })),
    });
  }
  if ((await prisma.userPhone.count({ where: { userId } })) === 0) {
    await prisma.userPhone.createMany({
      data: Array.from({ length: MEMBER.phones }, (_, i) => ({
        userId,
        number: `+3902000000${i}`,
        isPrimary: i === 0,
      })),
    });
  }
  if ((await prisma.userNotification.count({ where: { userId } })) === 0) {
    await prisma.userNotification.createMany({
      data: Array.from({ length: MEMBER.notifications }, (_, i) => ({
        userId,
        kind: "system",
        title: `Perf notification ${i}`,
        body: "Something happened to your account.",
        readAt: i % 3 === 0 ? new Date() : null,
      })),
    });
  }

  const articles = await prisma.entry.findMany({
    where: { contentType: { key: PERF_TYPE_KEY }, status: "PUBLISHED" },
    select: { id: true },
    take: MEMBER.saved,
    orderBy: { id: "asc" },
  });
  await prisma.userRelation.createMany({
    data: articles.map((a) => ({
      userId,
      targetType: "entry",
      targetId: a.id,
      type: "favourite",
    })),
    skipDuplicates: true,
  });

  if ((await prisma.savedSearch.count({ where: { userId } })) === 0) {
    await prisma.savedSearch.createMany({
      data: Array.from({ length: MEMBER.searches }, (_, i) => ({
        userId,
        name: `Perf search ${i}`,
        typeKey: "product",
        filters: {},
      })),
    });
  }

  const currency = await prisma.currency.findFirst({ where: { isDefault: true } });
  if (currency && (await prisma.wallet.count({ where: { ownerUserId: userId } })) === 0) {
    // The balance is the ledger's sum, as the service asserts on every write.
    const amount = 1_000;
    await prisma.wallet.create({
      data: {
        ownerUserId: userId,
        code: "STORE-CREDIT",
        title: "Store credit",
        currencyCode: currency.code,
        isDefault: true,
        balanceMinor: amount * MEMBER.ledger,
        ledger: {
          create: Array.from({ length: MEMBER.ledger }, () => ({
            direction: "CREDIT" as const,
            amountMinor: amount,
            kind: "ADMIN_ADJUST" as const,
          })),
        },
      },
    });
  }

  // On the type whose comments and reviews are switched on; a product's are not.
  const product = await prisma.entry.findFirst({
    where: { contentType: { key: "ugc_product" }, status: "PUBLISHED" },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  if (product && (await prisma.ugcPost.count({ where: { userId } })) === 0) {
    await prisma.ugcPost.createMany({
      data: Array.from({ length: MEMBER.reviews }, (_, i) => ({
        kind: "COMMENT" as const,
        entryId: product.id,
        userId,
        bodySource: `Perf comment ${i}`,
        bodyHtml: `<p>Perf comment ${i}</p>`,
        status: i % 2 === 0 ? ("APPROVED" as const) : ("PENDING" as const),
      })),
    });
  }

  const [reason, state] = await Promise.all([
    prisma.claimReason.findFirst({ select: { key: true } }),
    prisma.claimState.findFirst({ where: { isInitial: true }, select: { key: true } }),
  ]);
  if (reason && state) {
    await prisma.claim.upsert({
      where: { claimNumber: "PERF-CLM-1" },
      update: {},
      create: {
        claimNumber: "PERF-CLM-1",
        orderId: orderIds[0]!,
        userId,
        email: MEMBER.email,
        reasonKey: reason.key,
        stateKey: state.key,
      },
    });
  }

  const caseType = await prisma.contentType.findFirst({
    where: { key: "case_service" },
    select: { id: true },
  });
  if (caseType) {
    const service = await prisma.entry.findFirst({
      where: { contentTypeId: caseType.id, status: "PUBLISHED" },
      select: { id: true },
    });
    await prisma.case.upsert({
      where: { trackingCode: "PERF-CASE-1" },
      update: {},
      create: {
        userId,
        contentTypeId: caseType.id,
        entryId: service?.id ?? null,
        trackingCode: "PERF-CASE-1",
      },
    });
  }

  // A membership the member holds, for `/me/memberships/{id}` and its next charge.
  const category = await prisma.membershipPlanCategory.upsert({
    where: { organizationId_key: { organizationId: ROOT_ORGANIZATION_ID, key: "perf-category" } },
    update: {},
    create: { key: "perf-category", name: "Perf plans" },
  });
  const plan = await prisma.membershipPlan.upsert({
    where: { organizationId_key: { organizationId: ROOT_ORGANIZATION_ID, key: "perf-plan" } },
    update: {},
    create: {
      key: "perf-plan",
      name: "Perf plan",
      categoryId: category.id,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 1,
    },
  });
  if ((await prisma.subscription.count({ where: { userId, planId: plan.id } })) === 0) {
    await prisma.subscription.create({
      data: {
        userId,
        planId: plan.id,
        planCategoryId: category.id,
        startsAt: new Date(Date.now() - 30 * 86_400_000),
        endsAt: new Date(Date.now() + 30 * 86_400_000),
        source: "GRANTED",
        grantReason: "perf seed",
      },
    });
  }

  await seedDocuments(prisma, member.id);
  await seedTopUpProducts(prisma);
  await seedPayments(prisma, member.id);
  await seedDeposits(prisma, member.id);
  await seedIdentities(prisma, member.id);

  console.log(`member slice ready: ${MEMBER.email} holds ${attached.count} perf orders.`);
}

/**
 * A payer's payments (M81 T81.8): three payment methods a payer may choose
 * among, and sixty attempts of the member's own, most of them settled, some
 * open under the offline method and a few refused, each naming the method it
 * was started with. So `/payments/methods` reads methods that exist, and
 * `/me/payments` pages over a history and resolves each row's method, as an
 * account that has paid for things does. The `payments` feature is switched on
 * for the same reason the wallet's is: it is off by default.
 */
async function seedPayments(prisma: PrismaClient, memberId: string): Promise<void> {
  await prisma.featureFlag.upsert({
    where: { key: "payments" },
    create: { key: "payments", enabled: true },
    update: { enabled: true },
  });
  await prisma.paymentMethod.createMany({
    data: [
      { key: "perf_card", title: "Card", providerKey: "stripe", sortOrder: 0 },
      {
        key: "perf_bank_transfer",
        title: "Bank transfer",
        providerKey: "offline",
        isOffline: true,
        description: "Pay to IBAN XX00 0000 0000 0000 and send the receipt.",
        sortOrder: 1,
      },
      { key: "perf_gateway", title: "Gateway", providerKey: "zarinpal", sortOrder: 2 },
    ],
    skipDuplicates: true,
  });
  if ((await prisma.paymentTransaction.count({ where: { userId: memberId } })) > 0) return;
  const day = 24 * 60 * 60 * 1_000;
  await prisma.paymentTransaction.createMany({
    data: Array.from({ length: 60 }, (_, index) => {
      const at = new Date(Date.now() - (index + 1) * day);
      const offline = index % 3 === 0;
      const status = index < 4 ? "PENDING" : index % 10 === 0 ? "FAILED" : ("CONFIRMED" as const);
      return {
        providerKey: offline ? "offline" : "stripe",
        methodKey: offline ? "perf_bank_transfer" : "perf_card",
        amountMinor: 5_000 + index * 250,
        currencyCode: "EUR",
        status,
        userId: memberId,
        relatedType: "perf_record",
        relatedId: `perf-record-${index + 1}`,
        trackingCode: `PERF-PAY-${String(index + 1).padStart(4, "0")}`,
        idempotencyKey: `perf-member-payment-${index + 1}`,
        createdAt: at,
        confirmedAt: status === "CONFIRMED" ? at : null,
        failedAt: status === "FAILED" ? at : null,
        reason: status === "FAILED" ? "Not our account." : null,
      };
    }),
    skipDuplicates: true,
  });
}

/**
 * The member's outside identities (M81 T81.11): two, of two providers, as a
 * person who uses two messengers has. A list is at most one per provider, so
 * this is the list at its usual length; the providers are keys no composed
 * module declares, which is the path that falls back to the key for a label.
 */
async function seedIdentities(prisma: PrismaClient, memberId: string): Promise<void> {
  const now = new Date();
  await prisma.externalIdentity.createMany({
    data: ["perf_messenger", "perf_partner"].map((provider, index) => ({
      userId: memberId,
      provider,
      subject: `perf-${provider}-${index + 1}`,
      profile: { displayName: "Perf Member", handle: "perf_member" },
      verifiedAt: now,
      lastSeenAt: now,
    })),
    skipDuplicates: true,
  });
}

/**
 * The member's purchase history (M81 T81.10): sixty deposits into their
 * wallet, two in three paid through a payment method with the attempt that
 * paid it, the rest bought at a store. So `/me/wallets/{id}/deposits` pages
 * over a history and asks the payments module for a page of payments, as an
 * account that has topped up for a year does. Needs the member's wallet and
 * the payment methods above.
 */
async function seedDeposits(prisma: PrismaClient, memberId: string): Promise<void> {
  const wallet = await prisma.wallet.findFirst({ where: { ownerUserId: memberId } });
  if (!wallet) return;
  if ((await prisma.walletDeposit.count({ where: { walletId: wallet.id } })) > 0) return;
  const day = 24 * 60 * 60 * 1_000;
  const rows = Array.from({ length: 60 }, (_, index) => {
    const at = new Date(Date.now() - (index + 1) * day);
    const byStore = index % 3 === 2;
    const product = index % 2 === 0;
    const status: "PENDING" | "FAILED" | "PAID" =
      index < 3 ? "PENDING" : index % 10 === 0 ? "FAILED" : "PAID";
    return {
      id: `perf-deposit-${String(index + 1).padStart(3, "0")}`,
      at,
      byStore,
      status,
      amountMinor: 1_000 + index * 100,
      priceMinor: product ? 950 + index * 95 : null,
      productKey: product ? `perf_coins_${(index % 20) + 1}` : null,
      methodKey: index % 2 === 0 ? "perf_bank_transfer" : "perf_card",
    };
  });
  await prisma.walletDeposit.createMany({
    data: rows.map((row) => ({
      id: row.id,
      walletId: wallet.id,
      amountMinor: row.amountMinor,
      currencyCode: wallet.currencyCode,
      status: row.status,
      priceMinor: row.priceMinor,
      priceCurrencyCode: row.priceMinor === null ? null : wallet.currencyCode,
      productKey: row.productKey,
      productTitle: row.productKey === null ? null : `Perf ${row.productKey}`,
      receiptProviderKey: row.byStore ? "perf_store" : null,
      paymentMethodKey: row.byStore ? null : row.methodKey,
      createdAt: row.at,
      paidAt: row.status === "PAID" ? row.at : null,
    })),
    skipDuplicates: true,
  });
  await prisma.paymentTransaction.createMany({
    data: rows
      .filter((row) => !row.byStore)
      .map((row) => ({
        providerKey: row.methodKey === "perf_card" ? "stripe" : "offline",
        methodKey: row.methodKey,
        amountMinor: row.priceMinor ?? row.amountMinor,
        currencyCode: wallet.currencyCode,
        status: row.status === "PAID" ? "CONFIRMED" : row.status,
        userId: memberId,
        relatedType: "wallet_deposit",
        relatedId: row.id,
        trackingCode: `PERF-DEP-${row.id.slice(-3)}`,
        idempotencyKey: `perf-member-deposit-${row.id}`,
        createdAt: row.at,
        confirmedAt: row.status === "PAID" ? row.at : null,
        failedAt: row.status === "FAILED" ? row.at : null,
        reason: row.status === "FAILED" ? "The receipt shows another account." : null,
      })),
    skipDuplicates: true,
  });
}

/**
 * Wallet top-up products (M80 T80.5): twenty on sale, and the mode that lists
 * them. No store's module is composed in the perf instance, so the public list
 * reads all twenty and answers none: the read is what is measured, and it is
 * the read an instance with a store pays.
 */
async function seedTopUpProducts(prisma: PrismaClient): Promise<void> {
  await prisma.walletTopUpProduct.createMany({
    data: Array.from({ length: 20 }, (_, index) => ({
      key: `perf_coins_${index + 1}`,
      title: `Perf coins ${index + 1}`,
      creditMinor: (index + 1) * 1_000,
      priceMinor: (index + 1) * 950,
      currencyCode: "EUR",
      priceCurrencyCode: "EUR",
      providerKey: "perf_store",
      providerProductId: `perf.sku.${index + 1}`,
      sortOrder: index,
      enabled: true,
    })),
    skipDuplicates: true,
  });
  await prisma.setting.upsert({
    where: { key: "wallet_deposit_mode" },
    update: { value: "both" },
    create: {
      key: "wallet_deposit_mode",
      group: "wallet",
      label: "What a wallet top-up may be",
      type: "SELECT",
      value: "both",
    },
  });
}

/**
 * Documents a person accepts (M80 T80.15): three, each with two versions in
 * force one after the other and a draft, and the member's acceptance of the
 * FIRST version of one. So `/me/documents` answers the mixed case a real
 * account is in: one document accepted in an older version, two owed.
 */
async function seedDocuments(prisma: PrismaClient, memberId: string): Promise<void> {
  const day = 24 * 60 * 60 * 1_000;
  const body = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(60);
  for (const key of ["terms", "privacy", "refund-policy"]) {
    const document = await prisma.termsDocument.upsert({
      where: { key },
      update: {},
      create: { key, title: `Perf ${key}` },
    });
    if ((await prisma.termsDocumentVersion.count({ where: { documentId: document.id } })) > 0) {
      continue;
    }
    const published = new Date(Date.now() - 90 * day);
    await prisma.termsDocumentVersion.createMany({
      data: [
        { version: 1, effectiveAt: new Date(Date.now() - 60 * day), publishedAt: published },
        { version: 2, effectiveAt: new Date(Date.now() - 5 * day), publishedAt: published },
        { version: 3, effectiveAt: null, publishedAt: null },
      ].map((version) => ({
        ...version,
        documentId: document.id,
        bodies: { en: body, fa: body },
      })),
    });
  }
  const terms = await prisma.termsDocument.findUniqueOrThrow({
    where: { key: "terms" },
    include: { versions: { where: { version: 1 } } },
  });
  await prisma.termsAcceptance.createMany({
    data: [{ userId: memberId, documentId: terms.id, versionId: terms.versions[0]!.id }],
    skipDuplicates: true,
  });
}

/**
 * The bytes behind the image `GET /media/{assetId}` is measured on.
 *
 * The functional seed writes asset ROWS and no objects. A media read of a row
 * with no object answers 500, and a bench that took its storage from `.env`
 * would read a real bucket. So the perf server runs with in-process storage
 * (`MEDIA_STORAGE_MODE=in_process`, `MEDIA_LOCAL_ROOT`), and this writes the
 * first public image and each of its variants there, as noise: a flat image
 * compresses to a few hundred bytes and would measure a response no real
 * image is. Skipped unless the same variables are set here.
 */
async function seedMediaBytes(prisma: PrismaClient): Promise<void> {
  const root = process.env.MEDIA_LOCAL_ROOT;
  if (process.env.MEDIA_STORAGE_MODE !== "in_process" || !root) return;
  const asset = await prisma.asset.findFirst({
    where: { kind: "IMAGE", isPrivate: false },
    orderBy: { id: "asc" },
  });
  if (!asset) return;
  const { default: sharp } = await import("sharp");
  const { randomBytes } = await import("node:crypto");
  const { mkdir, stat } = await import("node:fs/promises");
  const { dirname, resolve } = await import("node:path");
  const variants = Object.values(
    (asset.variants ?? {}) as Record<string, { key?: string; width?: number; height?: number }>,
  );
  const objects = [
    { key: asset.storageKey, width: asset.width ?? 400, height: asset.height ?? 120, png: true },
    ...variants.flatMap((v) =>
      v.key ? [{ key: v.key, width: v.width ?? 400, height: v.height ?? 120, png: false }] : [],
    ),
  ];
  for (const object of objects) {
    const file = resolve(root, object.key);
    if (await stat(file).catch(() => null)) continue;
    await mkdir(dirname(file), { recursive: true });
    const image = sharp(randomBytes(object.width * object.height * 3), {
      raw: { width: object.width, height: object.height, channels: 3 },
    });
    await (object.png ? image.png() : image.webp()).toFile(file);
  }
}

/** How many rows each back-office list is measured over: a year of a busy shop. */
const BACK_OFFICE_ROWS = 300;

/** `prefix-0` … `prefix-(n-1)`: stable keys, so a re-run writes nothing. */
const keys = (prefix: string, n = BACK_OFFICE_ROWS) =>
  Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

async function seedBackOffice(prisma: PrismaClient): Promise<void> {
  // The bench's own administrator where it exists, because an operator reads
  // only the transfer jobs they requested: jobs owned by anybody else answer
  // the bench's admin with a 404.
  const admin =
    (await prisma.user.findUnique({ where: { email: PERF_ADMIN_EMAIL }, select: { id: true } })) ??
    (await prisma.user.findFirst({ where: { role: "ADMIN" }, select: { id: true } }));
  if (!admin)
    throw new Error("The back-office slice needs an admin. Run `npm run prisma:seed` first.");
  const currency = await prisma.currency.findFirst({ where: { isDefault: true } });
  if (!currency) throw new Error("The back-office slice needs a default currency.");
  const order = await prisma.order.findFirst({
    where: { orderNumber: { startsWith: "PERF-" } },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  const entry = await prisma.entry.findFirst({
    where: { contentType: { key: PERF_TYPE_KEY }, status: "PUBLISHED" },
    orderBy: { id: "asc" },
  });
  const form = await prisma.form.findFirst({ select: { id: true }, orderBy: { id: "asc" } });
  if (!order || !entry || !form) {
    throw new Error("The back-office slice needs the order and entry slices, and a form.");
  }
  const now = Date.now();
  const day = 86_400_000;

  await prisma.newsletterSubscriber.createMany({
    data: keys("perf-sub").map((k) => ({ email: `${k}@perf.test` })),
    skipDuplicates: true,
  });
  if ((await prisma.loginAttempt.count({ where: { email: { endsWith: "@perf.test" } } })) === 0) {
    await prisma.loginAttempt.createMany({
      data: keys("perf-login").map((k, i) => ({
        email: `${k}@perf.test`,
        success: i % 4 !== 0,
        method: "password",
        context: "admin",
      })),
    });
  }
  await prisma.redirect.createMany({
    data: keys("perf-redirect").map((k) => ({ sourcePath: `/old/${k}`, target: `/new/${k}` })),
    skipDuplicates: true,
  });
  await prisma.notFoundPath.createMany({
    data: keys("perf-missing").map((k) => ({ path: `/missing/${k}` })),
    skipDuplicates: true,
  });
  if ((await prisma.remark.count({ where: { targetId: order.id } })) === 0) {
    await prisma.remark.createMany({
      data: keys("perf-remark", 50).map((k) => ({
        targetType: "order",
        targetId: order.id,
        authorId: admin.id,
        body: `Remark ${k}`,
      })),
    });
  }
  await prisma.label.createMany({
    data: keys("perf-label", 50).map((k) => ({ key: k, name: `Label ${k}` })),
    skipDuplicates: true,
  });
  await prisma.glossaryTerm.createMany({
    data: keys("perf-term").map((k) => ({ term: k })),
    skipDuplicates: true,
  });
  const vocabulary = await prisma.taxonomy.upsert({
    where: { key: "perf-vocabulary" },
    create: { key: "perf-vocabulary", name: "Perf vocabulary" },
    update: {},
  });
  await prisma.term.createMany({
    data: keys("perf-vocabulary-term").map((k) => ({
      taxonomyId: vocabulary.id,
      name: `Term ${k}`,
      slug: k,
      path: `/${k}`,
    })),
    skipDuplicates: true,
  });
  await prisma.campaign.createMany({
    data: keys("perf-campaign", 50).map((k) => ({
      key: k,
      name: `Campaign ${k}`,
      discountKind: "PERCENT" as const,
      value: 10,
    })),
    skipDuplicates: true,
  });
  const rulebook =
    (await prisma.couponRulebook.findFirst({ where: { name: "Perf rulebook" } })) ??
    (await prisma.couponRulebook.create({ data: { name: "Perf rulebook" } }));
  await prisma.coupon.createMany({
    data: keys("PERF-CODE").map((code) => ({ code, rulebookId: rulebook.id })),
    skipDuplicates: true,
  });
  await prisma.priceList.createMany({
    data: keys("perf-list", 20).map((k) => ({
      key: k,
      name: `List ${k}`,
      currencyCode: currency.code,
    })),
    skipDuplicates: true,
  });

  const collection = await prisma.collection.upsert({
    where: {
      organizationId_key: { organizationId: ROOT_ORGANIZATION_ID, key: "perf-collection" },
    },
    update: {},
    create: { key: "perf-collection", title: "Perf collection" },
  });
  if ((await prisma.collectionItem.count({ where: { collectionId: collection.id } })) === 0) {
    const products = await prisma.entry.findMany({
      where: { contentType: { key: "product" }, status: "PUBLISHED" },
      select: { id: true },
      take: 200,
      orderBy: { id: "asc" },
    });
    await prisma.collectionItem.createMany({
      data: products.map((p, position) => ({
        collectionId: collection.id,
        entryId: p.id,
        position,
      })),
    });
  }

  await prisma.shortLinkKeyClaim.createMany({
    data: keys("perf-link", 100).map((key) => ({ key })),
    skipDuplicates: true,
  });
  await prisma.shortLink.createMany({
    data: keys("perf-link", 100).map((key) => ({ key, targetUrl: `https://example.test/${key}` })),
    skipDuplicates: true,
  });
  const link = await prisma.shortLink.findFirst({ where: { key: "perf-link-0" } });
  if (link && (await prisma.shortLinkClickDay.count({ where: { shortLinkId: link.id } })) === 0) {
    await prisma.shortLinkClickDay.createMany({
      data: Array.from({ length: 365 }, (_, i) => ({
        shortLinkId: link.id,
        day: new Date(Math.floor((now - i * day) / day) * day),
        count: 10 + (i % 30),
      })),
    });
  }

  if ((await prisma.linkCheckRun.count()) === 0) {
    const run = await prisma.linkCheckRun.create({ data: {} });
    await prisma.linkCheckResult.createMany({
      data: keys("perf-check").map((k, i) => ({
        runId: run.id,
        url: `https://example.test/${k}`,
        outcome: i % 5 === 0 ? "BROKEN" : "REACHABLE",
      })),
    });
  }

  if ((await prisma.paymentTransaction.count({ where: { providerKey: "perf" } })) === 0) {
    await prisma.paymentTransaction.createMany({
      data: keys("perf-tx").map((_, i) => ({
        providerKey: "perf",
        amountMinor: 10_000 + i,
        currencyCode: currency.code,
      })),
    });
  }

  await prisma.organizationInvitation.createMany({
    data: keys("perf-invite", 50).map((k) => ({
      organizationId: ROOT_ORGANIZATION_ID,
      email: `${k}@perf.test`,
      tokenHash: k,
      expiresAt: new Date(now + 30 * day),
    })),
    skipDuplicates: true,
  });

  if ((await prisma.entryVersion.count({ where: { entryId: entry.id } })) === 0) {
    await prisma.entryVersion.createMany({
      data: Array.from({ length: 50 }, (_, i) => ({
        entryId: entry.id,
        versionNumber: i + 1,
        event: "SAVE" as const,
        title: entry.title,
        slug: entry.slug,
        locale: entry.locale,
        status: entry.status,
        data: entry.data ?? {},
      })),
    });
  }

  if ((await prisma.formSubmission.count({ where: { formId: form.id } })) === 0) {
    await prisma.formSubmission.createMany({
      data: keys("perf-submission").map((k) => ({
        formId: form.id,
        contactEmail: `${k}@perf.test`,
        // Keyed pairs, as the submit path stores them: the exporter reads an array.
        valuesJson: [{ key: "message", value: `Submission ${k}` }],
      })),
    });
  }

  if ((await prisma.transferJob.count({ where: { requestedById: admin.id } })) === 0) {
    await prisma.transferJob.createMany({
      data: keys("perf-export", 50).map(() => ({
        direction: "EXPORT" as const,
        format: "CSV" as const,
        definitionKey: "orders",
        requestedById: admin.id,
        organizationId: ROOT_ORGANIZATION_ID,
      })),
    });
    const job = await prisma.transferJob.create({
      data: {
        direction: "IMPORT",
        format: "CSV",
        definitionKey: "products",
        requestedById: admin.id,
        organizationId: ROOT_ORGANIZATION_ID,
      },
    });
    await prisma.transferTouchedRecord.createMany({
      data: keys("perf-touch").map((_, rowNumber) => ({
        jobId: job.id,
        targetType: "entry",
        targetId: entry.id,
        action: "UPDATE" as const,
        rowNumber: rowNumber + 2,
      })),
    });
  }

  if ((await prisma.reportSchedule.count({ where: { signature: "perf-schedule" } })) === 0) {
    const schedule = await prisma.reportSchedule.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        name: "Perf weekly VAT",
        reportKey: "tax.vat_by_period",
        cadence: "WEEKLY",
        createdById: admin.id,
        signature: "perf-schedule",
        nextRunAt: new Date(now + 7 * day),
      },
    });
    await prisma.reportScheduleRun.createMany({
      data: Array.from({ length: 100 }, (_, i) => ({
        scheduleId: schedule.id,
        dueAt: new Date(now - i * 7 * day),
      })),
    });
  }

  // A support visit is the rows an operator read while inside it (M64).
  if (
    (await prisma.supportVisitStat.count({ where: { visitId: { startsWith: "perf-visit" } } })) ===
    0
  ) {
    await prisma.supportVisitStat.createMany({
      data: keys("perf-visit", 20).map((visitId, i) => ({
        visitId,
        firstAt: new Date(now - (i + 1) * day),
        lastAt: new Date(now - (i + 1) * day + 3_600_000),
      })),
    });
    await prisma.supportVisitRead.createMany({
      data: keys("perf-read").map((k) => ({
        visitId: "perf-visit-0",
        model: "order",
        route: `/me/orders/${k}`,
      })),
    });
  }

  // A visit EXISTS only as its audit rows: the review reads the start row
  // first and answers 404 without one. These are the values of
  // `AuditAction.ImpersonationStart` / `Stop`, written out because importing
  // the audit service drags the app's configuration into a seed; a drift shows
  // up as the bench's 404, not as a quiet pass.
  if (
    (await prisma.auditLog.count({
      where: { impersonationVisitId: "perf-visit-0", action: "impersonation.start" },
    })) === 0
  ) {
    const subject =
      (await prisma.user.findUnique({
        where: { email: PERF_MEMBER_EMAIL },
        select: { id: true },
      })) ?? admin;
    const opened = now - day;
    await prisma.auditLog.createMany({
      data: [
        {
          actorId: admin.id,
          action: "impersonation.start",
          targetType: "user",
          targetId: subject.id,
          metadata: { kind: "readonly" },
          impersonationVisitId: "perf-visit-0",
          createdAt: new Date(opened),
        },
        ...keys("perf-visit-act").map((k, i) => ({
          actorId: subject.id,
          impersonatorId: admin.id,
          action: "order.view",
          targetType: "order",
          targetId: k,
          impersonationVisitId: "perf-visit-0",
          createdAt: new Date(opened + (i + 1) * 1000),
        })),
        {
          actorId: admin.id,
          action: "impersonation.stop",
          targetType: "user",
          targetId: subject.id,
          impersonationVisitId: "perf-visit-0",
          createdAt: new Date(opened + 3_600_000),
        },
      ],
    });
  }

  // A serial a buyer can verify (`GET /inventory/verify/{serial}`).
  const unit = await prisma.productUnit.findFirst({ select: { id: true }, orderBy: { id: "asc" } });
  if (unit) {
    await prisma.inventoryItem.createMany({
      data: [
        { productUnitId: unit.id, organizationId: ROOT_ORGANIZATION_ID, serial: "PERF-SERIAL-1" },
      ],
      skipDuplicates: true,
    });
  }

  // What became of a reminder's occurrences (#1333): the one list on that
  // surface that grows, a row per subject and offset. The subjects are ids
  // nothing resolves; the list reads the occurrence and not what it is about.
  if (await prisma.notificationReminder.findUnique({ where: { key: "order.unpaid" } })) {
    await prisma.notificationReminderOccurrence.createMany({
      data: keys("perf-occurrence").map((subjectId, i) => ({
        reminderKey: "order.unpaid",
        subjectType: "order",
        subjectId,
        offsetMinutes: 60,
        dueAt: new Date(now - i * 3_600_000),
        status: i % 3 === 0 ? "SKIPPED" : "SENT",
        reason: i % 3 === 0 ? "the order was paid" : null,
        sentAt: i % 3 === 0 ? null : new Date(now - i * 3_600_000),
        createdAt: new Date(now - i * 3_600_000),
      })),
      skipDuplicates: true,
    });
  }

  await seedServiceClients(prisma, admin.id);
  await seedDepartments(prisma);
  await seedBroadcasts(prisma, admin.id);
  await seedWebhookSubscriptions(prisma, admin.id);
  await seedStock(prisma);
  await seedStockMovements(prisma);
  await seedFiscalDocuments(prisma);
  await seedPrivacyAndMemberships(prisma);

  console.log(`back-office slice ready: ${BACK_OFFICE_ROWS} rows per growing list.`);
}

/** How many deliveries each broadcast on the list's first page has to count. */
const BROADCAST_PAGE_DELIVERIES = 2000;
/** The kind the seeded rows say. A word here: the seed does not load the provider registry. */
const BROADCAST_SEED_KIND = "email";

/**
 * Broadcasts (M81 T81.17): one per row of the slice, each with the deliveries
 * it wrote. The list stores no count: every row's five numbers are read from
 * its deliveries, so what the list costs is the deliveries of the twenty rows
 * on the page. The twenty newest have two thousand each, three in four sent,
 * and the rest fifty: the page that is measured counts forty thousand rows.
 *
 * Nothing here is sent. The channel is whichever exists, by reference only,
 * and the recipients are the seed's own accounts by id.
 */
async function seedBroadcasts(prisma: PrismaClient, adminId: string): Promise<void> {
  if ((await prisma.broadcast.count({ where: { title: { startsWith: "Perf broadcast " } } })) > 0) {
    return;
  }
  // The functional seed configures no channel, and a broadcast row names one.
  // The seed's own is the in-app inbox, switched off and with no settings, so
  // nothing can leave the instance through it; a second run finds it again.
  const channel =
    (await prisma.notificationChannel.findFirst({
      select: { id: true, type: true },
      orderBy: { id: "asc" },
    })) ??
    (await prisma.notificationChannel.create({
      data: {
        name: "Perf inbox (switched off)",
        type: "INBOX",
        config: {},
        isActive: false,
      },
      select: { id: true, type: true },
    }));
  const users = await prisma.user.findMany({
    where: { email: { endsWith: "@perf.test" } },
    select: { id: true },
    orderBy: { id: "asc" },
    take: 200,
  });
  if (users.length === 0) throw new Error("The broadcast slice needs the seed's accounts.");

  const now = Date.now();
  await prisma.broadcast.createMany({
    data: Array.from({ length: BACK_OFFICE_ROWS }, (_, i) => ({
      title: `Perf broadcast ${i}`,
      channelId: channel.id,
      channelKind: BROADCAST_SEED_KIND,
      audienceKey: "all_users",
      content: { en: { subject: `Notice ${i}`, text: "Nobody is sent this." } },
      messageClass: i % 2 === 0 ? "service" : "marketing",
      status: i % 15 === 0 ? "CANCELLED" : "SENT",
      createdById: adminId,
      sentById: adminId,
      cancelledById: i % 15 === 0 ? adminId : null,
      fannedOutAt: new Date(now - i * 3_600_000),
      queuedAt: new Date(now - i * 3_600_000),
      startedAt: new Date(now - i * 3_600_000),
      finishedAt: i % 15 === 0 ? null : new Date(now - i * 3_600_000),
      cancelledAt: i % 15 === 0 ? new Date(now - i * 3_600_000) : null,
      createdAt: new Date(now - i * 3_600_000),
    })),
  });
  const broadcasts = await prisma.broadcast.findMany({
    where: { title: { startsWith: "Perf broadcast " } },
    select: { id: true, messageClass: true },
    orderBy: { createdAt: "desc" },
  });
  for (const [i, broadcast] of broadcasts.entries()) {
    const deliveries = i < 20 ? BROADCAST_PAGE_DELIVERIES : 50;
    await prisma.notificationDelivery.createMany({
      data: Array.from({ length: deliveries }, (_, n) => {
        const user = users[n % users.length]!;
        const status = n % 4 === 3 ? (n % 8 === 3 ? "FAILED" : "SKIPPED") : "SENT";
        return {
          eventKey: `broadcasts.${broadcast.messageClass}`,
          channelType: channel.type,
          channelKind: BROADCAST_SEED_KIND,
          channelId: channel.id,
          audience: "USER" as const,
          recipient: user.id,
          userId: user.id,
          status: status as "SENT" | "FAILED" | "SKIPPED",
          error: status === "SENT" ? null : "the seed says so",
          broadcastId: broadcast.id,
          dedupeKey: `broadcast:${broadcast.id}:${n}`,
        };
      }),
    });
  }
}

/**
 * The shelf (#1470 D4, D5): a unit of every perf product, three hundred counts
 * of it, and one open count holding a line per unit.
 */
async function seedStock(prisma: PrismaClient): Promise<void> {
  const note = (i: number) => `Perf count ${i}`;
  if ((await prisma.stocktake.count({ where: { note: note(0) } })) > 0) return;
  const piece = await prisma.unitOfMeasure.findFirst({ where: { key: "piece" } });
  if (!piece) throw new Error("The stock slice needs the functional seed's units of measure.");
  const products = await prisma.entry.findMany({
    where: { slug: { startsWith: "perf-bag-" } },
    select: { translationGroupId: true },
    orderBy: { id: "asc" },
  });
  await prisma.productUnit.createMany({
    data: products.map(({ translationGroupId }, i) => ({
      organizationId: ROOT_ORGANIZATION_ID,
      translationGroupId,
      unitOfMeasureId: piece.id,
      code: `PERF-UNIT-${i}`,
      quantity: i % 7,
      tracksQuantity: true,
      lowStockThreshold: 2,
    })),
    skipDuplicates: true,
  });
  const now = Date.now();
  await prisma.stocktake.createMany({
    data: Array.from({ length: BACK_OFFICE_ROWS }, (_, i) => ({
      organizationId: ROOT_ORGANIZATION_ID,
      note: note(i),
      state: i === 0 ? ("OPEN" as const) : ("COMPLETED" as const),
      openedAt: new Date(now - i * 86_400_000),
      completedAt: i === 0 ? null : new Date(now - i * 86_400_000 + 3_600_000),
    })),
  });
  const open = await prisma.stocktake.findFirstOrThrow({ where: { note: note(0) } });
  const units = await prisma.productUnit.findMany({
    where: { code: { startsWith: "PERF-UNIT-" } },
    select: { id: true, quantity: true },
  });
  await prisma.stocktakeLine.createMany({
    data: units.map((unit) => ({
      stocktakeId: open.id,
      productUnitId: unit.id,
      expectedAtSnapshot: unit.quantity,
      snapshotAt: new Date(now),
    })),
  });
}

/** One unit with a long history: two thousand movements of it (#93). */
async function seedStockMovements(prisma: PrismaClient): Promise<void> {
  const unit = await prisma.productUnit.findFirstOrThrow({ where: { code: "PERF-UNIT-0" } });
  if ((await prisma.stockMovement.count({ where: { productUnitId: unit.id } })) > 0) return;
  const [reason, location, actor] = await Promise.all([
    prisma.stockReason.findFirstOrThrow({ where: { key: "delivery" } }),
    prisma.stockLocation.findFirstOrThrow({ orderBy: { id: "asc" } }),
    prisma.user.findFirstOrThrow({ orderBy: { id: "asc" } }),
  ]);
  const now = Date.now();
  await prisma.stockMovement.createMany({
    data: Array.from({ length: 2_000 }, (_, i) => ({
      productUnitId: unit.id,
      stockLocationId: location.id,
      reasonId: reason.id,
      kind: reason.kind,
      quantity: 1,
      actorId: actor.id,
      occurredAt: new Date(now - i * 3_600_000),
    })),
  });
}

/** An invoice of every perf order, and a credit note against every tenth (#1470 D1). */
async function seedFiscalDocuments(prisma: PrismaClient): Promise<void> {
  if ((await prisma.legalDocument.count({ where: { periodKey: "perf" } })) > 0) return;
  const [invoices, credits] = await Promise.all(
    ["invoice", "credit_note"].map((key) => prisma.numberingSeries.findUnique({ where: { key } })),
  );
  if (!invoices || !credits) throw new Error("The document slice needs the numbering series.");
  const orders = await prisma.order.findMany({
    where: { orderNumber: { startsWith: "PERF-" } },
    select: { id: true, createdAt: true, totalCents: true, currency: true, email: true },
    orderBy: { id: "asc" },
  });
  const common = (order: (typeof orders)[number], i: number) => ({
    periodKey: "perf",
    number: i + 1,
    issuedAt: order.createdAt,
    effectiveAt: order.createdAt,
    documentedAt: order.createdAt,
    dueAt: order.createdAt,
    sellerLegalName: "Perf Seller",
    buyerName: `Perf Buyer ${i}`,
    buyerEmail: order.email,
    currency: order.currency,
    netMinor: order.totalCents,
    taxMinor: 0,
    grossMinor: order.totalCents,
    taxBreakdown: [],
    jurisdictions: [],
    orderId: order.id,
    contentHash: "perf",
    hashVersion: 1,
  });
  await prisma.legalDocument.createMany({
    data: orders.map((order, i) => ({
      ...common(order, i),
      kind: "INVOICE" as const,
      seriesId: invoices.id,
      documentNumber: `PERF-INV-${i}`,
    })),
  });
  const issued = await prisma.legalDocument.findMany({
    where: { periodKey: "perf", kind: "INVOICE" },
    select: { id: true, orderId: true },
  });
  const invoiceOf = new Map(issued.map((row) => [row.orderId, row.id]));
  await prisma.legalDocument.createMany({
    data: orders
      .filter((_, i) => i % 10 === 0)
      .map((order, i) => ({
        ...common(order, i),
        kind: "CREDIT_NOTE" as const,
        seriesId: credits.id,
        documentNumber: `PERF-CN-${i}`,
        reversesDocumentId: invoiceOf.get(order.id)!,
        reasonKey: "goodwill",
      })),
  });
}

/** A membership, a copy asked for and a postponed erasure of every demo user (#1470 D8, D10). */
async function seedPrivacyAndMemberships(prisma: PrismaClient): Promise<void> {
  const plan = await prisma.membershipPlan.findFirst({ where: { key: "perf-plan" } });
  if (!plan) throw new Error("The membership slice needs the member slice's plan.");
  if ((await prisma.subscription.count({ where: { grantReason: "perf volume" } })) > 0) return;
  const users = await prisma.user.findMany({
    where: { email: { startsWith: "perf-user-" } },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  if (users.length === 0) throw new Error("The membership slice needs the demo users.");
  const now = Date.now();
  const day = 86_400_000;
  await prisma.subscription.createMany({
    data: users.map((user, i) => ({
      userId: user.id,
      planId: plan.id,
      planCategoryId: plan.categoryId,
      status: i % 3 === 0 ? ("EXPIRED" as const) : ("ACTIVE" as const),
      startsAt: new Date(now - (60 + (i % 300)) * day),
      endsAt: new Date(i % 3 === 0 ? now - (1 + (i % 30)) * day : now + (1 + (i % 300)) * day),
      source: "GRANTED" as const,
      grantReason: "perf volume",
    })),
  });
  await prisma.dataExportRequest.createMany({
    data: users.map((user, i) => ({
      userId: user.id,
      status: "EXPIRED" as const,
      expiresAt: new Date(now - i * 3_600_000),
      createdAt: new Date(now - i * 3_600_000 - 7 * day),
    })),
  });
  await prisma.pendingErasure.createMany({
    data: users.map((user, i) => ({
      userId: user.id,
      subjectEmail: `deleted+${user.id}@deleted.invalid`,
      documentNumber: `PERF-INV-${i}`,
      requestedAt: new Date(now - i * 3_600_000),
      executableAt: new Date(now + (i - 100) * day),
      dischargedAt: i % 4 === 0 ? new Date(now) : null,
    })),
  });
}

/**
 * Webhook subscriptions (#1246): a subscription per row of the slice, on and
 * off, some failing, to receivers under `perf.example` that nothing here ever
 * sends to (the bench reads the desk's list; nothing dispatches). Far more than
 * an instance will hold, on purpose: the list's default page of twenty is
 * measured over a table that has grown. Each secret is sealed as the desk seals
 * one, and is the secret of nothing anybody holds.
 */
async function seedWebhookSubscriptions(prisma: PrismaClient, adminId: string): Promise<void> {
  const url = (i: number) => `https://hooks-${i}.perf.example/quarkino`;
  // The desk answers 404 while the feature is off, which is its default.
  await prisma.featureFlag.upsert({
    where: { key: "webhooks" },
    create: { key: "webhooks", enabled: true },
    update: { enabled: true },
  });
  if ((await prisma.webhookSubscription.count({ where: { url: url(0) } })) > 0) return;
  const now = Date.now();
  const events = [
    "commerce.order.placed",
    "commerce.order.stateChanged",
    "content.entry.published",
  ];
  await prisma.webhookSubscription.createMany({
    data: Array.from({ length: BACK_OFFICE_ROWS }, (_, i) => ({
      url: url(i),
      description: `Perf receiver ${i}`,
      events: events.slice(0, 1 + (i % events.length)),
      enabled: i % 10 !== 0,
      disabledReason: i % 10 === 0 ? "failing" : null,
      disabledAt: i % 10 === 0 ? new Date(now - i * 60_000) : null,
      failingSince: i % 7 === 0 ? new Date(now - i * 3_600_000) : null,
      lastSuccessAt: i % 7 === 0 ? null : new Date(now - i * 60_000),
      secret: encryptSecret(`whsec_${createHash("sha256").update(url(i)).digest("base64")}`),
      createdById: adminId,
      createdAt: new Date(now - i * 3_600_000),
    })),
  });
  await seedWebhookDeliveries(prisma, url(1), events, now);
}

/** Deliveries of the subscription whose log is measured, and of each of the others. */
const WEBHOOK_MEASURED_DELIVERIES = 5000;
const WEBHOOK_OTHER_DELIVERIES = 20;

/**
 * What was sent (#1246 T6): five thousand deliveries to one subscription, the
 * one `GET /admin/webhooks/{id}/deliveries` is measured on, and twenty to
 * each of the others, so its page of twenty is read out of a table that has
 * grown around it. Three in four delivered, the rest failed or still to be
 * tried, as a receiver that fails now and then leaves them. Nothing is sent:
 * the rows are what the sender would have written.
 */
async function seedWebhookDeliveries(
  prisma: PrismaClient,
  measuredUrl: string,
  events: readonly string[],
  now: number,
): Promise<void> {
  const subscriptions = await prisma.webhookSubscription.findMany({
    where: { url: { endsWith: ".perf.example/quarkino" } },
    select: { id: true, url: true },
    orderBy: { id: "asc" },
  });
  const statusOf = (n: number) => (n % 4 !== 3 ? "DELIVERED" : n % 8 === 7 ? "FAILED" : "PENDING");
  const rows = subscriptions.flatMap((subscription) =>
    Array.from(
      {
        length:
          subscription.url === measuredUrl ? WEBHOOK_MEASURED_DELIVERIES : WEBHOOK_OTHER_DELIVERIES,
      },
      (_, n) => {
        const at = new Date(now - n * 60_000);
        const status = statusOf(n);
        return {
          subscriptionId: subscription.id,
          eventId: `perf-${subscription.id}-${n}`,
          eventKey: events[n % events.length]!,
          payload: { orderId: `perf-order-${n}` },
          occurredAt: at,
          status,
          attempts: status === "DELIVERED" ? 1 : status === "FAILED" ? 10 : 3,
          lastAttemptAt: at,
          lastStatusCode: status === "DELIVERED" ? 200 : 503,
          lastError: status === "DELIVERED" ? null : "answered 503",
          nextAttemptAt: status === "PENDING" ? new Date(now + 3_600_000) : null,
          deliveredAt: status === "DELIVERED" ? at : null,
          createdAt: at,
        };
      },
    ),
  );
  for (let i = 0; i < rows.length; i += 2000) {
    await prisma.webhookDelivery.createMany({ data: rows.slice(i, i + 2000) });
  }
}

/**
 * Departments (#181): sixty teams in the root organisation, more than a desk
 * keeps, each counting its members, and one team, `perf_roster`, holding every
 * account with a root membership, so the roster's page is read over the widest
 * team the dataset can make. The list's number is the member count beside each
 * team; the roster's is the membership read beside each member.
 */
async function seedDepartments(prisma: PrismaClient): Promise<void> {
  await prisma.department.createMany({
    data: [
      ...Array.from({ length: 60 }, (_, i) => ({
        organizationId: ROOT_ORGANIZATION_ID,
        key: `perf_team_${i}`,
        name: { en: `Perf team ${i}` },
        isActive: i % 7 !== 0,
        sortOrder: i % 5,
      })),
      { organizationId: ROOT_ORGANIZATION_ID, key: "perf_roster", name: { en: "Perf roster" } },
    ],
    skipDuplicates: true,
  });
  const teams = await prisma.department.findMany({
    where: { organizationId: ROOT_ORGANIZATION_ID, key: { startsWith: "perf_" } },
    select: { id: true, key: true },
  });
  const members = await prisma.membership.findMany({
    where: { organizationId: ROOT_ORGANIZATION_ID },
    select: { userId: true },
    orderBy: { userId: "asc" },
  });
  await prisma.departmentMember.createMany({
    data: teams.flatMap((team) =>
      (team.key === "perf_roster" ? members : members.slice(0, 8)).map((m, i) => ({
        departmentId: team.id,
        userId: m.userId,
        isLead: i === 0,
      })),
    ),
    skipDuplicates: true,
  });
}

/**
 * Service clients (M81 T81.13): a client per row of the slice, each with a key
 * that is live and one that was revoked. Far more clients than an instance
 * will hold, on purpose: the list counts every client's live keys, and that
 * count is what its number is about. The prefixes are keyed and the hashes are
 * of nothing anybody holds, so no key that authenticates is written here.
 */
async function seedServiceClients(prisma: PrismaClient, adminId: string): Promise<void> {
  const now = Date.now();
  await prisma.serviceClient.createMany({
    data: keys("perf-client").map((key, i) => ({
      key,
      name: `Perf client ${i}`,
      status: i % 10 === 0 ? "DISABLED" : "ACTIVE",
      allowedIps: i % 3 === 0 ? ["203.0.113.0/24"] : [],
      ratePerMinute: i % 4 === 0 ? 600 : null,
      createdById: adminId,
      createdAt: new Date(now - i * 3_600_000),
    })),
    skipDuplicates: true,
  });
  const clients = await prisma.serviceClient.findMany({
    where: { key: { startsWith: "perf-client-" } },
    select: { id: true, key: true },
  });
  await prisma.serviceClientKey.createMany({
    data: clients.flatMap((client) => {
      const n = client.key.slice("perf-client-".length).padStart(4, "0");
      return [0, 1].map((slot) => ({
        clientId: client.id,
        prefix: `perf${n}k${slot}`,
        secretHash: createHash("sha256").update(`${client.key}:${slot}`).digest("hex"),
        label: slot === 0 ? "primary" : "rotated out",
        revokedAt: slot === 0 ? null : new Date(now - 86_400_000),
      }));
    }),
    skipDuplicates: true,
  });
}
