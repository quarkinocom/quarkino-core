import { contactsShownTo, wholeName, type ShownContact } from "../user/person-reach.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../authz/scope.js";
import type { OrgScope } from "../authz/scope.js";
import { releaseHoldById } from "../../repositories/cart/reservation.repository.js";
import { getHoldExpiryNoticeHours, getHoldExtensionBounds } from "../commerce/commerce-settings.js";
import { notify } from "../notifications/notify.js";
import { contactRecipients } from "../notifications/record-contact.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import { permissionGranted } from "../authz/catalog.js";
import { permissionsForCapabilities } from "../authz/permission-resolver.js";
import type { CapabilitySet } from "../authz/capabilities.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { holdListContract } from "../../models/cart/hold.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * The operator's view of what is being held (M39 T39.4a).
 *
 * A hold is a sales conversation — somebody asked for a piece to be kept — and
 * until now there was no way to see one. `Reservation` has been first-class
 * since M5, with `status`, `expiresAt`, `releasedAt` and an index on
 * `(status, expiresAt)`; what was missing was any route to it.
 *
 * The one thing this must not do is leak the guest cart token. It is a BEARER
 * CREDENTIAL for that cart: anyone holding it can read the basket, change it
 * and check out with it. So the holder is identified by who they are, never by
 * what they carry, and the token never enters the payload — which is why the
 * select list below is explicit rather than a `include: { cart: true }`.
 */

/** The organisation an operator is working the hold desk in, and their reach. */
export interface HoldScope {
  organizationId: string;
  orgScope: OrgScope;
}

/**
 * 🔒 The organisation narrowing for a hold (#704).
 *
 * ## Through the PIECE, not through the declared parent
 *
 * `Reservation` is declared `scoped("Cart")`, and narrowing through `cart` would
 * be wrong in a way that looks right: `cartId` is **nullable**, deliberately and
 * in two different ways. A hold taken by an operator building a draft has
 * `orderId` set and `cartId` null (T39.1b), and a hold whose cart was deleted
 * has `cartId` nulled and keeps existing on purpose, so the piece does not
 * vanish into something nobody can explain (T39.4a AC3). A `cart` clause matches
 * neither, so the desk would silently stop showing draft holds and orphaned
 * holds — a leak fixed by hiding rows from the people who own them.
 *
 * `productEntryId` is `NOT NULL`, and `Entry` carries its own organisation
 * column. It is also the right question to ask: a hold is a piece taken off
 * somebody's shelf, and the shelf is what an organisation owns.
 *
 * ⚠️ The declaration in `scoped-tables.ts` still says `scoped("Cart")`, and this
 * is the sixth read to reach `Reservation` by something else. That mismatch is
 * recorded in `organization-scope-parent-reads.test.ts` rather than fixed here:
 * re-declaring a model is a registry change and belongs to its own issue.
 */
export function holdOrgWhere(
  orgScope: OrgScope,
  organizationId: string,
): Prisma.ReservationWhereInput {
  return { productEntry: whereForOrg(orgScope, organizationId) };
}

export interface HoldListQuery extends ListQueryInput {
  /** `active` (the default), `expiring`, `released`, `consumed` or `all`. */
  status?: string;
}

export interface HoldSummary {
  id: string;
  productEntryId: string;
  /** The piece's title, as it reads today — this is a working list, not a record. */
  title: string;
  reference: string | null;
  quantity: number;
  status: string;
  expiresAt: string;
  /**
   * Seconds left, computed server-side so two clocks cannot disagree. Null for
   * a placed order's: it has no clock and ends with the order (F-091).
   */
  remainingSeconds: number | null;
  /** When the piece was first kept, a move from a basket to a draft included. */
  heldSince: string;
  /** How many times an operator has moved the end. */
  extensionCount: number;
  /** Who is holding it, named — never the credential they hold it with. */
  holder: {
    kind: "customer" | "guest" | "draft" | "order" | "orphaned";
    userId: string | null;
    /** The order's own, or the customer's as this reader may see it (#349). */
    name: string | null;
    email: string | null;
    phone: string | null;
    /** The draft an operator is building, or the placed order, this hold belongs to. */
    orderId: string | null;
  };
}

/**
 * Whether a hold ends with its order and on no clock of its own (F-091): a
 * placed order's does. Only a draft keeps an end, which finalising takes away.
 */
const endsWithItsOrder = (order: { expiresAt: Date | null } | null): boolean =>
  order !== null && order.expiresAt === null;

