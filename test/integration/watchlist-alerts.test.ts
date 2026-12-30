import { beforeEach, describe, expect, it, vi } from "vitest";

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const {
  alertFavouritesOfPriceDrops,
  alertFavouritesOfRestock,
  findPriceDrops,
  findRestockedUnits,
} = await import("../../src/services/catalog/price-alert.service.js");

/**
 * What a person's own list tells them (M55 T55.5, #556, D-6, D-7).
 *
 * ## Why the detection is tested against the BARS and not against a price write
 *
 * The comparison is close-to-close between periods, which is a statement about
 * two rows in `entry_price_history` and about nothing else. Driving it through
 * a price write would test the fold as well and would make the intraday case
 * (AC4) unwriteable — a price that fell and recovered inside one day leaves ONE
 * bar, and the whole point is that the bar's `low` is visible and deliberately
 * not what the alert reads.
 */

const uid = () => Math.random().toString(36).slice(2, 10);
const DAY = "2026-09-03";
const AT = new Date("2026-09-03T12:00:00.000Z");

beforeEach(async () => {
  await resetDatabase();
  notifyMock.notify.mockReset();
  notifyMock.notify.mockResolvedValue(undefined);
  await prisma.currency.upsert({
    where: { code: "EUR" },
    update: {},
    create: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
  });
});

async function product(title = "Chair") {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Products", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title,
      slug: `p-${uid()}`,
      locale: "en",
      status: "PUBLISHED",
      data: {},
    },
  });
}

/** One bar, written straight, because the fold is not what is under test here. */
async function bar(entryId: string, day: string, closeMinor: number, lowMinor = closeMinor) {
  const at = new Date(`${day}T10:00:00.000Z`);
  await prisma.$executeRawUnsafe(
    `INSERT INTO entry_price_history (
       id, entry_id, currency_code, day,
       list_open_minor, list_high_minor, list_low_minor, list_close_minor,
       effective_open_minor, effective_high_minor, effective_low_minor, effective_close_minor,
       samples, first_observed_at, last_observed_at, created_at, updated_at
     ) VALUES (md5($1 || ':EUR:' || $2), $1, 'EUR', $2::date,
       $3, $3, $4, $3, $3, $3, $4, $3, 1, $5, $5, NOW(), NOW())`,
    entryId,
    day,
    closeMinor,
    lowMinor,
    at,
  );
}

async function favouriter(entryId: string, email = `f-${uid()}@example.com`) {
  const user = await prisma.user.create({
    data: { email, role: "CUSTOMER", status: "ACTIVE", locale: "en" },
  });
  await prisma.userRelation.create({
    data: { userId: user.id, targetType: "entry", targetId: entryId, type: "favourite" },
  });
  return user;
}

