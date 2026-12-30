import { randomBytes } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { NotFoundError, ValidationError } from "../../utils/app-error.js";
import { reportsChanged } from "../reports/invalidation.js";
import { organizationById, resolveSettingValue } from "../settings/setting-resolution.js";
import { getStorefrontUrl } from "../settings/storefront-url.js";
import { apiBaseUrl } from "../notifications/api-base-url.js";
import { notify } from "../notifications/notify.js";
import { ensureImplicitUnit } from "../../repositories/catalog/product-unit.repository.js";
import { PRODUCT_TYPE_KEY } from "../catalog/product-type-key.js";
import { picturedIn, productImagesOf } from "../catalog/catalog-read.service.js";
import type { ProductImage } from "../catalog/catalog-view.js";
import {
  findReadableProductsForDisplay,
  type ProductDisplayRow,
} from "../../repositories/catalog/product-display.repository.js";
import {
  GUEST_GATE,
  entryPathsOf,
  entryReaderGate,
  type EntryReaderGate,
} from "../../modules/content/public/readers.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";

/**
 * The back-in-stock waitlist (M38 T38.6a, D38.2).
 *
 * ## As many people as there is stock, oldest first
 *
 * Notifying every waiter when there is less stock than waiters guarantees most
 * of them arrive to find it gone — 500 notifications for 20 units produces 480
 * disappointed customers. So a restock of N reaches N people, by subscription
 * time ascending, and the rest stay queued.
 *
 * The rule is written once, as **slots = available − outstanding claims**, and
 * every acceptance criterion falls out of it:
 *
 * - a restock of N with more waiters notifies exactly N, oldest first;
 * - a restock of N with fewer waiters notifies every one of them, once;
 * - a waiter already notified inside the claim window is not told again;
 * - when a claim expires unbought, the slot reopens for the next UNNOTIFIED
 *   waiter — not for the one whose claim lapsed, so nobody is told twice about
 *   one restock.
 *
 * ## Joining discloses nothing
 *
 * A second join is the same promise stated twice, so it is idempotent. Replying
 * "you are already on this list" would tell whoever asked that this address is
 * on it, which turns the endpoint into a membership oracle for any address
 * somebody cares to try.
 */

/** How long a notified waiter's claim on a piece lasts. */
export const CLAIM_WINDOW_HOURS_KEY = "waitlist_claim_window_hours";
export const CLAIM_WINDOW_HOURS_DEFAULT = 24;

const HOUR_MS = 60 * 60 * 1000;

async function claimWindowHours(): Promise<number> {
  const value = await resolveSettingValue(CLAIM_WINDOW_HOURS_KEY);
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : CLAIM_WINDOW_HOURS_DEFAULT;
}

export type JoinWaitlistInput = (
  | { productUnitId: string; productEntryId?: undefined }
  | { productEntryId: string; productUnitId?: undefined }
) & {
  /**
   * The address to write to. Optional for a signed-in waiter: their account's
   * own address is taken, and an account with none (made by a phone number)
   * waits as the account, told by text and inbox.
   */
  email?: string | null;
  userId?: string | null;
  locale?: string;
};

/**
 * What a join reads of the unit. The organisation comes back because a join is
 * one of the two signals the unmet-demand report counts, and its cached answers
 * have to be retired (M43 T43.1c AC4). A waitlist join writes no stock
 * movement, so the ledger's own invalidation does not reach it.
 */
const UNIT = { id: true, organizationId: true } as const;

/** What makes a product joinable: live, and a product. */
function publishedProductWhere() {
  return {
    status: "PUBLISHED",
    deletedAt: null,
    contentType: { key: PRODUCT_TYPE_KEY },
  } as const;
}

/**
 * A unit named by its id, when its product is published (#1278).
 *
 * The same refusal the product path makes. A unit carries no status of its
 * own, so taking any unit by id let a join reach a draft's or a deleted
 * product's list, which the product path answers as no product at all.
 */
async function publishedUnit(
  unitId: string,
): Promise<{ id: string; organizationId: string } | null> {
  const unit = await prisma.productUnit.findUnique({
    where: { id: unitId },
    select: { ...UNIT, translationGroupId: true },
  });
  if (!unit) return null;
  const product = await prisma.entry.findFirst({
    where: { translationGroupId: unit.translationGroupId, ...publishedProductWhere() },
    select: { id: true },
  });
  return product ? { id: unit.id, organizationId: unit.organizationId } : null;
}