/** The same, as a filter. */
const HELD_BY_A_PLACED_ORDER = {
  order: { is: { expiresAt: null } },
} satisfies Prisma.ReservationWhereInput;

const NOBODY: ShownContact = { name: null, email: null, phone: null };

const nameOf = (userId: string | null, people: ReadonlyMap<string, ShownContact>): string | null =>
  userId ? (people.get(userId)?.name ?? null) : null;

/** How the holder is described, without ever naming the guest cart token. */
function describeHolder(
  row: {
    orderId: string | null;
    cartId: string | null;
    cart: { userId: string | null } | null;
    order: {
      id: string;
      email: string | null;
      phone: string | null;
      expiresAt: Date | null;
      shipTo: Prisma.JsonValue;
      userId: string | null;
    } | null;
  },
  people: ReadonlyMap<string, ShownContact>,
): HoldSummary["holder"] {
  if (row.orderId && row.order) {
    const { id: orderId, email, phone } = row.order;
    // A placed order's hold was called a draft's, and read as about to lapse (#348).
    const kind = endsWithItsOrder(row.order) ? "order" : "draft";
    // A collected order has no address: its customer's own name, where there is one.
    const name =
      wholeName(row.order.shipTo as { firstName?: string; lastName?: string } | null) ??
      nameOf(row.order.userId, people);
    return { kind, userId: null, name, email, phone, orderId };
  }
  // A hold whose cart was deleted keeps existing by design — `cartId` is nulled
  // and the hold still expires — so it lists, marked, rather than vanishing
  // into a piece nobody can explain (AC3).
  if (!row.cart) {
    return { kind: "orphaned", userId: null, ...NOBODY, orderId: null };
  }
  if (row.cart.userId) {
    return {
      kind: "customer",
      userId: row.cart.userId,
      ...(people.get(row.cart.userId) ?? NOBODY),
      orderId: null,
    };
  }
  // A guest. Identified as one and nothing more: the cart token is the
  // credential, and putting it in an admin list is handing it out.
  return { kind: "guest", userId: null, ...NOBODY, orderId: null };
}

const HOLDER_ACCOUNT = {
  id: true,
  email: true,
  phone: true,
  firstName: true,
  lastName: true,
} satisfies Prisma.UserSelect;

const STATUS_FILTERS: Record<string, { status?: string; expired?: boolean }> = {
  active: { status: "ACTIVE", expired: false },
  expiring: { status: "ACTIVE", expired: true },
  released: { status: "RELEASED" },
  consumed: { status: "CONSUMED" },
  all: {},
};

/** What a hold's row is read with. */
const HOLD_ROW = {
  id: true,
  productEntryId: true,
  quantity: true,
  status: true,
  expiresAt: true,
  orderId: true,
  cartId: true,
  productEntry: { select: { title: true, data: true } },
  // Explicit, and deliberately WITHOUT `cart.token`: the token is a
  // bearer credential for that cart, and an admin list is not where it
  // belongs.
  heldSince: true,
  extensionCount: true,
  cart: { select: { userId: true, user: { select: HOLDER_ACCOUNT } } },
  order: {
    select: {
      id: true,
      email: true,
      phone: true,
      expiresAt: true,
      shipTo: true,
      userId: true,
      user: { select: HOLDER_ACCOUNT },
    },
  },
} satisfies Prisma.ReservationSelect;

/**
 * The page's rows. By expiry, the holds that have an end of their own come
 * first and a placed order's last, in either direction (#358): its row keeps the
 * date its draft had, which says nothing, and sorted by it stood before the holds
 * that are about to lapse. No column says which is which, so the two parts are
 * read one after the other.
 */
async function pageOfHolds(
  where: Prisma.ReservationWhereInput,
  orderBy: Prisma.ReservationOrderByWithRelationInput[],
  page: { skip: number; take: number },
  endlessLast: boolean,
) {
  const read = (part: Prisma.ReservationWhereInput, skip: number, take: number) =>
    prisma.reservation.findMany({ where: part, orderBy, skip, take, select: HOLD_ROW });
  if (!endlessLast) return read(where, page.skip, page.take);
  const ending = { AND: [where, { NOT: HELD_BY_A_PLACED_ORDER }] };
  const rows = await read(ending, page.skip, page.take);
  if (rows.length === page.take) return rows;
  const before = await prisma.reservation.count({ where: ending });
  const endless = { AND: [where, HELD_BY_A_PLACED_ORDER] };
  return [
    ...rows,
    ...(await read(endless, Math.max(0, page.skip - before), page.take - rows.length)),
  ];
}

