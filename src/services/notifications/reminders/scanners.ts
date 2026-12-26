import { Prisma } from "../../../generated/prisma/client.js";
import { formatAmountForMessage } from "../../currency/format-amount.js";
import { contactAddressOf } from "../contact-address.js";
import { prisma } from "../../../database/prisma.js";
import {
  HOLDS_WITH_THEIR_OWN_END,
  notifyExpiringHolds,
} from "../../cart/reservation-admin.service.js";
import {
  defineReminderScanner,
  type DueOccurrence,
  type RecipientRef,
  type ReminderScanner,
} from "./define.js";

/**
 * The four reminders (M41 T41.5d) — the three that recover revenue, and the
 * dormant-customer nudge.
 *
 * Each is a SCANNER: a bounded query for occurrences whose anchor has come due,
 * a re-check at send time, and a message. The definitions that switch them on
 * and set their offsets are rows an operator owns.
 */

/**
 * Has this address bought anything that completed?
 *
 * "Completed", not "an order exists" — an abandoned checkout that created a
 * draft order is exactly the case the abandoned-cart rule is about, and reading
 * it as purchase history would make the rule circular (coordinator, on the
 * owner's decision).
 */
async function hasPurchased(address: string): Promise<boolean> {
  const count = await prisma.order.count({
    where: {
      OR: [{ email: address }, { phone: address }],
      paymentStatus: { in: ["PAID", "PARTIALLY_PAID"] },
    },
  });
  return count > 0;
}

/**
 * `NOT EXISTS` for a subject this reminder already claimed at this offset
 * (F-237). In the scan's own query, ahead of its `LIMIT`: the claim stays
 * PENDING while its job waits, and a scan that returned it again would spend
 * its whole batch on subjects that cannot be claimed twice.
 */
function unclaimed(
  subject: Prisma.Sql,
  subjectType: string,
  reminderKey: string,
  offsetMinutes: number,
): Prisma.Sql {
  return Prisma.sql`NOT EXISTS (
    SELECT 1 FROM notification_reminder_occurrences r
     WHERE r.reminder_key = ${reminderKey}
       AND r.subject_type = ${subjectType}
       AND r.subject_id = ${subject}
       AND r.offset_minutes = ${offsetMinutes}
  )`;
}

/** The most subjects of one person the frequency cap looks at. */
const SUBJECTS_PER_PERSON = 500;

async function recipientForAddress(
  address: string | null,
  userId: string | null,
  locale: string | null,
): Promise<RecipientRef | null> {
  if (!address) return null;
  return { address, userId, locale, hasPurchased: await hasPurchased(address) };
}

/**
 * A held piece about to go back on sale.
 *
 * This scanner ADOPTS M39 T39.4d rather than reimplementing it. The breakdown
 * specifies this reminder twice — here and there — and says plainly that
 * whichever lands first owns it; M39 landed first, and its `notifyExpiringHolds`
 * already has the part that is easy to get wrong: the dedupe key carries the
 * hold's EXTENSION COUNT, so extending a hold opens a new window with its own
 * key rather than having the second notice swallowed by the first one's.
 *
 * Two implementations of one message is exactly the outcome the note exists to
 * avoid, so what is registered here is the definition and the switch; the send
 * is M39's.
 */