/**
 * A published product's own unit, which is the one a product page means
 * (#1278). A product without variants has exactly this one (M38 T38.1b), and
 * a product nobody has stocked yet has not minted it: the first join mints it,
 * as the first sale does (F-453). A product sold by variant (M79) has none of
 * its own, so the product-id path answers as for a product that cannot be
 * waited for; a variant is joined by its own unit id, which `publishedUnit`
 * serves.
 */
async function unitOfProduct(
  entryId: string,
): Promise<{ id: string; organizationId: string } | null> {
  const entry = await prisma.entry.findFirst({
    where: { id: entryId, ...publishedProductWhere() },
    select: { id: true, translationGroupId: true },
  });
  if (!entry) return null;
  const own = await prisma.productUnit.findFirst({
    where: { translationGroupId: entry.translationGroupId, isImplicit: true },
    select: UNIT,
  });
  if (own) return own;
  // Units that are not its own are variants; the mint would refuse, and the
  // answer is the one for "nothing to wait for".
  const variants = await prisma.productUnit.count({
    where: { translationGroupId: entry.translationGroupId },
  });
  if (variants > 0) return null;
  const minted = await ensureImplicitUnit(entry.id);
  return { id: minted.id, organizationId: minted.organizationId };
}

/**
 * Puts an address on a unit's list, or leaves it where it already is.
 *
 * Returns nothing a caller could use to tell the two apart — see the note above.
 * Rejoining after an unsubscribe DOES revive the entry and clears the previous
 * notification, which is the one case where a repeat join means something: they
 * are asking again.
 */
export async function joinWaitlist(input: JoinWaitlistInput): Promise<void> {
  const typed = input.email?.trim().toLowerCase() || null;
  const account = input.userId
    ? await prisma.user.findUnique({
        where: { id: input.userId },
        select: { email: true, phone: true },
      })
    : null;
  const email = typed ?? account?.email?.trim().toLowerCase() ?? null;
  // A guest names an address; an account with neither an address nor a phone
  // has nothing to be told on.
  if (!email && !account?.phone) {
    throw new ValidationError(
      { email: "inventory.waitlist_email_required" },
      { messageKey: "inventory.waitlist_email_required" },
    );
  }
  const unit =
    input.productUnitId !== undefined
      ? await publishedUnit(input.productUnitId)
      : await unitOfProduct(input.productEntryId);
  // One 404 for a unit or product that does not exist and for a product that
  // is not published: the join does not tell a draft from nothing.
  if (!unit) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });

  // By the address where there is one; an account with none, by the account.
  const existing = email
    ? await prisma.stockWaitlistEntry.findUnique({
        where: { productUnitId_email: { productUnitId: unit.id, email } },
        select: { id: true, unsubscribedAt: true },
      })
    : await prisma.stockWaitlistEntry.findFirst({
        where: { productUnitId: unit.id, userId: input.userId!, email: null },
        select: { id: true, unsubscribedAt: true },
      });

  if (existing) {
    // Already waiting: nothing to do, and nothing to say. Only a previous
    // unsubscribe makes a repeat join meaningful.
    if (existing.unsubscribedAt) {
      await prisma.stockWaitlistEntry.update({
        where: { id: existing.id },
        data: {
          unsubscribedAt: null,
          notifiedAt: null,
          consentAt: new Date(),
          ...(input.locale ? { locale: input.locale } : {}),
          ...(input.userId ? { userId: input.userId } : {}),
        },
      });
      await reportsChanged(unit.organizationId, "inventory");
    }
    return;
  }

  try {
    await prisma.stockWaitlistEntry.create({
      data: {
        productUnitId: unit.id,
        email,
        userId: input.userId ?? null,
        locale: input.locale ?? "en",
        unsubscribeToken: randomBytes(24).toString("base64url"),
      },
    });
  } catch (error) {
    // A double press: the other request made the row between the look above and
    // this create, on the unique pair (or, for an account with no address, the
    // partial index on the account). The promise is the same, and so is the
    // answer (F-452).
    if (isUniqueViolation(error)) return;
    throw error;
  }
  await reportsChanged(unit.organizationId, "inventory");
}