describe("M55 T55.5 — a price that fell between periods (AC3, AC5)", () => {
  it("tells every favouriter once, with the old price, the new one and the currency", async () => {
    const entry = await product("Chair");
    await bar(entry.id, "2026-09-02", 12_000);
    await bar(entry.id, DAY, 9_000);
    await favouriter(entry.id);
    await favouriter(entry.id);

    const report = await alertFavouritesOfPriceDrops(AT);

    expect(report).toMatchObject({ day: DAY, drops: 1, notified: 2 });
    expect(notifyMock.notify).toHaveBeenCalledTimes(2);
    expect(notifyMock.notify.mock.calls[0]?.[0]).toBe("catalog.favourite_price_drop");
    expect(notifyMock.notify.mock.calls[0]?.[1]).toMatchObject({
      product: "Chair",
      oldPrice: "120.00",
      newPrice: "90.00",
      formattedOldPrice: "EUR 120.00",
      formattedNewPrice: "EUR 90.00",
      currency: "EUR",
    });
  });

  it("sends NOTHING on a price that rose", async () => {
    const entry = await product();
    await bar(entry.id, "2026-09-02", 9_000);
    await bar(entry.id, DAY, 12_000);
    await favouriter(entry.id);

    const report = await alertFavouritesOfPriceDrops(AT);

    expect(report.drops).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("sends nothing on the FIRST bar a product ever has", async () => {
    // There is no previous close, so there is no drop — and a series that
    // started today is not a sale.
    const entry = await product();
    await bar(entry.id, DAY, 9_000);
    await favouriter(entry.id);

    expect((await alertFavouritesOfPriceDrops(AT)).drops).toBe(0);
  });

  it("compares against the PREVIOUS BAR, not against yesterday", async () => {
    // A sparse series is the design (T55.3 AC3): a product repriced on Monday
    // and again on Friday has no Thursday bar to be missing.
    const entry = await product();
    await bar(entry.id, "2026-08-28", 12_000);
    await bar(entry.id, DAY, 9_000);
    await favouriter(entry.id);

    expect((await alertFavouritesOfPriceDrops(AT)).notified).toBe(1);
  });
});

describe("M55 T55.5 — an intraday dip is not a price drop (AC4)", () => {
  it("says nothing about a price that fell and recovered inside one day", async () => {
    // The bar RECORDS the dip — `low` is 8,000 — and alerting on it would tell
    // a hundred people about a price nobody could buy at. The close is the
    // figure the shop stood behind at the end of the period, and it did not
    // move.
    const entry = await product();
    await bar(entry.id, "2026-09-02", 12_000);
    await bar(entry.id, DAY, 12_000, 8_000);
    await favouriter(entry.id);

    const drops = await findPriceDrops(DAY);

    expect(drops, "an intraday dip was reported as a price drop").toEqual([]);
    expect((await alertFavouritesOfPriceDrops(AT)).notified).toBe(0);
  });
});

describe("M55 T55.5 — who is written to (AC8, AC9, AC11)", () => {
  it("skips a deleted or disabled account", async () => {
    const entry = await product();
    await bar(entry.id, "2026-09-02", 12_000);
    await bar(entry.id, DAY, 9_000);
    const gone = await favouriter(entry.id);
    await prisma.user.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const disabled = await favouriter(entry.id);
    await prisma.user.update({ where: { id: disabled.id }, data: { status: "DISABLED" } });
    const live = await favouriter(entry.id);

    await alertFavouritesOfPriceDrops(AT);

    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    expect(notifyMock.notify.mock.calls[0]?.[2]).toMatchObject({ user: live.email });
  });

  it("#240: a price drop skips a favouriter with no email and tells the rest", async () => {
    const entry = await product();
    await bar(entry.id, "2026-09-02", 10_000);
    await bar(entry.id, DAY, 8_000);
    const phoneOnly = await prisma.user.create({
      data: { phone: `+98912${Date.now() % 10_000_000}`, role: "CUSTOMER", status: "ACTIVE" },
    });
    await prisma.userRelation.create({
      data: { userId: phoneOnly.id, targetType: "entry", targetId: entry.id, type: "favourite" },
    });
    const withEmail = await favouriter(entry.id);

    const report = await alertFavouritesOfPriceDrops(AT);
    expect(report.notified).toBe(1);
    expect(notifyMock.notify.mock.calls[0]?.[2]).toMatchObject({ user: withEmail.email });
  });

  it("cannot reach a favourite that points at something else (AC9)", async () => {
    const entry = await product();
    await bar(entry.id, "2026-09-02", 12_000);
    await bar(entry.id, DAY, 9_000);
    const watcher = await prisma.user.create({
      data: { email: `w-${uid()}@example.com`, role: "CUSTOMER", status: "ACTIVE" },
    });
    // The same target id, a different target TYPE — the closed vocabulary doing
    // its job. The filter is in the query rather than in a check downstream.
    await prisma.userRelation.create({
      data: { userId: watcher.id, targetType: "term", targetId: entry.id, type: "favourite" },
    });
    // And the same id under a different VERB.
    await prisma.userRelation.create({
      data: { userId: watcher.id, targetType: "entry", targetId: entry.id, type: "follow" },
    });

    expect((await alertFavouritesOfPriceDrops(AT)).notified).toBe(0);
  });

  it("carries a dedupe key derived from the event, the entry and the day (AC3)", async () => {
    const entry = await product();
    await bar(entry.id, "2026-09-02", 12_000);
    await bar(entry.id, DAY, 9_000);
    await favouriter(entry.id);

    await alertFavouritesOfPriceDrops(AT);
    await alertFavouritesOfPriceDrops(AT);

    // The sweep runs twice and the KEY is the same both times, which is what
    // makes the second run collapse onto the first's deliveries. A prior read —
    // "have we told them yet" — would be a check with a race in it.
    const keys = notifyMock.notify.mock.calls.map((call) => call[2]?.dedupeKey);
    expect(keys).toEqual([`price-drop:${entry.id}:${DAY}`, `price-drop:${entry.id}:${DAY}`]);
  });

  it("pages the fan-out rather than loading every favouriter at once (AC11)", async () => {
    const { ALERT_BATCH_SIZE } = await import("../../src/services/catalog/price-alert.service.js");
    const entry = await product();
    await bar(entry.id, "2026-09-02", 12_000);
    await bar(entry.id, DAY, 9_000);
    // One more than a page, so the generator has to ask for a second one. A
    // fan-out that loaded everybody would still pass a count; this one fails if
    // the cursor is wrong, because the last row of page one would repeat.
    for (let i = 0; i < ALERT_BATCH_SIZE + 3; i++) await favouriter(entry.id);

    const report = await alertFavouritesOfPriceDrops(AT);

    expect(report.notified).toBe(ALERT_BATCH_SIZE + 3);
    const addressed = notifyMock.notify.mock.calls.map((call) => call[2]?.user);
    expect(new Set(addressed).size, "a page boundary repeated a recipient").toBe(
      ALERT_BATCH_SIZE + 3,
    );
  });
});

describe("M55 T55.5 — the waitlist wins (AC6, D-7)", () => {
  async function stockedUnit(translationGroupId: string, quantity: number) {
    const uom = await prisma.unitOfMeasure.findFirstOrThrow();
    return prisma.productUnit.create({
      data: {
        organizationId: "org_root",
        translationGroupId,
        code: `U-${uid()}`,
        unitOfMeasureId: uom.id,
        quantity,
      },
    });
  }

  it("suppresses the favourite alert for somebody on the waitlist too", async () => {
    const entry = await product();
    const unit = await stockedUnit(entry.translationGroupId, 3);
    const both = await favouriter(entry.id);
    const onlyFavourite = await favouriter(entry.id);
    await prisma.stockWaitlistEntry.create({
      data: {
        productUnitId: unit.id,
        email: both.email!,
        userId: both.id,
        unsubscribeToken: `t-${uid()}`,
      },
    });

    const sent = await alertFavouritesOfRestock(unit.id);

    // One person, two lists, exactly one message — and it is the waitlist's,
    // because that promise was asked for in as many words and is counted
    // against the stock.
    expect(sent).toBe(1);
    expect(notifyMock.notify.mock.calls[0]?.[2]).toMatchObject({ user: onlyFavourite.email });
    expect(notifyMock.notify.mock.calls[0]?.[0]).toBe("catalog.favourite_back_in_stock");
  });

  it("suppresses it for an account waiting under another address, or under none", async () => {
    const entry = await product();
    const unit = await stockedUnit(entry.translationGroupId, 3);
    const otherAddress = await favouriter(entry.id);
    const noAddress = await favouriter(entry.id);
    const onlyFavourite = await favouriter(entry.id);
    await prisma.stockWaitlistEntry.createMany({
      data: [
        {
          productUnitId: unit.id,
          email: `elsewhere-${uid()}@example.com`,
          userId: otherAddress.id,
          unsubscribeToken: `t-${uid()}`,
        },
        {
          productUnitId: unit.id,
          email: null,
          userId: noAddress.id,
          unsubscribeToken: `t-${uid()}`,
        },
      ],
    });

    expect(await alertFavouritesOfRestock(unit.id)).toBe(1);
    expect(notifyMock.notify.mock.calls[0]?.[2]).toMatchObject({ user: onlyFavourite.email });
  });

  it("writes to a favouriter whose waitlist entry is already spent", async () => {
    // The premise of the case above: the suppression is about a LIVE promise,
    // not about ever having been on the list. Without this, "the waitlist wins"
    // would also pass against an implementation that excluded everybody who had
    // ever joined.
    const entry = await product();
    const unit = await stockedUnit(entry.translationGroupId, 3);
    const bought = await favouriter(entry.id);
    await prisma.stockWaitlistEntry.create({
      data: {
        productUnitId: unit.id,
        email: bought.email!,
        purchasedAt: new Date(),
        unsubscribeToken: `t-${uid()}`,
      },
    });

    expect(await alertFavouritesOfRestock(unit.id)).toBe(1);
  });

  it("#240: a favouriter with no email is skipped, and everybody after them is still told", async () => {
    const entry = await product();
    const unit = await stockedUnit(entry.translationGroupId, 3);
    const first = await favouriter(entry.id);
    // A phone-only account: it signed up by a code to its phone.
    const phoneOnly = await prisma.user.create({
      data: { phone: `+98912${Date.now() % 10_000_000}`, role: "CUSTOMER", status: "ACTIVE" },
    });
    await prisma.userRelation.create({
      data: { userId: phoneOnly.id, targetType: "entry", targetId: entry.id, type: "favourite" },
    });
    const last = await favouriter(entry.id);

    expect(await alertFavouritesOfRestock(unit.id)).toBe(2);
    const told = notifyMock.notify.mock.calls.map((call) => (call[2] as { user: string }).user);
    expect(told.sort()).toEqual([first.email, last.email].sort());
  });

  it("sends nothing for a unit that has no stock", async () => {
    const entry = await product();
    const unit = await stockedUnit(entry.translationGroupId, 0);
    await favouriter(entry.id);

    expect(await alertFavouritesOfRestock(unit.id)).toBe(0);
  });
});

describe("M55 T55.5 — a restock is a transition, not a level", () => {
  it("finds only the unit that crossed back above zero", async () => {
    const uom = await prisma.unitOfMeasure.findFirstOrThrow();
    const location = await prisma.stockLocation.findFirstOrThrow();
    const reason = await prisma.stockReason.findFirstOrThrow();
    const make = async (quantity: number) =>
      prisma.productUnit.create({
        data: {
          organizationId: "org_root",
          translationGroupId: `tg-${uid()}`,
          code: `U-${uid()}`,
          unitOfMeasureId: uom.id,
          quantity,
        },
      });
    const returned = await make(2); // was 0, +2
    const topped = await make(9); // was 7, +2 — never ran out
    const since = new Date("2026-09-01T00:00:00.000Z");
    for (const unit of [returned, topped]) {
      await prisma.stockMovement.create({
        data: {
          productUnitId: unit.id,
          stockLocationId: location.id,
          quantity: 2,
          kind: "adjustment",
          reasonId: reason.id,
          occurredAt: new Date("2026-09-02T00:00:00.000Z"),
        },
      });
    }

    const restocked = await findRestockedUnits(since);

    // A level would report both. The ledger is what makes "came back"
    // answerable at all, and telling everybody about everything on the first
    // sweep is the failure it prevents.
    expect(restocked).toEqual([returned.id]);
  });
});