export const holdExpiringScanner = defineReminderScanner({
  key: "hold_expiring",
  subjectType: "reservation",
  // Delegated wholesale: the sweep is M39's, and it does its own due-window
  // query against the shop's configured lead time — including the dedupe key
  // that carries the hold's extension count. So this scanner claims nothing.
  sweep(now) {
    return notifyExpiringHolds(now);
  },
  scan() {
    return Promise.resolve([]);
  },
  async stillDue(subjectId, now) {
    const hold = await prisma.reservation.findFirst({
      where: { id: subjectId, ...HOLDS_WITH_THEIR_OWN_END },
      select: { status: true, expiresAt: true },
    });
    // A finalised order's hold ends with the order, not on its clock (F-091).
    if (!hold) return { due: false, reason: "the hold no longer exists or ends with its order" };
    if (hold.status !== "ACTIVE") return { due: false, reason: `the hold is ${hold.status}` };
    if (hold.expiresAt <= now) return { due: false, reason: "the hold has already expired" };
    return { due: true };
  },
  recipient() {
    // The sweep addresses its own message, and nothing here is ever fired.
    return Promise.resolve(null);
  },
  message() {
    // Same reason: M39's sweep composes and sends its own message.
    return Promise.resolve(null);
  },
});

/**
 * An order that was placed and never paid.
 *
 * The anchor is when it was placed, and the offsets run after it — the last one
 * before `OrderTransition.autoAfterMinutes` cancels it, because a reminder
 * arriving after the cancellation is a reminder to pay for something that no
 * longer exists.
 */
export const orderUnpaidScanner = defineReminderScanner({
  key: "order_unpaid",
  subjectType: "order",
  async scan({ reminderKey, now, offsetMinutes, limit }) {
    const dueBefore = new Date(now.getTime() - offsetMinutes * 60_000);
    // Cancelled is what the state's CATEGORY says, never a key: a shop's own
    // `called_off` is as cancelled as the built-in one (F-244).
    // An ENTRY state is a draft at the desk: the customer has no order yet.
    const orders = await prisma.$queryRaw<{ id: string; createdAt: Date }[]>(Prisma.sql`
      SELECT o.id, o.created_at AS "createdAt"
        FROM orders o
       WHERE o.payment_status = 'PENDING'
         AND o.notifications_suppressed = false
         AND o.created_at <= ${dueBefore}
         AND o.state_key NOT IN (SELECT s.key FROM order_states s WHERE s.category = 'CANCELLED' OR s.is_entry)
         AND ${unclaimed(Prisma.sql`o.id`, "order", reminderKey, offsetMinutes)}
       ORDER BY o.created_at ASC
       LIMIT ${limit}
    `);
    return orders.map((order): DueOccurrence => ({
      subjectType: "order",
      subjectId: order.id,
      anchorAt: order.createdAt,
    }));
  },
  async subjectsOf(recipient) {
    const rows = await prisma.order.findMany({
      where: {
        OR: [
          { email: { equals: recipient.address, mode: "insensitive" } },
          { phone: recipient.address },
          ...(recipient.userId ? [{ userId: recipient.userId }] : []),
        ],
      },
      select: { id: true },
      take: SUBJECTS_PER_PERSON,
    });
    return rows.map((row) => row.id);
  },
  async recipient(subjectId) {
    const order = await prisma.order.findUnique({
      where: { id: subjectId },
      select: { email: true, phone: true, userId: true, locale: true },
    });
    return order
      ? recipientForAddress(order.email ?? order.phone, order.userId, order.locale)
      : null;
  },
  async stillDue(subjectId) {
    const order = await prisma.order.findUnique({
      where: { id: subjectId },
      select: { paymentStatus: true, notificationsSuppressed: true, stateKey: true },
    });
    if (!order) return { due: false, reason: "the order no longer exists" };
    if (order.notificationsSuppressed) return { due: false, reason: "the order is silenced" };
    // Cancelled before it was paid leaves `paymentStatus` as it was (F-244): the
    // state's category is what says so, and a state the shop retired says nothing.
    const state = await prisma.orderState.findUnique({
      where: { key: order.stateKey },
      select: { category: true, isEntry: true },
    });
    if (state?.isEntry) return { due: false, reason: "the order is still a draft" };
    if (state?.category === "CANCELLED") return { due: false, reason: "the order was cancelled" };
    // The whole point of the re-check: a payment that landed after the job was
    // queued must stop the message, and the payment path cancelling is an
    // optimisation rather than the guarantee.
    if (order.paymentStatus !== "PENDING") {
      return { due: false, reason: `the order is ${order.paymentStatus}` };
    }
    return { due: true };
  },
  async message(subjectId) {
    const order = await prisma.order.findUnique({
      where: { id: subjectId },
      select: { orderNumber: true, totalCents: true, currency: true },
    });
    if (!order) return { skip: "the order no longer exists" };
    return {
      message: {
        context: {
          orderNumber: order.orderNumber,
          formattedTotal: await formatAmountForMessage(order.totalCents, order.currency),
        },
      },
    };
  },
});

