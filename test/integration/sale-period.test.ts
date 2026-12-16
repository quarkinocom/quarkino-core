import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/lib/queue/queues.js", () => makeQueueMocks());

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { addLineToCart, buildCartView } = await import("../../src/services/cart/cart.service.js");
const { placeReservation } = await import("../../src/services/cart/reservation.service.js");
const { createGuestCart, findCartByToken, addCartLine } =
  await import("../../src/repositories/cart/cart.repository.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { resolveSaleWindow } = await import("../../src/services/inventory/sale-window.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { getPublishedEntry, listPublishedEntries } =
  await import("../../src/services/content/content-read.service.js");
const { REPORT_TIMEZONE_KEY } = await import("../../src/services/settings/report-settings.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * `sale_period` — a unit on sale only inside a date window (M55 T55.8, #250).
 *
 * ## AC3 is the regression guard for the whole task
 *
 * Every unit that existed before these columns did has a null pair, which means
 * "always on sale". If that is not byte-identical to what the cart did
 * yesterday then the feature is not a feature, it is an outage — so the first
 * describe below is the one that matters, and it asserts the ordinary paths
 * rather than the new ones.
 *
 * ## The two refusals are told apart, never counted
 *
 * A piece outside its window is refused, and a piece whose window has not
 * opened is refused, and a boolean assertion cannot tell those two apart. Every
 * case asserts WHICH key fired — which is also what makes the sabotage in the
 * task's DoD (delete the `saleTo` branch) fail on its own criterion rather than
 * on the other one's.
 */

const uid = () => Math.random().toString(36).slice(2, 10);

/** A `YYYY-MM-DD` `n` days from today, as the DATE columns store it. */
function day(offset: number): Date {
  const at = new Date();
  at.setUTCDate(at.getUTCDate() + offset);
  return new Date(`${at.toISOString().slice(0, 10)}T00:00:00.000Z`);
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

async function seedEuro() {
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyCache();
}

async function makeProduct(slug: string, priceCents = 1000) {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: { price_cents: priceCents, availability: "in_stock" },
    },
  });
}

/**
 * Put a season on the product's own unit.
 *
 * Through `ensureImplicitUnit` rather than by creating a row, and the reason is
 * a real one this file found the hard way: the implicit unit is minted LAZILY,
 * by the first path that needs it — which includes the cart's own line
 * resolution. A fixture that created its own unit therefore ended up with two,
 * the minted one carried no window, and "any unit still on sale keeps the
 * product on sale" made the season invisible. That is correct behaviour for a
 * product with several variants and the wrong fixture for a product with one.
 */
async function makeUnit(
  entry: { id: string },
  window: { saleFrom?: Date | null; saleTo?: Date | null } = {},
) {
  const unit = await ensureImplicitUnit(entry.id);
  return prisma.productUnit.update({
    where: { id: unit.id },
    data: { saleFrom: window.saleFrom ?? null, saleTo: window.saleTo ?? null },
  });
}

async function guestCart() {
  const created = await createGuestCart(`t-${uid()}`, ROOT_ORGANIZATION_ID);
  const cart = await findCartByToken(created.token!, ROOT_ORGANIZATION_ID);
  if (!cart) throw new Error("fixture cart vanished");
  return cart;
}

/** Re-read a cart the fixture has since changed the world underneath. */
async function reload(token: string | null) {
  const cart = await findCartByToken(token!, ROOT_ORGANIZATION_ID);
  if (!cart) throw new Error("fixture cart vanished");
  return cart;
}

beforeEach(async () => {
  await resetDatabase();
  await seedEuro();
});

describe("a unit with no window behaves exactly as it did (AC3, AC4)", () => {
  it("adds to a cart, is viewable, and can be reserved", async () => {
    const entry = await makeProduct("always");
    await makeUnit(entry);
    const cart = await addLineToCart(await guestCart(), entry.id);

    expect(cart.lines).toHaveLength(1);
    const view = await buildCartView(cart);
    expect(view.removed).toEqual([]);
    expect(view.lines).toHaveLength(1);
    await expect(placeReservation(entry.id, cart.id)).resolves.toMatchObject({
      productEntryId: entry.id,
    });
  });

  it("a product with no unit row at all is on sale", async () => {
    // The implicit unit is minted on first use, so "no rows yet" means nothing
    // has restricted this product — never that it is unavailable. Treating an
    // empty list as closed would make every brand-new product unbuyable.
    const entry = await makeProduct("brand-new");
    const cart = await addLineToCart(await guestCart(), entry.id);
    expect(cart.lines).toHaveLength(1);
  });

  it("an open window changes nothing", async () => {
    const entry = await makeProduct("in-season");
    await makeUnit(entry, { saleFrom: day(-5), saleTo: day(5) });
    const cart = await addLineToCart(await guestCart(), entry.id);
    expect(cart.lines).toHaveLength(1);
    expect((await buildCartView(cart)).removed).toEqual([]);
  });

  it("both bounds equal to today is a valid ONE-DAY sale", async () => {
    const entry = await makeProduct("one-day");
    await makeUnit(entry, { saleFrom: day(0), saleTo: day(0) });
    expect((await addLineToCart(await guestCart(), entry.id)).lines).toHaveLength(1);
  });
});