/**
 * A page of holds, the first to end first by default.
 *
 * The `(status, expiresAt)` index M5 put there is exactly the shape of this
 * query, which is why the filter and the sort are on those two columns and
 * nothing else: a list view that sorts by something unindexed is a table scan
 * an operator triggers by clicking a column header.
 */
export async function listHoldsForAdmin(query: HoldListQuery, scope: HoldScope) {
  // The sort, the date ranges and the page all come from the contract, which
  // refuses an unsupported sort rather than quietly ignoring it (#544).
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: contractWhere, orderBy, page } = holdListContract.resolve(query, dateContext);
  const filter = STATUS_FILTERS[query.status ?? "active"] ?? STATUS_FILTERS.active!;
  const now = new Date();
  // AND, not a spread (#694), and this one collided for real: the hold contract
  // declares `expiresAt` as a date range, so an operator asking for expired
  // holds AND a date window wrote that key twice — the later line winning, and
  // the earlier filter disappearing without a word. The organisation bound goes
  // in the same list rather than last (#704): under `AND` there is no last.
  const where = {
    AND: [
      contractWhere,
      ...(filter.status ? [{ status: filter.status as "ACTIVE" }] : []),
      // "Active" means active AND not past its time: a hold whose expiry has
      // passed but whose sweep has not run yet is not something an operator
      // should be told is still held.
      //
      // Nor the other way round (#348): a placed order's hold keeps the date its
      // draft had, and holds its piece past it.
      ...(filter.expired === false
        ? [{ OR: [{ expiresAt: { gt: now } }, HELD_BY_A_PLACED_ORDER] }]
        : []),
      ...(filter.expired === true
        ? [{ expiresAt: { lte: now }, NOT: HELD_BY_A_PLACED_ORDER }]
        : []),
      holdOrgWhere(scope.orgScope, scope.organizationId),
    ],
  };
  const total = await prisma.reservation.count({ where });
  const rows = await pageOfHolds(where, orderBy, page, (query.sort ?? "expiry").endsWith("expiry"));

  const people = await contactsShownTo(
    scope,
    rows.flatMap((row) => [row.cart?.user, row.order?.user].filter((user) => user != null)),
  );
  const holds: HoldSummary[] = rows.map((row) => {
    const data = (row.productEntry?.data ?? {}) as { reference?: unknown };
    return {
      id: row.id,
      productEntryId: row.productEntryId,
      title: row.productEntry?.title ?? "",
      reference: typeof data.reference === "string" ? data.reference : null,
      quantity: row.quantity,
      status: row.status,
      expiresAt: row.expiresAt.toISOString(),
      // Computed here, not by the client: two clocks disagreeing about whether
      // a hold has minutes left is how an operator promises what is not there.
      remainingSeconds: endsWithItsOrder(row.order)
        ? null
        : Math.max(0, Math.floor((row.expiresAt.getTime() - now.getTime()) / 1000)),
      heldSince: row.heldSince.toISOString(),
      extensionCount: row.extensionCount,
      holder: describeHolder(row, people),
    };
  });

  return { holds, ...pageMeta(total, page) };
}

/* -------------------------------------------------------------------------- */
/*  Extend, release, and convert (M39 T39.4b, T39.4c)                          */
/* -------------------------------------------------------------------------- */

/**
 * The two actions an operator actually needs, made safe.
 *
 * The bound that matters is the TOTAL LIFETIME rather than the per-extension
 * one: an indefinitely extendable hold on a one-of-one piece blocks every other
 * customer for ever, and a per-extension cap alone just means clicking the
 * button more often. That is a fairness problem before it is a technical one.
 */

/**
 * A hold an operator may act on, or the reason they may not.
 *
 * `findFirst` rather than `findUnique`, because a unique lookup by id cannot
 * carry the organisation bound and the alternative — fetch, then compare —
 * answers **403**, which confirms both that the hold exists and that somebody
 * else is holding the piece. Out of scope reads as "no such hold", which is the
 * same answer as no such hold (#704).
 */