/**
 * A cart with things in it that nobody came back to.
 *
 * Non-transactional (the owner's decision, relayed 2026-08-31): an
 * abandoned-cart email is sent because we want the sale, which is the
 * definition of marketing. WHO may lawfully receive it is a recipient question
 * and not a property of the event — a previous customer under the EU soft
 * opt-in, and anybody else only with explicit consent — so it is decided per
 * recipient, at the send (`marketingBasisFor`): this scanner says only whether
 * the account has bought before.
 */
export const cartAbandonedScanner = defineReminderScanner({
  key: "cart_abandoned",
  subjectType: "cart",
  async scan({ reminderKey, now, offsetMinutes, limit }) {
    const idleSince = new Date(now.getTime() - offsetMinutes * 60_000);
    const carts = await prisma.$queryRaw<{ id: string; updatedAt: Date }[]>(Prisma.sql`
      SELECT c.id, c.updated_at AS "updatedAt"
        FROM carts c
       WHERE c.updated_at <= ${idleSince}
         AND EXISTS (SELECT 1 FROM cart_lines l WHERE l.cart_id = c.id AND NOT l.saved)
         AND ${unclaimed(Prisma.sql`c.id`, "cart", reminderKey, offsetMinutes)}
       ORDER BY c.updated_at ASC
       LIMIT ${limit}
    `);
    return carts.map((cart): DueOccurrence => ({
      subjectType: "cart",
      subjectId: cart.id,
      anchorAt: cart.updatedAt,
    }));
  },
  async subjectsOf(recipient) {
    if (!recipient.userId) return [];
    const rows = await prisma.cart.findMany({
      where: { userId: recipient.userId },
      select: { id: true },
      take: SUBJECTS_PER_PERSON,
    });
    return rows.map((row) => row.id);
  },
  async recipient(subjectId) {
    const cart = await prisma.cart.findUnique({
      where: { id: subjectId },
      select: { user: { select: { id: true, email: true, locale: true, deletedAt: true } } },
    });
    // A guest cart is identified by a cookie, not an address, so there is
    // nobody to write to unless the cart belongs to an account. A guest who
    // reached checkout has an ORDER, and that is the unpaid-order reminder.
    if (!cart?.user || cart.user.deletedAt) return null;
    return recipientForAddress(cart.user.email, cart.user.id, cart.user.locale);
  },
  async stillDue(subjectId) {
    const cart = await prisma.cart.findUnique({
      where: { id: subjectId },
      // The basket's lines: a cart holding only what was saved for later is
      // not a basket left at the till.
      select: { id: true, _count: { select: { lines: { where: { saved: false } } } } },
    });
    // Checked out or emptied: both mean the reason is gone (AC3, AC7). A
    // checked-out cart is deleted or emptied by the checkout path, so one query
    // answers both without the scanner knowing which happened.
    if (!cart) return { due: false, reason: "the cart no longer exists" };
    if (cart._count.lines === 0) return { due: false, reason: "the cart is empty" };
    return { due: true };
  },
  async message(subjectId) {
    const cart = await prisma.cart.findUnique({
      where: { id: subjectId },
      select: { _count: { select: { lines: { where: { saved: false } } } } },
    });
    if (!cart) return { skip: "the cart no longer exists" };
    return { message: { context: { itemCount: String(cart._count.lines) } } };
  },
});