/**
 * Takes an address off a list, by the token an unsubscribe link carries.
 *
 * Idempotent, and silent about whether the token was real: an unsubscribe
 * endpoint that 404s on an unknown token is a way to test tokens.
 */
export async function unsubscribeFromWaitlist(token: string): Promise<void> {
  await prisma.stockWaitlistEntry.updateMany({
    where: { unsubscribeToken: token, unsubscribedAt: null },
    data: { unsubscribedAt: new Date() },
  });
}

/** Who bought: the order's address, and its account when it has one. */
export interface WaitlistBuyer {
  email: string | null;
  userId?: string | null;
}

/**
 * Records that a waiter bought, which is the other way off the list (AC8).
 *
 * Called where a sale is committed, in its transaction (`effect.mark_pieces_sold`,
 * #1278): a purchase and "no longer waiting" are one fact. Matched by address,
 * as the list is keyed, and by account, so a customer who joined signed in and
 * checked out under another address is still the one who bought.
 */
export async function markWaitlistPurchased(
  productUnitId: string,
  buyer: WaitlistBuyer,
  client: Prisma.TransactionClient = prisma,
): Promise<void> {
  await client.stockWaitlistEntry.updateMany({
    where: {
      productUnitId,
      purchasedAt: null,
      OR: [
        ...(buyer.email ? [{ email: buyer.email.trim().toLowerCase() }] : []),
        ...(buyer.userId ? [{ userId: buyer.userId }] : []),
      ],
    },
    data: { purchasedAt: new Date() },
  });
}

/**
 * How many of a unit a customer could buy now: what the waitlist offers.
 *
 * Not the quantity alone (#1278). A piece a cart holds is `reserved` and sells
 * to nobody else, and a unit at or below its stop-sell threshold refuses the
 * sale (`reservation.repository.ts`), so telling a waiter about either sends
 * them to a product they cannot buy. Whatever brings it back, a released hold
 * or a delivery, the next sweep finds it.
 */
function forSale(unit: {
  quantity: number;
  availability: string;
  stopSellThreshold: number | null;
}): number {
  if (unit.availability !== "in_stock") return 0;
  return Math.max(0, unit.quantity - (unit.stopSellThreshold ?? 0));
}

/**
 * Tells as many waiters as there is stock for, and returns how many.
 *
 * The whole policy is the two queries below: count the claims still outstanding,
 * and fill what is left of the shelf from the front of the queue.
 */