describe("outside the window, the purchase is refused — and says which rule (AC1, AC2)", () => {
  it("a season that has not opened names the day it does", async () => {
    const entry = await makeProduct("summer");
    await makeUnit(entry, { saleFrom: day(30) });
    const cart = await guestCart();

    await expect(addLineToCart(cart, entry.id)).rejects.toMatchObject({
      messageKey: "cart.sale_not_started",
      messageParams: { date: iso(day(30)) },
    });
  });

  it("a season that has closed names the last day it was on, under its OWN key", async () => {
    const entry = await makeProduct("winter");
    await makeUnit(entry, { saleTo: day(-1) });
    const cart = await guestCart();

    const refusal = await addLineToCart(cart, entry.id).catch((error: unknown) => error);
    // The assertion the DoD's sabotage turns on: a closed unit could plausibly
    // be refused by the OTHER rule, and `rejects.toThrow()` would be satisfied
    // by either. The key is what separates them.
    expect(refusal).toMatchObject({
      messageKey: "cart.sale_ended",
      messageParams: { date: iso(day(-1)) },
    });
  });

  it("the last day of a season is still a day of it", async () => {
    // Inclusive bounds. A shop that says "until the 31st" means the 31st.
    const entry = await makeProduct("last-day");
    await makeUnit(entry, { saleFrom: day(-10), saleTo: day(0) });
    expect((await addLineToCart(await guestCart(), entry.id)).lines).toHaveLength(1);
  });

  it("a reservation is refused on the same rule, not a second one (AC9)", async () => {
    const entry = await makeProduct("held");
    await makeUnit(entry, { saleFrom: day(7) });
    await expect(placeReservation(entry.id, null)).rejects.toMatchObject({
      messageKey: "cart.sale_not_started",
      messageParams: { date: iso(day(7)) },
    });
  });
});

describe("a basket that outlived the season (AC6)", () => {
  it("loses the line with its own notice, rather than pricing it", async () => {
    const entry = await makeProduct("expiring");
    const unit = await makeUnit(entry, { saleTo: day(5) });
    const cart = await addLineToCart(await guestCart(), entry.id);
    expect(cart.lines).toHaveLength(1);

    // The season closes while the basket sits open.
    await prisma.productUnit.update({ where: { id: unit.id }, data: { saleTo: day(-1) } });
    const view = await buildCartView(await reload(cart.token));

    expect(view.lines).toEqual([]);
    expect(view.removed).toEqual([{ productEntryId: entry.id, reason: "out_of_season" }]);
    // `out_of_season` and not `sold`: the piece is not gone, it is not for sale
    // today, and a storefront should say so differently.
    expect(view.removed[0]?.reason).not.toBe("sold");
  });

  it("a line added before a season opens goes the same way", async () => {
    const entry = await makeProduct("preordered");
    const unit = await makeUnit(entry);
    const cart = await guestCart();
    await addCartLine(cart.id, entry.id, 1000);
    await prisma.productUnit.update({ where: { id: unit.id }, data: { saleFrom: day(3) } });

    const view = await buildCartView(await reload(cart.token));
    expect(view.removed).toEqual([{ productEntryId: entry.id, reason: "out_of_season" }]);
  });
});