/**
 * A customer who has not bought in a long time.
 *
 * Marketing wearing a transactional coat, and classified accordingly. The
 * consent gate in `notify()` is what actually stops it reaching somebody who
 * never agreed; the scan narrows it to people who HAVE bought, so the message
 * is at least about a relationship that existed.
 */
export const customerDormantScanner = defineReminderScanner({
  key: "customer_dormant",
  subjectType: "user",
  async scan({ reminderKey, now, offsetMinutes, limit }) {
    const since = new Date(now.getTime() - offsetMinutes * 60_000);
    const users = await prisma.$queryRaw<{ id: string; createdAt: Date }[]>(Prisma.sql`
      SELECT u.id, u.created_at AS "createdAt"
        FROM users u
       WHERE u.deleted_at IS NULL
         AND u.marketing_consent = true
         AND EXISTS (
           SELECT 1 FROM orders o
            WHERE o.user_id = u.id AND o.payment_status IN ('PAID', 'PARTIALLY_PAID'))
         AND NOT EXISTS (
           SELECT 1 FROM orders o
            WHERE o.user_id = u.id AND o.payment_status IN ('PAID', 'PARTIALLY_PAID')
              AND o.created_at > ${since})
         AND ${unclaimed(Prisma.sql`u.id`, "user", reminderKey, offsetMinutes)}
       ORDER BY u.created_at ASC
       LIMIT ${limit}
    `);
    return users.map((user) => ({
      subjectType: "user",
      subjectId: user.id,
      anchorAt: user.createdAt,
    }));
  },
  subjectsOf(recipient) {
    return Promise.resolve(recipient.userId ? [recipient.userId] : []);
  },
  async recipient(subjectId) {
    const user = await prisma.user.findUnique({
      where: { id: subjectId },
      select: { id: true, email: true, phone: true, locale: true, deletedAt: true },
    });
    if (!user || user.deletedAt) return null;
    const address = contactAddressOf(user);
    if (!address) return null;
    // The scan found them by a paid order, so the relationship is on record.
    return { address, userId: user.id, locale: user.locale, hasPurchased: true };
  },
  async stillDue(subjectId, now) {
    const user = await prisma.user.findUnique({
      where: { id: subjectId },
      select: {
        deletedAt: true,
        marketingConsent: true,
        orders: {
          where: { paymentStatus: { in: ["PAID", "PARTIALLY_PAID"] } },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { createdAt: true },
        },
      },
    });
    if (!user || user.deletedAt) return { due: false, reason: "the account is gone" };
    if (!user.marketingConsent) return { due: false, reason: "marketing consent withdrawn" };
    // Somebody who bought between the scan and the send is not dormant, and
    // telling them we have missed them would be worse than saying nothing.
    const last = user.orders[0]?.createdAt;
    if (last && now.getTime() - last.getTime() < 24 * 3_600_000) {
      return { due: false, reason: "the customer has bought since" };
    }
    return { due: true };
  },
  async message(subjectId) {
    const user = await prisma.user.findUnique({
      where: { id: subjectId },
      select: { firstName: true },
    });
    return { message: { context: { firstName: user?.firstName ?? "" } } };
  },
});

/**
 * A membership approaching its end (M48 T48.3c).
 *
 * The reminder that turns a lapse into a renewal, and the reason T48.3c reuses
 * M41's mechanism rather than growing a second scheduler: the dedupe guarantee
 * — one send per (subject, offset) — is exactly what stops a member being
 * reminded on every sweep for the whole week before their expiry.
 *
 * The ANCHOR is the end date and the offsets run BEFORE it, unlike the
 * order-unpaid and cart-abandoned scanners whose offsets run after their
 * anchor. `offsetMinutes` is therefore added to `now` rather than subtracted:
 * a 7-day offset means "ends within 7 days", not "ended 7 days ago".
 */