export async function notifyWaitlistForUnit(
  productUnitId: string,
  now: Date = new Date(),
): Promise<number> {
  const unit = await prisma.productUnit.findUnique({
    where: { id: productUnitId },
    select: {
      id: true,
      quantity: true,
      availability: true,
      stopSellThreshold: true,
      code: true,
      translationGroupId: true,
      organizationId: true,
      retiredAt: true,
    },
  });
  // A retired unit is off sale and a product that is not published cannot be
  // bought: telling a waiter would send them to a page that says no (F-451).
  if (!unit || unit.retiredAt !== null) return 0;
  const available = forSale(unit);
  if (available <= 0) return 0;
  const product = await prisma.entry.findFirst({
    where: { translationGroupId: unit.translationGroupId, ...publishedProductWhere() },
    select: { id: true },
  });
  if (!product) return 0;

  const windowStart = new Date(now.getTime() - (await claimWindowHours()) * HOUR_MS);

  // Somebody told recently who has not yet bought still has a claim on a piece.
  // Their slot is not free until the window passes (AC7).
  const outstanding = await prisma.stockWaitlistEntry.count({
    where: {
      productUnitId,
      purchasedAt: null,
      unsubscribedAt: null,
      notifiedAt: { gte: windowStart },
    },
  });

  const slots = available - outstanding;
  if (slots <= 0) return 0;

  const queue = await prisma.stockWaitlistEntry.findMany({
    where: {
      productUnitId,
      purchasedAt: null,
      unsubscribedAt: null,
      // Never told, so never told twice about one restock (AC2, AC8).
      notifiedAt: null,
    },
    // First come, first served (D38.2). The order is the promise.
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: slots,
    select: { id: true, email: true, userId: true, locale: true, unsubscribeToken: true },
  });
  if (queue.length === 0) return 0;

  const title = await productTitleFor(unit.translationGroupId);
  // Absolute, because a mail is read away from the site (F-219): the shop is
  // the storefront this unit's organisation answers on, and the way off the
  // list is this API's own route.
  const shopUrl = await getStorefrontUrl(organizationById(unit.organizationId));
  const api = apiBaseUrl();
  const page = await publicPageOf(unit.translationGroupId);

  for (const waiter of queue) {
    // Stamped BEFORE the send, so a notifier that throws cannot leave a waiter
    // eligible to be told again on the next sweep. A missed email is a smaller
    // failure than the same person told four times.
    await prisma.stockWaitlistEntry.update({
      where: { id: waiter.id },
      data: { notifiedAt: now },
    });
    await notify(
      "inventory.back_in_stock",
      {
        product: title ?? unit.code ?? unit.id,
        shopUrl,
        leaveUrl: `${api}/inventory/waitlist/unsubscribe/${waiter.unsubscribeToken}`,
        // Kept for a template an operator customised before the URLs existed.
        unsubscribeToken: waiter.unsubscribeToken,
        // The product's id and address, as `/me/waitlist` gives them.
        ...page,
      },
      {
        // The language the promise was made in, resolved at JOIN time.
        locale: waiter.locale,
        // The email to the address the promise was made to; the text and the
        // inbox row to the account, where the waiter had one.
        ...(waiter.email ? { user: waiter.email } : {}),
        ...(waiter.userId ? { accounts: waiter.userId } : {}),
        accountKinds: ["sms", "inbox", "push"],
        // The moment as well as the place (F-218). The place alone made the
        // first mail's key every later one's, so somebody who left and came
        // back was owed a mail the delivery layer then dropped as a repeat.
        // One sweep stamps one moment, so a retried sweep is still deduped.
        dedupeKey: `waitlist:${waiter.id}:${now.toISOString()}`,
      },
    );
  }
  return queue.length;
}

/**
 * The product a restock names, as a page anybody may open: the row and the
 * address `GET /me/waitlist` gives, read once for the whole queue. Empty where
 * a visitor may not read it. A member who may is told in words, and finds it in
 * that list: asking what each waiter holds would be a query for each of them.
 */
async function publicPageOf(
  translationGroupId: string,
): Promise<{ productId: string; path: string } | Record<string, never>> {
  const product = (await readableProducts([translationGroupId], GUEST_GATE)).get(
    translationGroupId,
  );
  if (!product) return {};
  const paths = await entryPathsOf([product]);
  return { productId: product.id, path: paths.get(product.id) ?? `/${product.slug}` };
}

/** The product's own title, from the oldest sister of its group. */
async function productTitleFor(translationGroupId: string): Promise<string | null> {
  const entry = await prisma.entry.findFirst({
    where: { translationGroupId, deletedAt: null },
    orderBy: { createdAt: "asc" },
    select: { title: true },
  });
  return entry?.title ?? null;
}

/**
 * The scheduled pass: every unit that has stock for sale and somebody waiting
 * (`waitlist-sweep`, commerce's schedule, every minute).
 *
 * The sweep is how the waitlist hears of stock at all (#1278), and not a
 * backstop to a call each restock makes. Stock comes back inside the
 * transaction of whatever brought it: a delivery, a cancelled order, a
 * returned claim, an import, a released hold. A call from each would be a call
 * each of them can forget, which is how the waitlist shipped telling nobody;
 * and a call made before the commit reads the stock as it was. The sweep reads
 * what committed, so a restock that rolled back is never announced. It is the
 * polling publisher of the transactional outbox pattern, with the waitlist's
 * own rows as the outbox. It is also the only thing that notices a claim
 * EXPIRING, which is a moment passing rather than an event anything fires.
 */