async function loadActiveHold(holdId: string, scope: HoldScope) {
  const hold = await prisma.reservation.findFirst({
    where: { id: holdId, ...holdOrgWhere(scope.orgScope, scope.organizationId) },
  });
  if (!hold) throw new NotFoundError({ messageKey: "order_desk.hold_not_found" });
  if (hold.status !== "ACTIVE") {
    throw new ConflictError({ messageKey: "order_desk.hold_not_active" });
  }
  return hold;
}

export interface ExtendHoldInput {
  /** How much longer, in hours. */
  hours: number;
  reason: string;
}

/**
 * Pushes a hold's expiry out.
 *
 * The piece stays held THROUGHOUT — the row is updated, never released and
 * re-taken, so there is no window in which somebody else could buy it. That is
 * the same reason T39.4c transfers rather than re-creates.
 *
 * An already-expired hold is refused rather than resurrected (AC5): the piece
 * may already be back on the shelf or sold, and "extending" it would be
 * claiming something the shop no longer has.
 */
/** Whether an order's holds still end on a clock: a draft's do, a finalised order's do not (F-091). */
async function orderHoldHasItsOwnEnd(orderId: string): Promise<boolean> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { expiresAt: true },
  });
  return !endsWithItsOrder(order);
}

export async function extendHold(
  holdId: string,
  input: ExtendHoldInput,
  actor: { adminUserId: string; capabilities: CapabilitySet } & HoldScope,
  now: Date = new Date(),
): Promise<{ expiresAt: Date; overridden: boolean }> {
  const hold = await loadActiveHold(holdId, actor);
  if (hold.orderId && !(await orderHoldHasItsOwnEnd(hold.orderId))) {
    throw new ConflictError({ messageKey: "order_desk.hold_ends_with_order" });
  }
  const reason = input.reason?.trim() ?? "";
  if (!reason) {
    throw new ValidationError(
      { reason: "order_desk.reason_required" },
      { messageKey: "order_desk.reason_required" },
    );
  }
  if (hold.expiresAt.getTime() <= now.getTime()) {
    throw new ConflictError({ messageKey: "order_desk.hold_already_expired" });
  }
  if (!Number.isFinite(input.hours) || input.hours <= 0) {
    throw new ValidationError(
      { hours: "order_desk.hold_extension_invalid" },
      { messageKey: "order_desk.hold_extension_invalid" },
    );
  }

  const bounds = await getHoldExtensionBounds(PRODUCT_TYPE_KEY);
  const nextExpiry = new Date(hold.expiresAt.getTime() + input.hours * 3_600_000);
  const lifetimeHours = (nextExpiry.getTime() - hold.heldSince.getTime()) / 3_600_000;

  const overUnit = input.hours > bounds.maxExtensionHours;
  const overLifetime = lifetimeHours > bounds.maxLifetimeHours;
  let overridden = false;
  if (overUnit || overLifetime) {
    // The same capability that lets an operator set a price nobody published:
    // both are "this operator's judgement outranks the shop's rule", and a
    // fourth capability whose only job is a hold bound would be ceremony.
    if (
      !permissionGranted(
        permissionsForCapabilities(actor.capabilities),
        "order_desk.discounts.create",
      )
    ) {
      throw new ValidationError(
        { hours: "order_desk.hold_extension_over_bound" },
        {
          messageKey: "order_desk.hold_extension_over_bound",
          params: {
            maxExtension: bounds.maxExtensionHours,
            maxLifetime: bounds.maxLifetimeHours,
          },
        },
      );
    }
    overridden = true;
  }

  // Guarded on the hold still being ACTIVE (F-124): one released or sold
  // since it was read above must not be given a new end, and the operator is
  // told rather than shown an extension that holds nothing.
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.reservation.updateMany({
      where: { id: holdId, status: "ACTIVE" },
      data: { expiresAt: nextExpiry, extensionCount: { increment: 1 } },
    });
    if (count === 0) throw new ConflictError({ messageKey: "order_desk.hold_not_active" });
    // A draft's hold ends when the draft expires (F-091), so extending the
    // hold has to move the draft's end with it, or the extension holds nothing.
    if (hold.orderId) {
      await tx.order.updateMany({
        where: { id: hold.orderId, expiresAt: { not: null, lt: nextExpiry } },
        data: { expiresAt: nextExpiry },
      });
    }
  });
  return { expiresAt: nextExpiry, overridden };
}

/**
 * Lets a piece go, now.
 *
 * Goes through the same guarded availability update every other release uses,
 * so the piece is `in_stock` immediately and a movement is recorded — a second
 * implementation of that state machine is what M38 spent a milestone removing.
 */