export const membershipExpiringScanner = defineReminderScanner({
  key: "membership_expiring",
  subjectType: "subscription",
  async scan({ reminderKey, now, offsetMinutes, limit }) {
    const until = new Date(now.getTime() + offsetMinutes * 60_000);
    // Inside the window and not already past it — a membership that has
    // ALREADY ended is the grace notice's business, not this one's. Nothing to
    // remind about when it renews itself: the advance CHARGE notice (T48.4c) is
    // what an auto-renewing member gets instead, and sending both would be
    // telling them the same thing twice in different words.
    const rows = await prisma.$queryRaw<{ id: string; endsAt: Date }[]>(Prisma.sql`
      SELECT s.id, s.ends_at AS "endsAt"
        FROM subscriptions s
       WHERE s.status = 'ACTIVE'
         AND s.ends_at > ${now}
         AND s.ends_at <= ${until}
         AND s.auto_renew = false
         AND ${unclaimed(Prisma.sql`s.id`, "subscription", reminderKey, offsetMinutes)}
       ORDER BY s.ends_at ASC
       LIMIT ${limit}
    `);
    return rows.map((row) => ({
      subjectType: "subscription",
      subjectId: row.id,
      anchorAt: row.endsAt,
    }));
  },
  async subjectsOf(recipient) {
    if (!recipient.userId) return [];
    const rows = await prisma.subscription.findMany({
      where: { userId: recipient.userId },
      select: { id: true },
      take: SUBJECTS_PER_PERSON,
    });
    return rows.map((row) => row.id);
  },
  async recipient(subjectId) {
    const row = await prisma.subscription.findUnique({
      where: { id: subjectId },
      select: {
        user: { select: { id: true, email: true, phone: true, locale: true, deletedAt: true } },
      },
    });
    if (!row?.user || row.user.deletedAt) return null;
    const address = contactAddressOf(row.user);
    if (!address) return null;
    // A membership is a purchase.
    return {
      address,
      userId: row.user.id,
      locale: row.user.locale,
      hasPurchased: true,
    };
  },
  async stillDue(subjectId, now) {
    const row = await prisma.subscription.findUnique({
      where: { id: subjectId },
      select: { status: true, endsAt: true, autoRenew: true },
    });
    if (!row) return { due: false, reason: "the membership no longer exists" };
    if (row.status !== "ACTIVE") return { due: false, reason: `the membership is ${row.status}` };
    // Renewed between the scan and the send: its end has moved out of the
    // window, and telling somebody their membership is about to end when they
    // have just extended it is worse than saying nothing.
    if (!row.endsAt || row.endsAt <= now) return { due: false, reason: "it has already ended" };
    if (row.autoRenew) return { due: false, reason: "it renews itself" };
    return { due: true };
  },
  // F-650: a warning that the membership is about to end is useless once it
  // has; quiet hours and the frequency cap drop it rather than defer it past
  // that moment (the scheduler asks this before it defers).
  async uselessAfter(subjectId) {
    const row = await prisma.subscription.findUnique({
      where: { id: subjectId },
      select: { endsAt: true },
    });
    return row?.endsAt ?? null;
  },
  async message(subjectId) {
    const row = await prisma.subscription.findUnique({
      where: { id: subjectId },
      select: {
        endsAt: true,
        user: { select: { firstName: true } },
        plan: { select: { name: true } },
      },
    });
    if (!row) return null;
    return {
      message: {
        context: {
          firstName: row.user.firstName ?? "",
          planName: row.plan.name,
          endsAt: row.endsAt?.toISOString().slice(0, 10) ?? "",
        },
      },
    };
  },
});

/** Every scanner the core has, which commerce contributes (M72 T72.3). */
export const reminderScanners: readonly ReminderScanner[] = [
  holdExpiringScanner,
  orderUnpaidScanner,
  cartAbandonedScanner,
  customerDormantScanner,
  membershipExpiringScanner,
];