export async function runWaitlistSweep(now: Date = new Date()): Promise<number> {
  const units = await prisma.stockWaitlistEntry.findMany({
    where: {
      purchasedAt: null,
      unsubscribedAt: null,
      notifiedAt: null,
      // Only where there is anything to offer: on almost every run, nothing.
      productUnit: { availability: "in_stock", quantity: { gt: 0 }, retiredAt: null },
    },
    distinct: ["productUnitId"],
    select: { productUnitId: true },
  });

  let notified = 0;
  for (const unit of units) {
    notified += await notifyWaitlistForUnit(unit.productUnitId, now);
  }
  return notified;
}

/** One standing request of the caller's own, as `GET /me/waitlist` lists it. */
export interface OwnWaitlistEntry {
  productUnitId: string;
  /** The product's title, or null where its product is gone. */
  title: string | null;
  /**
   * The product as the catalogue links to it: what `?ids=` takes, its slug, its
   * address and its card's picture. All null together where the product is
   * gone, unpublished, or not this account's to read.
   */
  productId: string | null;
  slug: string | null;
  path: string | null;
  image: ProductImage | null;
  /** The address it will be written to; null where the account has none. */
  email: string | null;
  joinedAt: string;
  /** When they were told the product returned; null while still waiting. */
  notifiedAt: string | null;
}

/**
 * The caller's own standing requests: those of their account, still open (not
 * bought, not left), newest first. Rows an address made before they signed in
 * are not here, because nothing ties them to the account but the address.
 */
export async function listOwnWaitlist(userId: string, baseUrl = ""): Promise<OwnWaitlistEntry[]> {
  const rows = await prisma.stockWaitlistEntry.findMany({
    where: { userId, purchasedAt: null, unsubscribedAt: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
    select: {
      productUnitId: true,
      email: true,
      createdAt: true,
      notifiedAt: true,
      productUnit: { select: { translationGroupId: true } },
    },
  });
  const groups = [...new Set(rows.map((row) => row.productUnit.translationGroupId))];
  const titles = new Map<string, string>();
  if (groups.length > 0) {
    const entries = await prisma.entry.findMany({
      where: { translationGroupId: { in: groups }, deletedAt: null },
      orderBy: { createdAt: "asc" },
      select: { translationGroupId: true, title: true },
    });
    for (const entry of entries) {
      if (entry.translationGroupId && !titles.has(entry.translationGroupId)) {
        titles.set(entry.translationGroupId, entry.title);
      }
    }
  }
  const products = await readableProducts(groups, await entryReaderGate(userId));
  const shown = [...products.values()];
  const [images, paths] = await Promise.all([
    productImagesOf(shown, baseUrl, picturedIn(shown)),
    entryPathsOf(shown),
  ]);
  return rows.map((row) => {
    const product = products.get(row.productUnit.translationGroupId);
    return {
      productUnitId: row.productUnitId,
      title: titles.get(row.productUnit.translationGroupId) ?? null,
      productId: product?.id ?? null,
      slug: product?.slug ?? null,
      path: product ? (paths.get(product.id) ?? `/${product.slug}`) : null,
      image: product ? (images.get(product.id) ?? null) : null,
      email: row.email,
      joinedAt: row.createdAt.toISOString(),
      notifiedAt: row.notifiedAt?.toISOString() ?? null,
    };
  });
}

/**
 * The product of each group as this reader may open it: its row in the language
 * its page is looked up by, else the oldest they may read.
 */
async function readableProducts(
  groups: readonly string[],
  gate: EntryReaderGate,
): Promise<Map<string, ProductDisplayRow>> {
  const out = new Map<string, ProductDisplayRow>();
  if (groups.length === 0) return out;
  const shown = await getDefaultLocale();
  for (const row of await findReadableProductsForDisplay(groups, gate.sql("e"))) {
    if (!out.has(row.translationGroupId) || row.locale === shown) {
      out.set(row.translationGroupId, row);
    }
  }
  return out;
}

/**
 * Take the caller's account off a unit's list. Every open row of the account
 * for the unit, whatever address it holds. Idempotent and silent, as the
 * unsubscribe link is: a unit the account was not waiting for is the same 204.
 */
export async function leaveOwnWaitlist(userId: string, productUnitId: string): Promise<void> {
  await prisma.stockWaitlistEntry.updateMany({
    where: { userId, productUnitId, unsubscribedAt: null, purchasedAt: null },
    data: { unsubscribedAt: new Date() },
  });
}