export async function releaseHold(
  holdId: string,
  reason: string,
  scope: HoldScope,
): Promise<{ productEntryId: string }> {
  const hold = await loadActiveHold(holdId, scope);
  const trimmed = reason?.trim() ?? "";
  if (!trimmed) {
    throw new ValidationError(
      { reason: "order_desk.reason_required" },
      { messageKey: "order_desk.reason_required" },
    );
  }
  // This hold, by its id (F-090): releasing by piece let go of whichever hold
  // the piece carried, which may by then be another buyer's.
  await releaseHoldById(hold.id);
  return { productEntryId: hold.productEntryId };
}

/* -------------------------------------------------------------------------- */
/*  Expiry-approaching notices (M39 T39.4d)                                    */
/* -------------------------------------------------------------------------- */

/**
 * Tells holders their piece is about to go back on sale.
 *
 * A hold that expires silently is a lost sale nobody knew about: the customer
 * asked for the piece to be kept and then simply stopped hearing about it.
 *
 * The dedupe key carries the hold's EXTENSION COUNT, which is the subtle part
 * (AC3). Keying on the hold id alone means an extension pushes the expiry into
 * a new window and the second notice is swallowed by the first one's key — so
 * the customer is told once, about a deadline that then moved, and never again.
 * Counting extensions gives each window its own key.
 *
 * Returns how many were notified. Idempotent by the dedupe key, so running the
 * sweep twice sends nothing further (AC2).
 */
/**
 * The holds whose own `expiresAt` is when they end (#8: F-091): a cart's, and
 * a draft order's, whose end the draft's expiry follows. A finalised order's
 * hold ends with the order (its cancellation or its sale), so its `expiresAt`
 * is no deadline and is never announced or extended as one.
 */
export const HOLDS_WITH_THEIR_OWN_END = {
  OR: [{ orderId: null }, { order: { expiresAt: { not: null } } }],
} satisfies Prisma.ReservationWhereInput;

export async function notifyExpiringHolds(now: Date = new Date()): Promise<number> {
  const leadHours = await getHoldExpiryNoticeHours(PRODUCT_TYPE_KEY);
  if (leadHours <= 0) return 0;

  const until = new Date(now.getTime() + leadHours * 3_600_000);
  const due = await prisma.reservation.findMany({
    where: { status: "ACTIVE", expiresAt: { gt: now, lte: until }, ...HOLDS_WITH_THEIR_OWN_END },
    select: {
      id: true,
      expiresAt: true,
      extensionCount: true,
      productEntry: { select: { title: true, data: true } },
      cart: { select: { userId: true, user: { select: { email: true, locale: true } } } },
      order: { select: { email: true, phone: true, locale: true, userId: true } },
    },
  });

  let sent = 0;
  for (const hold of due) {
    // A guest holder has no account to read a language from, so the send falls
    // back to the shop default — which is what `notify` does with no locale,
    // and the notice still renders (AC5).
    const recipient = contactRecipients(
      hold.order ?? { email: hold.cart?.user?.email ?? null, phone: null },
    );
    // The holder's account, reached by its text and inbox (and, with no email
    // address anywhere, on those alone).
    const account = hold.order?.userId ?? hold.cart?.userId ?? null;
    if (recipient.user.length === 0 && !account) continue;
    const locale = hold.order?.locale ?? hold.cart?.user?.locale ?? null;
    const data = (hold.productEntry?.data ?? {}) as { reference?: unknown };

    await notify(
      "reservation.expiring",
      {
        title: hold.productEntry?.title ?? "",
        reference: typeof data.reference === "string" ? data.reference : "",
        expiresAt: hold.expiresAt.toISOString().slice(0, 16).replace("T", " "),
        hoursLeft: String(
          Math.max(1, Math.round((hold.expiresAt.getTime() - now.getTime()) / 3_600_000)),
        ),
      },
      {
        ...recipient,
        ...(account ? { accounts: account } : {}),
        // The order's own phone takes the text where it has one (#68).
        accountKinds: hold.order?.phone ? ["inbox", "push"] : ["sms", "inbox", "push"],
        ...(locale ? { locale } : {}),
        // Per hold AND per extension: an extension opens a NEW window, and a
        // key that ignored it would suppress the notice for the new deadline.
        dedupeKey: `reservation-expiring:${hold.id}:${hold.extensionCount}`,
      },
    );
    sent += 1;
  }
  return sent;
}