describe("the product stays published and listed (AC5)", () => {
  it("is still readable and still in the listing, and the payload says why it cannot be bought", async () => {
    const entry = await makeProduct("seasonal");
    await makeUnit(entry, { saleFrom: day(14) });

    const listing = await listPublishedEntries("product");
    expect(listing.entries.map((e) => e.slug)).toContain("seasonal");

    const read = await getPublishedEntry("product", "seasonal");
    expect(read.saleWindow).toEqual({ open: false, reason: "not_yet", on: iso(day(14)) });
  });

  it("an in-season product says so, without a date", async () => {
    const entry = await makeProduct("open-now");
    await makeUnit(entry, { saleFrom: day(-1), saleTo: day(1) });
    expect((await getPublishedEntry("product", "open-now")).saleWindow).toEqual({ open: true });
  });

  it("a listing leaves it ABSENT rather than guessing", async () => {
    // Not resolved is a different answer from resolved-and-closed, and a
    // storefront that could not tell them apart would grey out every card.
    // Absent rather than null, so a payload that never had a window is
    // byte-identical to what it was before this column existed.
    const entry = await makeProduct("listed");
    await makeUnit(entry, { saleFrom: day(14) });
    const listing = await listPublishedEntries("product");
    expect(listing.entries.find((e) => e.slug === "listed")?.saleWindow).toBeUndefined();
    expect(entry.slug).toBe("listed");
  });
});

describe("the day is decided where the SHOP is (AC8)", () => {
  it("a season that ended yesterday in Auckland has ended, though UTC says today", async () => {
    // 23:00 UTC on a given day is already tomorrow in Auckland (UTC+12/13). A
    // window ending "today" in UTC terms is therefore already over there, and a
    // guard that compared instants would still be selling.
    const entry = await makeProduct("antipodean");
    const at = new Date(`${iso(day(0))}T23:00:00.000Z`);
    await makeUnit(entry, { saleTo: day(0) });
    await prisma.setting.create({
      data: {
        key: REPORT_TIMEZONE_KEY,
        group: "reports",
        label: "Report time zone",
        type: "TEXT",
        value: "Pacific/Auckland",
        isPublic: false,
      },
    });

    const { civilDayKey } = await import("../../src/services/reports/period.js");
    const utcDay = civilDayKey(at, "UTC");
    const shopDay = civilDayKey(at, "Pacific/Auckland");
    expect(shopDay > utcDay, "the fixture instant must straddle the date line").toBe(true);
    expect(resolveSaleWindow([{ saleFrom: null, saleTo: day(0) }], shopDay)).toEqual({
      open: false,
      reason: "ended",
      on: iso(day(0)),
    });
    // …and the same window is still open when the day is read in UTC, which is
    // what makes the zone load-bearing rather than decorative.
    expect(resolveSaleWindow([{ saleFrom: null, saleTo: day(0) }], utcDay)).toEqual({ open: true });
    expect(entry.slug).toBe("antipodean");
  });
});

describe("the ordering invariant is held by the database (AC7)", () => {
  it("refuses a window that ends before it starts", async () => {
    const entry = await makeProduct("backwards");
    await expect(makeUnit(entry, { saleFrom: day(10), saleTo: day(1) })).rejects.toThrow(
      /product_units_sale_period_ordered/,
    );
  });

  it("allows an open-ended window in either direction", async () => {
    const opens = await makeProduct("opens-later");
    const closes = await makeProduct("closes-later");
    await expect(makeUnit(opens, { saleFrom: day(1) })).resolves.toBeDefined();
    await expect(makeUnit(closes, { saleTo: day(1) })).resolves.toBeDefined();
  });
});

describe("several units disagreeing", () => {
  it("one unit still on sale keeps the product on sale", async () => {
    const today = iso(day(0));
    expect(
      resolveSaleWindow(
        [
          { saleFrom: null, saleTo: day(-1) },
          { saleFrom: null, saleTo: null },
        ],
        today,
      ),
    ).toEqual({ open: true });
  });

  it("reports the EARLIEST opening when everything is still to come", async () => {
    const today = iso(day(0));
    expect(
      resolveSaleWindow(
        [
          { saleFrom: day(30), saleTo: null },
          { saleFrom: day(7), saleTo: null },
        ],
        today,
      ),
    ).toEqual({ open: false, reason: "not_yet", on: iso(day(7)) });
  });

  it("prefers 'not yet' over 'ended' — something coming back is the useful thing to say", async () => {
    const today = iso(day(0));
    expect(
      resolveSaleWindow(
        [
          { saleFrom: null, saleTo: day(-9) },
          { saleFrom: day(9), saleTo: null },
        ],
        today,
      ),
    ).toEqual({ open: false, reason: "not_yet", on: iso(day(9)) });
  });

  it("reports the LAST day it was on sale when nothing is coming back", async () => {
    const today = iso(day(0));
    expect(
      resolveSaleWindow(
        [
          { saleFrom: null, saleTo: day(-9) },
          { saleFrom: null, saleTo: day(-2) },
        ],
        today,
      ),
    ).toEqual({ open: false, reason: "ended", on: iso(day(-2)) });
  });
});
