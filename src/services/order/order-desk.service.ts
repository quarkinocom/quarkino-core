import { DRAFT_STATE_KEY } from "./draft-state.js";
import { checkedAddressExtras } from "../account/address-extras.js";
import { randomUUID } from "node:crypto";
import { assertSpeaksForTheInstance, speaksForTheInstance } from "../authz/org-reach.js";
import { countAndCheck } from "../security/degradable-counter.js";
import {
  accountContact,
  notifyOrderPlaced,
  typedPhone,
  type OrderContact,
} from "./order-contact.js";
import { contactHeldBy, isPersonOf, mayNamePerson } from "../user/person-reach.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import {
  findOrderInOrganization,
  type OrgReach,
} from "../../repositories/order/order.repository.js";
import { Prisma } from "../../generated/prisma/client.js";
import {
  createOrder,
  findOrderById,
  DRAFT_ORDER_NUMBER_PREFIX,
  assignOrderNumber,
  orderNumberPrefix,
  updateOrder,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import { findMethodById } from "../../repositories/shipping/shipping.repository.js";
import { bookSlotAtomic } from "../../repositories/shipping/slot.repository.js";
import {
  findProductEntriesByIds,
  findProductEntriesByIdsInOrganization,
} from "../../repositories/cart/cart.repository.js";
import {
  ensureImplicitUnit,
  findUnitsForLines,
  unitForAdd,
  type LineUnit,
} from "../../repositories/catalog/product-unit.repository.js";
import {
  ensureOrderHolds,
  releaseOrderReservationForProduct,
  reserveManyForOrder,
  transferHoldToOrder,
} from "../../repositories/cart/reservation.repository.js";
import {
  findUserByEmail,
  findUserById,
  findUserByPhone,
} from "../../repositories/user/user.repository.js";
import { accountPhone, createUserForAdmin } from "../user/admin-user.service.js";
import { saveCustomerTaxProfile } from "../commerce/tax/customer-tax.service.js";
import type { MoneyCurrency } from "../../lib/money/money.js";
import { deleteIfPresent } from "../../database/claim.js";
import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import type { DiscretionaryPricing } from "./order-rules-snapshot.js";
import {
  composeOrder,
  listOrderShippingOptions,
  type AddressSnapshot,
  type OrderCompositionLine,
  type OrderCompositionShipping,
  type OrderComposition,
  type OrderShippingOptions,
} from "./order-composition.js";
import { readProduct, type ResolvedCartLine } from "../cart/cart-lines.js";
import { holdOrgWhere, type HoldScope } from "../cart/reservation-admin.service.js";
import {
  maxCouponsPerCart,
  resolveCartDiscounts,
  type DroppedCoupon,
} from "../coupon/coupon-cart.service.js";
import { claimCouponRedemption } from "../coupon/redemption.service.js";
import { findCouponByCodeInOrganization } from "../../repositories/coupon/coupon.repository.js";
import { findPublishedVersion } from "../../repositories/coupon/coupon-rulebook.repository.js";
import {
  lineKindFor,
  namedLineKind,
  requireLineKind,
  SERVICE_KIND,
  type ProductKind,
} from "../catalog/product-kind.js";
import { storedKind, type LineKind } from "../../modules/commerce/public/line-kinds.js";
import { assertMayPrice } from "./order-pricing-right.js";
import { buildPriceContext, resolvePricesFor } from "../catalog/price.service.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import {
  getCheckoutConfig,
  getFreeLineBounds,
  getOrderBackdateMaxDays,
  getOrderDeskConfig,
} from "../commerce/commerce-settings.js";
import { findTaxClassByKey } from "../../repositories/commerce/tax.repository.js";
import { permissionGranted } from "../authz/catalog.js";
import { permissionsForCapabilities } from "../authz/permission-resolver.js";
import { settleOrderWithNothingToPay } from "./order-payment-settlement.service.js";
import { assertTransitionAllowed, transitionOrder } from "./workflow/transition.service.js";
import { loadOrderWorkflow } from "./workflow/workflow.service.js";
import { actorAdminId } from "./workflow/types.js";
import type { TransitionActor } from "./workflow/types.js";
import type { CapabilitySet } from "../authz/capabilities.js";
import { toOrderDTO } from "../../models/order/order.mappers.js";
import type { OrderDTO } from "../../models/order/order.types.js";
import {
  BadRequestError,
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from "../../utils/app-error.js";
import { amountForReader } from "../currency/format-amount.js";

/**
 * The order desk (M39 T39.1b) — where an operator builds an order for someone
 * who is on the phone.
 *
 * A draft is a REAL order in a non-customer-visible state, not a fourteenth
 * boolean and not a second state machine beside the workflow. It holds its
 * pieces through the same reservation machinery a cart does, it is priced by
 * the same pipeline the storefront is priced by, and it dies — by the
 * operator's hand or by the expiry sweep — releasing everything it held.
 *
 * The failure mode the whole task is arranged around is a forgotten draft
 * holding a one-of-one piece for ever, which is why expiry ships with the draft
 * rather than after it.
 */

export { DRAFT_STATE_KEY };

/**
 * Where a line came from (M39 T39.2a): `catalogue` for a piece the shop sells,
 * `free` for one an operator typed in. A marker, never inferred from a null
 * entry id — a catalogue line whose entry was later deleted has one too.
 */
export const LINE_ORIGIN = { catalogue: "catalogue", free: "free" } as const;

export interface DraftLineInput {
  productEntryId: string;
  /** Which variant, for a product sold in several (M79, #1350). */
  productUnitId?: string | null;
  /** How many, in the unit's declared increment (M38 T38.1d). Omitted ⇒ 1. */
  quantity?: number;
}

export interface CreateDraftInput {
  /** The organisation the operator is acting as — the sale is by them (#707). */
  organizationId: string;
  /** Whose people the operator may sell to (`person-reach.ts`). */
  reach: OrgReach;
  /** An existing customer, or null for a guest draft carrying only a contact. */
  userId?: string | null;
  email?: string | null;
  phone?: string | null;
  lines: DraftLineInput[];
  /** What the operator may sell beyond the published catalogue (F-084). */
  seller?: DeskSeller;
  /**
   * The language the SALE is happening in (M39 T39.1h) — the language of the
   * call, not of the operator's panel. A guest desk order has no account to
   * read a preference from, so without this its receipt goes out in the shop
   * default because nobody wrote down what was actually spoken.
   */
  locale?: string | null;
  /**
   * The operator opening it, from the acting session and never from a request
   * body (F-515): "my open drafts" is `createdBy` on the order list.
   */
  createdByAdminId?: string | null;
}

/** A draft's provisional number — never from the shop's own sequence. */
function draftOrderNumber(): string {
  return `${DRAFT_ORDER_NUMBER_PREFIX}${randomUUID()}`;
}

/**
 * The draft an operator is working on, or a 404 / 409 saying why not.
 *
 * "Not a draft" is deliberately a different answer from "no such order": an
 * operator who typed a real order's id needs to be told that, not sent looking
 * for an id that exists.
 */
export async function loadDraft(orderId: string, access: OrgReach): Promise<OrderWithDetail> {
  // The desk's single narrowing point (#1052). Every mutator below reaches an
  // order through here or through `recomputeDraft`, which reaches here too, so
  // the organisation clause is written once and the compiler carries the
  // requirement out to each public entry.
  const order = await findOrderInOrganization(orderId, access);
  if (!order) throw new NotFoundError({ messageKey: "order_desk.draft_not_found" });
  if (order.stateKey !== DRAFT_STATE_KEY) {
    throw new ConflictError({ messageKey: "order_desk.not_a_draft" });
  }
  return order;
}

/**
 * The version the caller read, or a refusal (M39 T39.1i).
 *
 * `undefined` is refused rather than treated as "latest" (AC7). A client that
 * forgot to send one is not a client that wants whatever is there — it is a
 * client whose concurrency check silently stopped working, and defaulting it
 * away would make the whole mechanism decorative.
 */
export function assertDraftVersion(order: OrderWithDetail, expected: number | undefined): void {
  if (expected === undefined || !Number.isInteger(expected)) {
    throw new ValidationError(
      { version: "order_desk.version_required" },
      { messageKey: "order_desk.version_required" },
    );
  }
  if (expected !== order.version) {
    throw new ConflictError({
      messageKey: "order_desk.version_stale",
      params: { expected, actual: order.version },
    });
  }
}

/** Loads a draft for a change by a caller who read `expectedVersion`. */
async function loadDraftAt(
  orderId: string,
  access: OrgReach,
  expectedVersion: number | undefined,
): Promise<OrderWithDetail> {
  const order = await loadDraft(orderId, access);
  assertDraftVersion(order, expectedVersion);
  return order;
}

/**
 * CLAIMS the version the caller is holding, inside the change's transaction.
 *
 * A guarded conditional update, not a read followed by a decision — the
 * difference is the whole mechanism. Two operators who both read version 3 and
 * both act on it will both pass a read-then-compare check and both write, which
 * is the last-write-wins this exists to prevent; only one of them can win
 * `UPDATE … WHERE version = 3`.
 *
 * It moves WITH the change or not at all (F-119). It used to be claimed first,
 * before the permission and the body were asked, so every refusal left the
 * caller holding a stale version and their corrected request was refused too.
 */
async function claimDraftVersion(
  tx: Prisma.TransactionClient,
  order: Pick<OrderWithDetail, "id" | "version">,
): Promise<void> {
  const { count } = await tx.order.updateMany({
    where: { id: order.id, version: order.version, stateKey: DRAFT_STATE_KEY },
    data: { version: { increment: 1 } },
  });
  if (count === 0) {
    const now = await tx.order.findUnique({
      where: { id: order.id },
      select: { version: true },
    });
    throw new ConflictError({
      messageKey: "order_desk.version_stale",
      params: { expected: order.version, actual: now?.version ?? -1 },
    });
  }
}

/** What the operator building a draft may put on it beyond the published catalogue. */
export interface DeskSeller {
  mayAddUnpublished: boolean;
}

/** An operator who may sell the published catalogue only: the default when nothing says more. */
const PUBLISHED_ONLY: DeskSeller = { mayAddUnpublished: false };

/** What the desk needs to know about one catalogue entry to put it on a draft. */
interface ResolvedDraftLine {
  /** Its kind resolved: a piece whose kind's module is off never gets this far. */
  composition: OrderCompositionLine & { lineKind: LineKind };
  productUnitId: string | null;
  title: string;
  reference: string | null;
}

/**
 * Turns entry ids into priced lines through the SAME resolver the storefront
 * prices a basket with — never a second price lookup, or a desk order and a
 * storefront order would disagree about what a piece costs.
 */
async function resolveDraftLines(
  lines: DraftLineInput[],
  /**
   * The ORDER's organisation (#1115). A product id here was typed by an
   * operator, and one belonging to another organisation is refused exactly as
   * an unknown one is — `piece_not_sellable`, naming the id they sent.
   */
  organizationId: string,
  /**
   * Whether the operator may sell an unpublished piece (`order_desk.unpublished.create`,
   * D39.3). The look-up hides one from an operator without it, and the line is
   * where that right is asked again (F-084): an id typed by hand is no way round it.
   */
  seller: DeskSeller,
  /**
   * Whose prices these are (F-514): the draft's customer, so a customer of a
   * price group is quoted the group's price at creation, as every later read
   * quotes it. Null for a guest.
   */
  userId: string | null,
): Promise<ResolvedDraftLine[]> {
  if (lines.length === 0) throw new BadRequestError({ messageKey: "order_desk.lines_required" });

  const rows = await findProductEntriesByIdsInOrganization(
    lines.map((line) => line.productEntryId),
    organizationId,
  );
  const byId = new Map(rows.map((row) => [row.id, row]));

  // Which unit each line is (#1350), before anything is priced: a variant has
  // its own price, so the unit decides what the resolver is asked.
  const chosen: (LineUnit | null)[] = [];
  for (const line of lines) {
    const row = byId.get(line.productEntryId);
    if (!row || row.deletedAt || (row.status !== "PUBLISHED" && !seller.mayAddUnpublished)) {
      throw new ValidationError(
        { productEntryId: "order_desk.piece_not_sellable" },
        { messageKey: "order_desk.piece_not_sellable", params: { reference: line.productEntryId } },
      );
    }
    const unit = await unitForAdd(row.id, line.productUnitId ?? null);
    if (!unit.ok) {
      // The refusal the cart gives, for the reason it gives it: the server
      // never picks a size on anyone's behalf (D79.6).
      if (unit.reason === "required") {
        throw new ValidationError(
          { productUnitId: "cart.variant_required" },
          { messageKey: "cart.variant_required" },
        );
      }
      // A unit of another product, an unknown one, or one retired from sale.
      throw new ValidationError(
        { productUnitId: "order_desk.piece_not_sellable" },
        { messageKey: "order_desk.piece_not_sellable", params: { reference: row.title } },
      );
    }
    chosen.push(unit.unit);
  }
  const variantOf = (index: number) => {
    const unit = chosen[index];
    return unit && !unit.isImplicit ? unit : null;
  };

  const priceCtx = await buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, userId });
  const prices = await resolvePricesFor(
    lines.map((line, index) => {
      const row = byId.get(line.productEntryId)!;
      const variant = variantOf(index);
      return {
        id: row.id,
        data: (row.data ?? {}) as Record<string, unknown>,
        ...(variant ? { productUnitId: variant.id } : {}),
        key: draftLineKey(row.id, variant?.id ?? null),
      };
    }),
    priceCtx,
  );

  const resolved: ResolvedDraftLine[] = [];
  for (const [index, line] of lines.entries()) {
    const row = byId.get(line.productEntryId)!;
    const variant = variantOf(index);
    const key = draftLineKey(row.id, variant?.id ?? null);
    const price = prices.get(key);
    if (!price) {
      throw new ValidationError(
        { productEntryId: "order_desk.piece_not_sellable" },
        { messageKey: "order_desk.piece_not_sellable", params: { reference: row.title } },
      );
    }
    const { kind } = readProduct(row);
    // A piece whose kind's module is off cannot go on a draft (M76 T76.5 AC3).
    const lineKind = requireLineKind(kind);
    // A product without variants is sold as its own unit, minted here where
    // nothing has yet; a variant is the unit the operator named.
    const unit = variant ?? (lineKind.holdsStock ? await ensureImplicitUnit(row.id) : null);
    const data = (row.data ?? {}) as { reference?: unknown };
    resolved.push({
      composition: {
        id: key,
        productEntryId: row.id,
        quantity: Math.max(1, line.quantity ?? 1),
        unitPriceMinor: price.amountMinor,
        kind,
        lineKind,
      },
      productUnitId: unit?.id ?? null,
      title: row.title,
      // A variant is found by its own code where it has one.
      reference: variant?.code ?? (typeof data.reference === "string" ? data.reference : null),
    });
  }
  return resolved;
}

/** What a draft line is priced and held under: its product, and its variant where it has one. */
const draftLineKey = (productEntryId: string, variantId: string | null): string =>
  variantId ? `${productEntryId}:${variantId}` : productEntryId;

/** The piece a resolved line holds: the unit it names, of its product. */
const pieceOfLine = (line: ResolvedDraftLine) => ({
  productEntryId: line.composition.productEntryId!,
  productUnitId: line.productUnitId,
  // How many of a counted unit the draft holds (#8: F-092).
  quantity: line.composition.quantity,
});

/**
 * Whom a draft for this account goes to (#68). Whoever speaks for the instance
 * gets the account's own contact, or, where it has none, the one they typed. An
 * operator of one organisation gets the one their organisation holds, or gives
 * one: an order written with the account's address or number would show it to
 * them.
 */
async function draftContactOf(
  userId: string,
  reach: OrgReach,
  typed: OrderContact,
): Promise<OrderContact> {
  const missing = () => new NotFoundError({ messageKey: "order_desk.customer_not_found" });
  if (speaksForTheInstance(reach)) {
    if (!(await findUserById(userId))) throw missing();
    const own = await accountContact(userId, typed.email);
    return { email: own?.email ?? null, phone: typed.phone ?? own?.phone ?? null };
  }
  if (!(await isPersonOf(userId, reach.organizationId))) throw missing();
  const held = await contactHeldBy(reach.organizationId, userId);
  const email = typed.email ?? held.email;
  if (email) return { email, phone: typed.phone };
  return { email: null, phone: typed.phone ?? held.phone };
}

/**
 * Opens a draft: prices it through the shared pipeline, writes it in the draft
 * state, and holds every stock-bearing piece — all in ONE transaction.
 *
 * All-or-nothing is the property that matters (AC6). The holds are taken inside
 * `createOrder`'s own transaction through its `afterCreate` hook, so a piece
 * someone else took a moment ago rolls the order row back with it: the operator
 * gets a 409 and there is no half-built draft holding half a basket.
 */
export async function createDraftOrder(input: CreateDraftInput): Promise<OrderDTO> {
  const typed = {
    email: input.email?.trim().toLowerCase() || null,
    phone: await typedPhone(input.phone),
  };
  const contact = input.userId ? await draftContactOf(input.userId, input.reach, typed) : typed;
  if (!contact.email && !contact.phone)
    throw new BadRequestError({ messageKey: "order_desk.email_required" });

  // AC4 — a guest DESK order is refused for the same reason and with the same
  // keyed error the storefront raises. The desk does not get to be a way round
  // a shop's own rule about who may buy without an account.
  if (!input.userId) {
    const { guestEnabled } = await getCheckoutConfig();
    if (!guestEnabled) throw new ForbiddenError({ messageKey: "checkout.signin_required" });
  }

  const lines = await resolveDraftLines(
    input.lines,
    input.organizationId,
    input.seller ?? PUBLISHED_ONLY,
    input.userId ?? null,
  );
  const priceCtx = await buildPriceContext({
    typeKey: PRODUCT_TYPE_KEY,
    userId: input.userId ?? null,
  });

  // No address, no method, no coupon yet — a draft starts as a basket and grows
  // (T39.1f). The pipeline is happy to price one, which is the point of it
  // taking an explicit input rather than a cart.
  const composition = await composeOrder({
    userId: input.userId ?? null,
    currency: priceCtx.currency,
    priceContext: priceCtx,
    lines: lines.map((line) => line.composition),
    discountMinor: 0,
    couponCodes: [],
    // A draft may not have a destination yet; finalisation re-composes with the
    // requirement back on, so the gate has moved in time, not away.
    requireShippingSelection: false,
  });

  // 🔴 #1059. `getOrderDeskConfig()` was called with NO type key, so the draft
  // window could only ever be the panel DEFAULT: a rule written on the product
  // type resolved and then went nowhere. Every sibling reader on this surface
  // already passes `PRODUCT_TYPE_KEY` — a field nothing can reach is not a
  // writer, so making the key settable and leaving this call bare would have
  // been half the repair.
  const [checkout, desk] = await Promise.all([
    getCheckoutConfig(),
    getOrderDeskConfig(PRODUCT_TYPE_KEY),
  ]);
  const expiresAt = new Date(Date.now() + desk.draftTtlHours * 60 * 60 * 1000);
  const holdable = lines.filter((line) => line.composition.lineKind.holdsStock).map(pieceOfLine);

  const { money } = composition;
  return toOrderDTO(
    await createOrder(
      {
        organizationId: input.organizationId,
        userId: input.userId ?? null,
        email: contact.email,
        phone: contact.phone,
        locale: input.locale ?? null,
        // A draft is NOT the workflow's initial state: it is a second way in.
        stateKey: DRAFT_STATE_KEY,
        workflowVersion: composition.workflowVersion,
        // T63.5 AC 6 — the desk and the storefront take the same value
        // from the same composition. Two paths to one answer is the shape
        // M39's money powers were separated to avoid.
        priorityHandling: composition.priorityHandling,
        orderNumber: draftOrderNumber(),
        expiresAt,
        createdByAdminId: input.createdByAdminId ?? null,
        currency: priceCtx.currency.code,
        subtotalCents: money.subtotalMinor,
        discountCents: money.discountMinor,
        shippingCents: money.shippingMinor,
        totalCents: money.totalMinor,
        netCents: money.netMinor,
        vatCents: money.taxMinor,
        shippingVatInclusive: checkout.shippingVatInclusive,
        taxBreakdown: money.breakdown as unknown as Prisma.InputJsonValue,
        taxSnapshot: composition.taxSnapshot as unknown as Prisma.InputJsonValue,
        // The rules snapshot is deliberately NOT written here: it is frozen at
        // FINALISATION, from the values in force then (T39.1g AC8). A snapshot
        // taken now would record rates a week before the sale happened.
        giftPackaging: false,
        deliveryType: composition.shipping.deliveryType,
        // Consent is recorded by the operator at finalisation and never
        // inferred (T39.1g AC6) — a draft has none.
        consentAcceptedAt: null,
        consentDocVersion: null,
        lines: lines.map((line) => ({
          productEntryId: line.composition.productEntryId,
          productUnitId: line.productUnitId,
          quantity: line.composition.quantity,
          title: line.title,
          reference: line.reference,
          unitPriceCents: line.composition.unitPriceMinor,
          kind: line.composition.kind,
          netCents: composition.lineMoney.get(line.composition.id)?.netMinor ?? null,
          taxCents: composition.lineMoney.get(line.composition.id)?.taxMinor ?? null,
          taxClassKey: composition.lineMoney.get(line.composition.id)?.taxClassKey ?? null,
        })),
      },
      {
        afterCreate: async (tx, order) => {
          const unavailable = await reserveManyForOrder(holdable, order.id, expiresAt, tx);
          if (unavailable) {
            throw new ConflictError({
              messageKey: "order_desk.piece_unavailable",
              params: { reference: unavailable },
            });
          }
        },
      },
    ),
  );
}

/**
 * The operator gives up on a draft. Everything it was holding goes back on the
 * shelf and the order lands in a terminal cancelled state — through the
 * workflow's own `abandon_draft` edge, so the release is the same effect a
 * cancelled checkout runs rather than a second implementation of it.
 */
export async function abandonDraftOrder(
  orderId: string,
  actor: TransitionActor,
  access: OrgReach,
  reason?: string | null,
  expectedVersion?: number,
): Promise<OrderDTO> {
  // The expiry sweep acts as the SYSTEM and has no version to echo, so it is
  // exempt — there is no concurrent operator to protect it from.
  const draft = await loadDraft(orderId, access);
  if (actor.kind !== "system") assertDraftVersion(draft, expectedVersion);
  const workflow = await loadOrderWorkflow();
  const edge = workflow.transitionsFrom
    .get(DRAFT_STATE_KEY)
    ?.find((transition) => transition.key === "abandon_draft");
  if (!edge) throw new ConflictError({ messageKey: "order.transition_refused" });

  const { order } = await transitionOrder(orderId, edge.toKey, actor, {
    // The operator's reason, when they gave one, is the note (#312).
    messageKey: "order.event.draft_abandoned",
    note: reason ?? null,
    // The customer never saw the draft, so there is nothing to tell them about.
    notifyUser: false,
    reason: reason ?? null,
  });
  return toOrderDTO(order);
}

/**
 * Kills every draft whose expiry has passed (the scheduled sweep, AC4).
 *
 * Each draft dies in its own transition so one failure does not block the rest,
 * and the whole thing is idempotent: a second run finds nothing in the draft
 * state with an expiry in the past, because the first run moved them all to
 * cancelled. Returns how many were expired.
 */
export async function expireStaleDrafts(now: Date = new Date()): Promise<number> {
  const stale = await prisma.order.findMany({
    where: { stateKey: DRAFT_STATE_KEY, expiresAt: { lte: now } },
    select: { id: true },
  });
  let expired = 0;
  for (const draft of stale) {
    // One draft that cannot be abandoned (moved on meanwhile, a refusing guard)
    // is logged and left for the next run; it must not hold back the holds of
    // every draft behind it (F-202).
    try {
      await abandonDraftOrder(
        draft.id,
        { kind: "system", reason: "draft-expiry" },
        // The expiry sweep selected these ids itself, acting as the system, so
        // its reach is every organisation — stated rather than defaulted.
        { organizationId: ROOT_ORGANIZATION_ID, orgScope: "all_orgs" },
        "The draft expired before it was finalised.",
      );
      expired += 1;
    } catch (error) {
      logger.error({ err: error, orderId: draft.id }, "an expired draft could not be abandoned");
    }
  }
  return expired;
}

/* -------------------------------------------------------------------------- */
/*  Line management and full recomputation (M39 T39.1c)                        */
/* -------------------------------------------------------------------------- */

/**
 * The rule this half of the desk is built on: **recompute everything, never
 * patch a total.**
 *
 * The temptation is to adjust the order's figures incrementally when a line
 * moves — it is obviously faster. It is also wrong, for the reason Quark's
 * `OrderRefresher` ended up recomputing the whole order too: a discount
 * allocation, a tax re-resolution and a shipping re-quote all interact, and an
 * incremental path eventually produces an order whose lines do not sum to its
 * total. That order then prints an invoice nobody can reconcile.
 *
 * So every mutation re-runs the T39.1a pipeline over the draft's ENTIRE input
 * and rewrites the order's money and every line's money together, in one
 * transaction. If it is slow, make it fast — do not make it partial.
 */

/** What a draft's money is computed from: the row as it is, or as a change would leave it. */
type DraftState = Pick<
  OrderWithDetail,
  | "id"
  | "userId"
  | "organizationId"
  | "priceLocked"
  | "shipTo"
  | "shippingMethodId"
  | "shippingMethodKey"
  | "deliverySlotId"
  | "deliveryDate"
  | "deliveryFormAnswers"
  | "manualDiscountCents"
  | "manualDiscountRequestedCents"
> & {
  lines: DraftStateLine[];
  coupons: Pick<OrderWithDetail["coupons"][number], "couponId" | "rulebookVersionId">[];
};
type DraftStateLine = Pick<
  OrderWithDetail["lines"][number],
  | "id"
  | "productEntryId"
  | "productUnitId"
  | "quantity"
  | "title"
  | "unitPriceCents"
  | "overriddenUnitPriceCents"
  | "kind"
  | "origin"
  | "taxClassKey"
>;

/** Rebuilds the composition input from what the draft holds. */
async function compositionInputFor(order: DraftState) {
  const priceCtx = await buildPriceContext({
    typeKey: PRODUCT_TYPE_KEY,
    userId: order.userId,
  });

  // Catalogue lines are RE-PRICED from the catalogue on every recompute, which
  // is what makes the draft follow a campaign that started an hour ago. A line
  // with no catalogue origin keeps the price it was given.
  const entryIds = order.lines
    .map((line) => line.productEntryId)
    .filter((id): id is string => id !== null);
  const rows = await findProductEntriesByIds(entryIds);
  const byId = new Map(rows.map((row) => [row.id, row]));
  // Each line is priced as the unit it names (#1350): a variant has its own
  // price, and two sizes of one product are two lines.
  const units = await findUnitsForLines(
    order.lines.map((line) => line.productUnitId).filter((id): id is string => id !== null),
  );
  const variantOf = (line: { productUnitId: string | null }) => {
    const unit = line.productUnitId ? units.get(line.productUnitId) : undefined;
    return unit && !unit.isImplicit ? unit : null;
  };
  const prices = await resolvePricesFor(
    order.lines.flatMap((line) => {
      const row = line.productEntryId ? byId.get(line.productEntryId) : undefined;
      if (!row) return [];
      const variant = variantOf(line);
      return [
        {
          id: row.id,
          data: (row.data ?? {}) as Record<string, unknown>,
          ...(variant ? { productUnitId: variant.id } : {}),
          key: line.id,
        },
      ];
    }),
    priceCtx,
  );

  const lines: OrderCompositionLine[] = order.lines.map((line) => {
    const live = prices.get(line.id)?.amountMinor;
    return {
      id: line.id,
      productEntryId: line.productEntryId,
      quantity: line.quantity,
      // An agreed price wins over the catalogue's (M39 T39.3a). The catalogue
      // price is still written to `unitPriceCents` below, so both the asked and
      // the agreed price survive on the row.
      //
      // A PRICE-LOCKED draft keeps what it was quoted at (M39 T39.1i): the live
      // catalogue price is ignored, and tax, shipping and the totals still
      // recompute against the frozen figure. That is the whole distinction — the
      // lock freezes the PRICES, not the arithmetic on them.
      unitPriceMinor:
        line.overriddenUnitPriceCents ??
        (order.priceLocked ? line.unitPriceCents : (live ?? line.unitPriceCents)),
      kind: line.kind,
      // A draft cannot be priced with a line whose kind's module is off: its
      // place of supply is the kind's to say (M76 T76.5 AC3).
      lineKind: requireLineKind(line.kind),
      // A FREE line's tax class is an INPUT — the operator chose it, and it is
      // what the line must be charged under (M39 T39.2a). A catalogue line's
      // `taxClassKey` is an OUTPUT of the last computation, so feeding it back
      // in would freeze whatever the shop's default happened to be that day.
      ...(line.origin === LINE_ORIGIN.free && line.taxClassKey
        ? { taxClassKey: line.taxClassKey }
        : {}),
    };
  });

  // A line whose piece has gone, or has been taken by somebody else, is noted
  // here and flagged on the row below — never dropped.
  const unavailable = new Set(
    order.lines
      .filter((line) => {
        if (!line.productEntryId) return false;
        const row = byId.get(line.productEntryId);
        if (!row || row.deletedAt) return true;
        const { availability: ofProduct, kind } = readProduct(row);
        const lineKind = lineKindFor(kind);
        // A size is sold or retired on its own; the product's word is the best of them.
        const variant = variantOf(line);
        if (variant?.retiredAt) return true;
        const availability = variant?.availability ?? ofProduct;
        // A piece re-typed to a kind no enabled module answers to has gone too.
        return lineKind === undefined || (lineKind.holdsStock && availability === "sold");
      })
      .map((line) => line.id),
  );

  // What the CATALOGUE says today, keyed by line — so a recomputation can keep
  // `unitPriceCents` honest even on a line whose price has been overridden.
  const cataloguePrice = new Map<string, number>();
  if (!order.priceLocked) {
    for (const line of order.lines) {
      const live = prices.get(line.id)?.amountMinor;
      if (live !== undefined) cataloguePrice.set(line.id, live);
    }
  }

  return { priceCtx, lines, unavailable, cataloguePrice };
}

/** A draft as the desk hands it back, with the codes this pass took off it (F-117). */
export type DraftOrder = OrderWithDetail & {
  couponsDropped: DroppedCoupon[];
  /** What stops this draft being priced as it stands (F-513); empty when nothing does. */
  problems: DraftProblem[];
};

/** One reason a draft could not be re-priced: a key the catalogue words, and the fields it is about. */
export interface DraftProblem {
  key: string;
  params?: Record<string, string | number>;
  fields: string[];
}

/** The codes' part of a draft, through the SAME evaluator a cart uses (T39.1f). */
function draftDiscounts(order: DraftState, lines: OrderCompositionLine[], currency: MoneyCurrency) {
  const shipTo = order.shipTo as AddressSnapshot | null;
  return resolveCartDiscounts(
    { userId: order.userId, organizationId: order.organizationId, coupons: order.coupons },
    lines.map((line) => couponLineFor(order, line)),
    currency,
    // Where the draft is actually going (M54 T54.7), and its country (#746): a
    // desk order HAS an address, so the destination and `COUNTRY` gates are
    // answered from it rather than from the customer's default address.
    { divisionId: shipTo?.divisionId ?? null, countryCode: shipTo?.countryCode ?? null },
  );
}

/** What the operator took off, as they asked for it (F-121). */
const requestedDiscountOf = (order: DraftState): number =>
  Math.max(0, order.manualDiscountRequestedCents ?? order.manualDiscountCents);

const draftShippingOf = (order: DraftState): OrderCompositionShipping => ({
  // A free-shipping code means the fee is ZERO, not that the method is gone:
  // the courier still has to be chosen and quoted, and the code takes the quote
  // away afterwards.
  methodId: order.shippingMethodId ?? undefined,
  methodKey: order.shippingMethodKey,
  address: (order.shipTo as AddressSnapshot | null) ?? null,
  deliverySlotId: order.deliverySlotId,
  deliveryDate: order.deliveryDate,
  // The stored answers (F-204): without them a courier with a required question
  // refused every pass after the one that chose it.
  deliveryFormAnswers: (order.deliveryFormAnswers as Record<string, unknown> | null) ?? null,
});

/** A draft's money, computed and not written. Reads only. */
async function planDraft(order: DraftState) {
  const { priceCtx, lines, unavailable, cataloguePrice } = await compositionInputFor(order);
  // A code that has stopped applying is detached rather than silently
  // contributing zero — the self-healing the cart read has had since T29.12.
  const discounts = await draftDiscounts(order, lines, priceCtx.currency);

  // The ORDER OF APPLICATION, documented and implemented (T39.3a AC3): a code
  // takes its entitlement first, and the operator's own judgement applies to
  // what is left. The other way round, a percentage code would quietly take a
  // share of the operator's discretion as well.
  const couponPart = discounts.discountMinor;
  const composition = await composeOrder({
    userId: order.userId,
    currency: priceCtx.currency,
    priceContext: priceCtx,
    lines,
    discountMinor: couponPart + requestedDiscountOf(order),
    couponCodes: discounts.applied.map((applied) => applied.couponCode),
    freeShipping: discounts.freeShipping,
    shipping: draftShippingOf(order),
    // A draft may not have chosen a courier yet; finalisation re-composes with
    // the requirement back on, so the gate has moved in time, not away.
    requireShippingSelection: false,
  });
  return {
    composition,
    unavailable,
    discounts,
    extra: {
      couponCode: discounts.applied[0]?.couponCode ?? null,
      cataloguePrice,
      // Never more than actually came off. `computeOrderMoney` clamps a discount
      // to the goods it is discounting, so an operator who typed more than the
      // order is worth gets the order to zero — and the column says what was
      // taken (AC6). What was ASKED for is kept beside it, so the agreed amount
      // comes back when the goods grow again (F-121).
      manualDiscountCents: Math.max(0, composition.money.discountMinor - couponPart),
    },
  };
}

type DraftPlan = Awaited<ReturnType<typeof planDraft>>;

async function writePlan(
  tx: Prisma.TransactionClient,
  orderId: string,
  plan: DraftPlan,
  newLineId?: string,
): Promise<void> {
  if (plan.discounts.dropped.length > 0) {
    await tx.orderCoupon.deleteMany({
      where: { orderId, couponId: { in: plan.discounts.dropped.map((drop) => drop.couponId) } },
    });
  }
  await writeComposition(tx, orderId, plan.composition, plan.unavailable, plan.extra, newLineId);
}

async function refreshedDraft(
  orderId: string,
  couponsDropped: DroppedCoupon[],
): Promise<DraftOrder> {
  const refreshed = await findOrderById(orderId);
  if (!refreshed) throw new NotFoundError({ messageKey: "order_desk.draft_not_found" });
  return { ...refreshed, couponsDropped, problems: [] };
}

/**
 * Re-prices a draft end to end and rewrites its money, in one transaction.
 *
 * Nothing is patched: the order's totals and every line's `netCents`,
 * `taxCents` and `taxClassKey` are written together, so the lines always sum to
 * the order. A throw anywhere inside leaves the draft with exactly the money it
 * had before (AC5).
 *
 * Written only onto the version it was computed from. A colleague's change, or
 * their finalisation, that lands in between has its own money, and this pass
 * was computed without it.
 */
export async function recomputeDraft(orderId: string, access: OrgReach): Promise<DraftOrder> {
  const order = await loadDraft(orderId, access);
  let plan: DraftPlan;
  try {
    plan = await planDraft(order);
  } catch (error) {
    // 🔒 A read does not fail on what is wrong with the draft (F-513). A shipping
    // choice that no longer prices (the courier was switched off, the address
    // left its zone) answered 400 or 422 from the page where it would be
    // changed. The draft comes back as it is stored, its problems listed, and
    // `PUT .../shipping` stays reachable with the version it shows.
    if (error instanceof AppError && (error.statusCode === 400 || error.statusCode === 422)) {
      const fields = (error.details as { fields?: Record<string, unknown> } | undefined)?.fields;
      return {
        ...order,
        couponsDropped: [],
        problems: [
          {
            key: error.messageKey ?? error.code,
            ...(error.messageParams ? { params: error.messageParams } : {}),
            fields: fields ? Object.keys(fields) : [],
          },
        ],
      };
    }
    throw error;
  }
  const written = await prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, version: order.version, stateKey: DRAFT_STATE_KEY },
      data: { version: order.version },
    });
    if (count === 0) return false;
    await writePlan(tx, orderId, plan);
    return true;
  });
  return refreshedDraft(orderId, written ? plan.discounts.dropped : []);
}

/** The id a line has in a plan before it has a row. */
const NEW_LINE = "new-line";

/**
 * Every change of a draft: computed first, then written WITH its money and the
 * claim of the version, in one transaction (F-119, F-122).
 *
 * `next` is what the draft would be, and the money is computed from that before
 * anything is written. So a change that cannot be priced, or is refused, or
 * loses to a colleague, leaves the lines, the holds, the totals and the
 * caller's version exactly as they were. Every mutating desk operation goes
 * through here, which is the only way a rule like this stays true.
 */
async function changeDraft(
  order: OrderWithDetail,
  next: Partial<DraftState>,
  /** Writes the change; answers with the id of the line it added, if it did. */
  write: (tx: Prisma.TransactionClient) => Promise<string | void>,
  /** A last word on the computed result, before anything is written. */
  check?: (plan: DraftPlan) => void,
): Promise<DraftOrder> {
  const plan = await planDraft({ ...order, ...next });
  check?.(plan);
  await prisma.$transaction(async (tx) => {
    await claimDraftVersion(tx, order);
    const newLineId = await write(tx);
    await writePlan(tx, order.id, plan, newLineId ?? undefined);
  });
  return refreshedDraft(order.id, plan.discounts.dropped);
}

/**
 * A draft line in the shape the coupon evaluator speaks.
 *
 * The evaluator reads `productId`, `lineTotalMinor` and `quantity`, but
 * the type is the cart's, so the rest is filled from the order line rather than
 * invented — a free line (T39.2a) has no product and is deliberately left out
 * of a coupon's basket, which is where a code would otherwise discount a
 * commission the operator just typed in.
 */
function couponLineFor(order: DraftState, line: OrderCompositionLine): ResolvedCartLine {
  const row = order.lines.find((candidate) => candidate.id === line.id);
  return {
    productId: line.productEntryId ?? line.id,
    title: row?.title ?? "",
    slug: "",
    unitPriceMinor: line.unitPriceMinor,
    lineTotalMinor: line.unitPriceMinor * line.quantity,
    compareAtMinor: null,
    onSale: false,
    availability: "in_stock",
    kind: line.kind,
    lineKind: line.lineKind ?? requireLineKind(line.kind),
    productUnitId: row?.productUnitId ?? null,
    lineKey: line.id,
    quantity: line.quantity,
  };
}

/** The single write: the order's money and every line's, together. */
async function writeComposition(
  tx: Prisma.TransactionClient,
  orderId: string,
  composition: OrderComposition,
  unavailable: ReadonlySet<string>,
  extra: {
    couponCode: string | null;
    cataloguePrice: ReadonlyMap<string, number>;
    manualDiscountCents: number;
  },
  newLineId?: string,
): Promise<void> {
  const { money } = composition;
  await tx.order.update({
    where: { id: orderId },
    data: {
      couponCode: extra.couponCode,
      manualDiscountCents: extra.manualDiscountCents,
      shippingMethodTitle: composition.shipping.methodTitle,
      shippingCourier: composition.shipping.method?.courier ?? null,
      subtotalCents: money.subtotalMinor,
      discountCents: money.discountMinor,
      shippingCents: money.shippingMinor,
      totalCents: money.totalMinor,
      netCents: money.netMinor,
      vatCents: money.taxMinor,
      taxBreakdown: money.breakdown as unknown as Prisma.InputJsonValue,
      taxSnapshot: composition.taxSnapshot as unknown as Prisma.InputJsonValue,
      deliveryType: composition.shipping.deliveryType,
    },
  });
  for (const line of composition.money.lines) {
    const catalogue = extra.cataloguePrice.get(line.id);
    await tx.orderLine.update({
      where: { id: line.id === NEW_LINE && newLineId ? newLineId : line.id },
      data: {
        netCents: line.netMinor,
        taxCents: line.taxMinor,
        taxClassKey: line.taxClassKey,
        unavailableAt: unavailable.has(line.id) ? new Date() : null,
        // `unitPriceCents` keeps saying what the CATALOGUE says — following
        // it even on a line whose price has been overridden, so the agreed
        // price and the price it was agreed against are both current and both
        // readable (T39.3a AC2).
        ...(catalogue === undefined ? {} : { unitPriceCents: catalogue }),
      },
    });
  }
}

/**
 * Puts one more piece on a draft.
 *
 * The hold comes FIRST and the recomputation second (AC2): a piece somebody
 * else took a moment ago must leave the draft byte-identical to before the
 * call, and taking the hold inside the same transaction as the line is what
 * makes that true rather than hoped for.
 */
export async function addDraftLine(
  orderId: string,
  input: DraftLineInput,
  access: OrgReach,
  expectedVersion?: number,
  seller: DeskSeller = PUBLISHED_ONLY,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);
  const [resolved] = await resolveDraftLines([input], order.organizationId, seller, order.userId);
  if (!resolved) throw new BadRequestError({ messageKey: "order_desk.lines_required" });

  const expiresAt = order.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000);
  return changeDraft(order, withNewLine(order, catalogueLineOf(resolved)), async (tx) => {
    if (resolved.composition.lineKind.holdsStock) {
      const unavailable = await reserveManyForOrder(
        [pieceOfLine(resolved)],
        orderId,
        expiresAt,
        tx,
      );
      if (unavailable) {
        throw new ConflictError({
          messageKey: "order_desk.piece_unavailable",
          params: { reference: resolved.reference ?? resolved.title },
        });
      }
    }
    const { id } = await tx.orderLine.create({
      data: { orderId, reference: resolved.reference, ...catalogueLineOf(resolved) },
      select: { id: true },
    });
    return id;
  });
}

/** The columns of a catalogue line, as the row and as the plan both take them. */
function catalogueLineOf(resolved: ResolvedDraftLine) {
  return {
    productEntryId: resolved.composition.productEntryId,
    productUnitId: resolved.productUnitId,
    quantity: resolved.composition.quantity,
    title: resolved.title,
    unitPriceCents: resolved.composition.unitPriceMinor,
    kind: resolved.composition.kind,
    origin: LINE_ORIGIN.catalogue,
  };
}

/** The draft with one line more, which has no row yet. */
function withNewLine(
  order: DraftState,
  line: Omit<DraftStateLine, "id" | "overriddenUnitPriceCents" | "taxClassKey"> & {
    taxClassKey?: string;
  },
): Pick<DraftState, "lines"> {
  return {
    lines: [
      ...order.lines,
      { taxClassKey: null, ...line, id: NEW_LINE, overriddenUnitPriceCents: null },
    ],
  };
}

/** The draft with one of its lines changed. */
const withLine = (
  order: DraftState,
  lineId: string,
  patch: Partial<DraftStateLine>,
): Pick<DraftState, "lines"> => ({
  lines: order.lines.map((line) => (line.id === lineId ? { ...line, ...patch } : line)),
});

/**
 * Takes a line off a draft, releasing whatever it was holding.
 *
 * The release and the deletion are one transaction (AC3): a line that is gone
 * while its piece is still held is a piece nobody can sell and nobody can find.
 */
export async function removeDraftLine(
  orderId: string,
  lineId: string,
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);
  const line = order.lines.find((candidate) => candidate.id === lineId);
  if (!line) throw new NotFoundError({ messageKey: "order_desk.line_not_found" });
  if (order.lines.length === 1) {
    throw new ConflictError({ messageKey: "order_desk.lines_required" });
  }

  return changeDraft(
    order,
    { lines: order.lines.filter((candidate) => candidate.id !== lineId) },
    async (tx) => {
      if (line.productEntryId) {
        // Scoped to THIS draft's hold on THIS piece, through the same guarded
        // availability update every other release uses. Releasing by product
        // alone would free a hold another cart legitimately owns.
        await releaseOrderReservationForProduct(
          orderId,
          {
            productEntryId: line.productEntryId,
            productUnitId: line.productUnitId,
            quantity: line.quantity,
          },
          tx,
        );
      }
      await deleteIfPresent(tx.orderLine, { id: lineId });
    },
  );
}

/* -------------------------------------------------------------------------- */
/*  Address, shipping, delivery slot and coupons (M39 T39.1f)                   */
/* -------------------------------------------------------------------------- */

/**
 * The rest of what makes an order an order, applied THROUGH the existing
 * engines rather than beside them.
 *
 * Nothing here decides anything: the shipping offers come from
 * `resolveShippingOffers`, the tax from `resolveTaxContext`, the coupon from
 * the same evaluator a cart uses. What the desk adds is the ability to change
 * one of them and have every other one re-derived — the whole point of
 * recompute-everything.
 */

/** Sets or replaces where a draft is going. Tax re-resolves against it. */
export async function setDraftAddress(
  orderId: string,
  given: AddressSnapshot | null,
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);
  const address = given && (await checkedAddressExtras(given));
  return changeDraft(order, { shipTo: address as Prisma.JsonValue }, async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: { shipTo: (address ?? null) as unknown as Prisma.InputJsonValue },
    });
  });
}

export interface DraftShippingInput {
  /** Null clears the choice, which a draft is allowed to be in. */
  shippingMethodId: string | null;
  /** Which of the method's offers, by the offer's `methodKey` (F-140). */
  shippingMethodKey?: string | null;
  deliverySlotId?: string | null;
  deliveryDate?: string | null;
  deliveryFormAnswers?: Record<string, unknown> | null;
}

/**
 * Chooses the courier, the slot and the per-method answers.
 *
 * The method is validated by COMPOSING with it — the pipeline runs the shop's
 * `shipping_active` and `shipping_allowed_methods` rules and re-quotes the real
 * offers for this destination and basket, so a method that is not offered is
 * refused with the same keyed error checkout raises (AC2/AC3). Hiding an option
 * in the panel is never its only enforcement.
 *
 * The slot is VALIDATED here and BOOKED at finalisation (AC4). Booking on
 * selection is the obvious implementation and it lets a week-old abandoned
 * draft hold Saturday morning.
 */
export async function setDraftShipping(
  orderId: string,
  input: DraftShippingInput,
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);

  // Asked here too, because composing the draft looks the method up only when a
  // line has to be delivered: a draft of services alone stored whatever it was
  // given, and could be finalised with it (#102).
  if (input.shippingMethodId) {
    const method = await findMethodById(input.shippingMethodId);
    if (!method?.enabled) {
      throw new BadRequestError({ messageKey: "checkout.shipping_option_invalid" });
    }
  }

  // The answers belong to the method that asked. Kept when only the slot moves,
  // and gone with the method when another one is chosen.
  const answers =
    input.deliveryFormAnswers !== undefined
      ? input.deliveryFormAnswers
      : input.shippingMethodId === order.shippingMethodId
        ? order.deliveryFormAnswers
        : null;
  const chosen = {
    shippingMethodId: input.shippingMethodId,
    shippingMethodKey: input.shippingMethodId ? (input.shippingMethodKey ?? null) : null,
    deliverySlotId: input.deliverySlotId ?? null,
    deliveryDate: input.deliveryDate ?? null,
  };
  return changeDraft(
    order,
    { ...chosen, deliveryFormAnswers: answers as Prisma.JsonValue },
    async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: {
          ...chosen,
          deliveryFormAnswers:
            answers === null ? Prisma.DbNull : (answers as Prisma.InputJsonValue),
        },
      });
    },
  );
}

/**
 * The methods this draft may be sent by, each at the fee it would charge
 * (#222): what `setDraftShipping` accepts, asked before one is pressed. It is
 * the draft's own composition, with the prices, the customer and the codes the
 * draft has, and nothing is written, not even the money a read of the draft
 * refreshes.
 */
export async function listDraftShippingOptions(
  orderId: string,
  access: OrgReach,
  locale: string,
): Promise<OrderShippingOptions> {
  const order = await loadDraft(orderId, access);
  const { priceCtx, lines } = await compositionInputFor(order);
  const discounts = await draftDiscounts(order, lines, priceCtx.currency);
  return listOrderShippingOptions(
    {
      userId: order.userId,
      currency: priceCtx.currency,
      priceContext: priceCtx,
      lines,
      freeShipping: discounts.freeShipping,
      // The discount the draft's composition passes, so a "free over X" the
      // shop measures after the codes' discount lists the fee it then charges.
      discountMinor: discounts.discountMinor + requestedDiscountOf(order),
    },
    order.shipTo as AddressSnapshot | null,
    locale,
  );
}

/**
 * Attaches a code to a draft, through the SAME gates a cart applies.
 *
 * The per-shop `coupons_max_per_cart` limit, the eligibility rules and the
 * sequential application order are all the coupon engine's, not the desk's —
 * which is what makes AC5 ("the discount matches the storefront to the cent for
 * the same basket") true by construction rather than by coincidence.
 */
export async function applyDraftCoupon(
  orderId: string,
  code: string,
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);

  const max = await maxCouponsPerCart();
  if (max === 0) {
    throw new ValidationError(
      { code: "coupon.codes_disabled" },
      { messageKey: "coupon.codes_disabled" },
    );
  }
  // Looked up in the ORDER's organisation (#1076): against the row the
  // discount would land on, not against the caller, which is also correct for
  // an `all_orgs` operator working an order that belongs to one shop.
  //
  // The refusal is the same `coupon.code_invalid` an inactive code gets, and
  // deliberately so: a distinct answer would tell an operator that a code they
  // cannot use exists somewhere, which is how a competitor's promotion is
  // enumerated one guess at a time.
  const coupon = await findCouponByCodeInOrganization(code, order.organizationId);
  if (!coupon || !coupon.isActive) {
    throw new ValidationError(
      { code: "coupon.code_invalid" },
      { messageKey: "coupon.code_invalid" },
    );
  }
  if (order.coupons.some((row) => row.couponId === coupon.id)) {
    throw new ValidationError(
      { code: "coupon.already_applied" },
      { messageKey: "coupon.already_applied" },
    );
  }
  if (order.coupons.length >= max) {
    throw new ValidationError(
      { code: "coupon.max_per_cart" },
      { messageKey: "coupon.max_per_cart", params: { max } },
    );
  }

  // The version in force NOW, recorded with the redemption (M55 T55.4b, #687).
  // A publish after this point reaches nothing: reprinting the order, refunding
  // it and releasing the code all read what the code was worth when it was
  // applied, not what it is worth today.
  const inForce = await findPublishedVersion(coupon.rulebookId, order.organizationId);
  const attached = { couponId: coupon.id, rulebookVersionId: inForce?.id ?? null };
  // Judged where it will live: the plan evaluates every code in order, and one
  // that turns out not to apply is refused here with nothing written, rather
  // than being accepted and silently worth nothing.
  return changeDraft(
    order,
    { coupons: [...order.coupons, attached] },
    async (tx) => {
      await tx.orderCoupon.create({ data: { orderId, ...attached } });
    },
    ({ discounts }) => {
      if (discounts.dropped.some((drop) => drop.couponId === coupon.id)) {
        throw new ValidationError(
          { code: "coupon.not_eligible_cart" },
          { messageKey: "coupon.not_eligible_cart" },
        );
      }
    },
  );
}

/** Detaches one code. An unknown one is a 404, never a "remove them all". */
export async function removeDraftCoupon(
  orderId: string,
  code: string,
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);
  const coupon = await findCouponByCodeInOrganization(code, order.organizationId);
  if (!coupon || !order.coupons.some((row) => row.couponId === coupon.id)) {
    throw new NotFoundError({ messageKey: "coupon.not_found" });
  }
  return changeDraft(
    order,
    { coupons: order.coupons.filter((row) => row.couponId !== coupon.id) },
    async (tx) => {
      await tx.orderCoupon.deleteMany({ where: { orderId, couponId: coupon.id } });
    },
  );
}

/* -------------------------------------------------------------------------- */
/*  Finalisation (M39 T39.1g)                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Consent the CUSTOMER gave, and consent an operator recorded on their behalf.
 *
 * Two distinct values, never one with a different author (D39.4). Under GDPR
 * consent must be given by a clear affirmative act of the data subject, and an
 * operator ticking a box during a phone call is, on most readings, not that.
 * The owner accepted that caveat knowingly, and what this buys is that if
 * counsel later rules the operator path insufficient, every affected order can
 * be found with one query.
 */
export const CONSENT_METHOD = {
  customerAccepted: "customer_accepted",
  operatorRecorded: "operator_recorded",
} as const;

export interface FinaliseDraftInput {
  /** The operator's record of the customer's acceptance. Never inferred. */
  consent: {
    /** Through which channel it was taken — `phone`, `email`, `in_person`. */
    channel: string;
    /**
     * The exact version of the text that was read out. Mandatory: consent to
     * text nobody can reproduce is not a record of anything (T39.1e AC11).
     */
    docVersion: string;
  };
}

/**
 * The operator's own money decisions, in the shape the rules snapshot freezes.
 *
 * Null when nobody negotiated anything, so an ordinary order's snapshot is
 * byte-identical to what it was before this task — which is what lets the
 * parity gate keep comparing the two paths field by field.
 */
function discretionaryPricingOf(
  order: OrderWithDetail,
  cataloguePrice: ReadonlyMap<string, number>,
): DiscretionaryPricing | null {
  const overrides = order.lines
    .filter((line) => line.overriddenUnitPriceCents !== null)
    .map((line) => ({
      lineId: line.id,
      fromMinor: cataloguePrice.get(line.id) ?? line.unitPriceCents,
      toMinor: line.overriddenUnitPriceCents!,
      reason: line.overrideReason,
    }));
  if (order.manualDiscountCents === 0 && overrides.length === 0) return null;
  return {
    manualDiscountMinor: order.manualDiscountCents,
    manualDiscountReason: order.manualDiscountReason,
    overrides,
  };
}

/** Why a draft cannot become an order yet. */
function refuseFinalisation(messageKey: string, params?: Record<string, string | number>): never {
  throw new ConflictError({ messageKey, ...(params ? { params } : {}) });
}

/**
 * Turns a draft into a real order.
 *
 * The whole task is arranged around one property: an order that comes out of
 * here is INDISTINGUISHABLE from the same order placed through the storefront,
 * except in the handful of fields that record it was not. Everything that could
 * make the two diverge is therefore done by calling what checkout calls —
 * the composition pipeline, the workflow's own transition, the same numbering
 * sequence — rather than by reproducing it.
 *
 * The guards run BEFORE anything is written, and the writes are one
 * transaction, so a full delivery slot leaves the draft a draft rather than an
 * order with no seat.
 */
export async function finaliseDraftOrder(
  orderId: string,
  actor: TransitionActor,
  input: FinaliseDraftInput,
  access: OrgReach,
  expectedVersion?: number,
): Promise<OrderWithDetail> {
  const order = await loadDraft(orderId, access);
  // The most consequential act at the desk gets the same check as the least:
  // finalising a draft a colleague changed thirty seconds ago is exactly the
  // case the version exists for.
  assertDraftVersion(order, expectedVersion);

  // --- guards, in the order an operator would meet them -------------------
  // Its time is over and the sweep has not come yet (#337): the same answer as
  // five minutes later, when the draft is gone.
  if (order.expiresAt && order.expiresAt.getTime() <= Date.now()) {
    refuseFinalisation("order_desk.draft_expired");
  }
  if (order.lines.length === 0) {
    refuseFinalisation("order_desk.lines_required");
  }
  const flagged = order.lines.find((line) => line.unavailableAt !== null);
  if (flagged) {
    refuseFinalisation("order_desk.line_unavailable", {
      reference: flagged.reference ?? flagged.title,
    });
  }
  // A piece that went since the last recompute: asked again here, because
  // "the draft looked fine a minute ago" is not a guarantee.
  const { priceCtx, lines, unavailable, cataloguePrice } = await compositionInputFor(order);
  if (unavailable.size > 0) {
    const gone = order.lines.find((line) => unavailable.has(line.id));
    refuseFinalisation("order_desk.line_unavailable", {
      reference: gone?.reference ?? gone?.title ?? "",
    });
  }
  if (!input.consent?.docVersion?.trim()) {
    refuseFinalisation("order_desk.consent_required");
  }
  if (!input.consent?.channel?.trim()) {
    refuseFinalisation("order_desk.consent_required");
  }

  const discounts = await draftDiscounts(order, lines, priceCtx.currency);
  // A code that stopped applying since the draft was last read (F-117). Going on
  // without it would commit the customer to a total nobody told them.
  const lost = discounts.dropped[0];
  if (lost) refuseFinalisation("order_desk.coupon_lost", { code: lost.couponCode ?? "—" });
  const couponPart = discounts.discountMinor;

  // Composed with the shipping requirement BACK ON: a draft is allowed not to
  // have chosen a courier, an order is not. The gate moved in time, not away.
  const composition = await composeOrder({
    userId: order.userId,
    currency: priceCtx.currency,
    priceContext: priceCtx,
    lines,
    discountMinor: couponPart + requestedDiscountOf(order),
    couponCodes: discounts.applied.map((applied) => applied.couponCode),
    freeShipping: discounts.freeShipping,
    discretionary: discretionaryPricingOf(order, cataloguePrice),
    shipping: draftShippingOf(order),
  });

  // The rules are frozen HERE, from the values in force now — not at draft
  // creation (AC8). A snapshot taken a week ago records rates from a week ago,
  // and an invoice reprinted a year later has to reproduce the sale, not the
  // quote.
  const { money } = composition;
  const config = await getCheckoutConfig();
  const booking = composition.shipping.delivery?.booking ?? null;
  const adminId = actorAdminId(actor);

  // Asked BEFORE the number, the slot and the codes are written (F-511): they
  // commit on their own, and a move the workflow then refused left a number, a
  // booked slot and a claimed code on a draft.
  await assertTransitionAllowed(orderId, composition.stateKey, actor, {
    messageKey: "order.event.finalised_at_desk",
  });

  // Read before the transaction opens, not inside it (#126): a read through the
  // pool from within holds a second connection per finalisation.
  const numberPrefix = await orderNumberPrefix();
  await prisma.$transaction(async (tx) => {
    // The version is claimed here too: a colleague's change that lands after the
    // read above, or a second click, loses or wins whole.
    await claimDraftVersion(tx, order);
    // 🔒 The draft still holds what it sells (#337). A hold let go since is
    // taken again where the piece is free; where somebody else has it, their
    // customer gets it and this one is not asked to pay for it.
    const stock = order.lines.filter(
      (line) => line.productEntryId !== null && requireLineKind(line.kind).holdsStock,
    );
    const taken = await ensureOrderHolds(
      stock.map((line) => ({
        productEntryId: line.productEntryId!,
        productUnitId: line.productUnitId,
        quantity: line.quantity,
      })),
      orderId,
      order.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000),
      tx,
    );
    if (taken) {
      const line = stock.find(
        (candidate) =>
          candidate.productEntryId === taken.productEntryId &&
          candidate.productUnitId === taken.productUnitId,
      );
      refuseFinalisation("order_desk.piece_taken", {
        reference: line?.reference ?? line?.title ?? taken.productEntryId,
      });
    }
    await tx.order.update({
      where: { id: orderId },
      data: {
        subtotalCents: money.subtotalMinor,
        discountCents: money.discountMinor,
        shippingCents: money.shippingMinor,
        totalCents: money.totalMinor,
        netCents: money.netMinor,
        vatCents: money.taxMinor,
        shippingVatInclusive: config.shippingVatInclusive,
        taxBreakdown: money.breakdown as unknown as Prisma.InputJsonValue,
        taxSnapshot: composition.taxSnapshot as unknown as Prisma.InputJsonValue,
        ...(composition.rulesSnapshot
          ? { rulesSnapshot: composition.rulesSnapshot as unknown as Prisma.InputJsonValue }
          : {}),
        couponCode: discounts.applied[0]?.couponCode ?? null,
        manualDiscountCents: Math.max(0, money.discountMinor - couponPart),
        deliveryType: composition.shipping.deliveryType,
        shippingMethodTitle: composition.shipping.methodTitle,
        shippingCourier: composition.shipping.method?.courier ?? null,
        ...(composition.shipping.delivery?.formAnswers
          ? {
              deliveryFormAnswers: composition.shipping.delivery
                .formAnswers as unknown as Prisma.InputJsonValue,
            }
          : {}),
        consentAcceptedAt: new Date(),
        consentDocVersion: input.consent.docVersion.trim(),
        consentMethod: CONSENT_METHOD.operatorRecorded,
        consentChannel: input.consent.channel.trim(),
        consentRecordedByUserId: adminId,
        // Set from the acting session, never from a request body (T39.1h AC1).
        // The author a draft was opened under stays (F-515); a draft opened
        // before authors were recorded takes the one who finalises it.
        createdByAdminId: order.createdByAdminId ?? adminId,
        // A finalised order does not expire; it is an order.
        expiresAt: null,
      },
    });
    for (const line of money.lines) {
      const catalogue = cataloguePrice.get(line.id);
      await tx.orderLine.update({
        where: { id: line.id },
        data: {
          // The price it was composed with (F-116): the line, its net and VAT
          // and the order's total come from one reading of the catalogue.
          ...(catalogue === undefined ? {} : { unitPriceCents: catalogue }),
          netCents: line.netMinor,
          taxCents: line.taxMinor,
          taxClassKey: line.taxClassKey,
        },
      });
    }
    // The real number, from the same sequence a storefront order draws from.
    await assignOrderNumber(orderId, tx, numberPrefix);
    // The slot is booked HERE, in the same transaction (AC5): a full slot
    // throws, everything above rolls back, and the draft is still a draft.
    if (booking) {
      const result = await bookSlotAtomic(tx, {
        slotId: booking.slotId,
        slotDate: booking.slotDate,
        orderId,
      });
      if (!result.ok) {
        throw new ConflictError({
          messageKey:
            result.reason === "full"
              ? "checkout.delivery_slot_full"
              : "checkout.delivery_slot_invalid",
        });
      }
    }

    // The redemption is claimed HERE, at finalisation, and nowhere earlier
    // (#829). A draft's codes live in `order_coupons` and were never a
    // redemption — the same rule `releaseOrderCoupon` enforces by refusing a
    // draft — so an operator building a quote does not hold anybody's use
    // hostage, and the claim happens at the moment the draft becomes an order.
    //
    // LAST in the transaction, after the number and the slot, because the
    // storefront takes the same lock in the same position. Two paths taking
    // these locks in different orders would deadlock, rarely, under exactly the
    // load that makes a promotion worth capping.
    for (const applied of discounts.applied) {
      await claimCouponRedemption(tx, {
        code: applied.couponCode,
        rulebookVersionId: applied.rulebookVersionId,
        discountMinor: applied.discountMinor,
        orderId,
        userId: order.userId,
        organizationId: order.organizationId,
      });
    }
  });

  // Into the workflow at the SAME state a storefront order enters, through the
  // graph's own edge, so the effects that run are the effects that run.
  const { order: finalised } = await transitionOrder(orderId, composition.stateKey, actor, {
    messageKey: "order.event.finalised_at_desk",
  });
  await notifyOrderPlaced(finalised);
  if (await settleOrderWithNothingToPay(finalised)) {
    return (await findOrderById(orderId)) ?? finalised;
  }
  return finalised;
}

/* -------------------------------------------------------------------------- */
/*  Free-form lines (M39 T39.2a, T39.2b)                                       */
/* -------------------------------------------------------------------------- */

/**
 * Freezes, or unfreezes, the operator's quoted prices (M39 T39.1i).
 *
 * Recorded with WHO and WHEN, because the lock is a claim: "these prices were
 * agreed, do not let the catalogue move them". A colleague opening the draft
 * later needs to know that somebody made it and who to ask.
 */
export async function setDraftPriceLock(
  orderId: string,
  priceLocked: boolean,
  actor: { adminUserId: string },
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);
  return changeDraft(order, { priceLocked }, async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: {
        priceLocked,
        priceLockedBy: priceLocked ? actor.adminUserId : null,
        priceLockedAt: priceLocked ? new Date() : null,
      },
    });
  });
}

export interface FreeLineInput {
  title: string;
  description?: string | null;
  quantity: number;
  unitPriceCents: number;
  /**
   * What the line IS — `PHYSICAL`, `DIGITAL` or `SERVICE`. Mandatory, because
   * it decides whether the order needs a courier and which place-of-supply rule
   * taxes it. There is no sensible default: "3 hours of restoration" and "a
   * replacement clasp" are taxed in different places.
   */
  kind: ProductKind;
  /**
   * The tax class, chosen explicitly. **No default and no fallback** — the
   * precedent refused here is Quark's `has_tax` boolean, which cannot express a
   * reduced rate, an exemption, a reverse charge or an export. A rushed
   * operator picking whatever is listed first is the real failure mode, and
   * refusing to proceed without a choice is the whole mitigation.
   */
  taxClassKey: string;
  /** Why this line is on the order. Mandatory (T39.2b AC3). */
  reason: string;
}

/**
 * Puts a line on a draft that came from nobody's catalogue.
 *
 * A free line is **a different ORIGIN, not a different calculation**: it flows
 * through the same `computeOrderMoney`, the same invoice and the same tax
 * report as a catalogue line of the same `kind`. What it never does is touch
 * stock — there is no piece to hold, no reservation to take, no shipment item
 * to create.
 *
 * A NEGATIVE amount is refused. The shortcut it would offer — a minus line as a
 * discount — is exactly what T39.3's first-class adjustment exists to replace,
 * and a negative line complicates refunds, credit notes and every report that
 * sums a column.
 */
export async function addFreeLine(
  orderId: string,
  input: FreeLineInput,
  actor: { adminUserId: string; capabilities: CapabilitySet },
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);

  // Any kind composed here, a module's included (M76 T76.5); one nobody
  // answers to is the field the operator typed wrong.
  const { kind } = namedLineKind(input.kind);
  const title = input.title.trim();
  if (!title) {
    throw new ValidationError(
      { title: "order_desk.free_line_title_required" },
      {
        messageKey: "order_desk.free_line_title_required",
      },
    );
  }
  const reason = input.reason.trim();
  if (!reason) {
    throw new ValidationError(
      { reason: "order_desk.reason_required" },
      {
        messageKey: "order_desk.reason_required",
      },
    );
  }
  if (!Number.isInteger(input.unitPriceCents) || input.unitPriceCents < 0) {
    throw new ValidationError(
      { unitPriceCents: "order_desk.free_line_negative" },
      {
        messageKey: "order_desk.free_line_negative",
      },
    );
  }

  await assertTaxClassApplies(order, input.taxClassKey);
  const overriddenBy = await assertWithinFreeLineBounds(input, order.currency, actor);

  const line = {
    origin: LINE_ORIGIN.free,
    // No entry, no unit, no inventory item: a free line has nothing in stock to
    // point at, which is why none of the fulfilment paths ever see it.
    productEntryId: null,
    productUnitId: null,
    // `?? 1`, and the bound check above needs the same one (#1020): `quantity`
    // is optional on this body, and `Math.max(1, undefined)` is NaN.
    quantity: Math.max(1, input.quantity ?? 1),
    title,
    unitPriceCents: input.unitPriceCents,
    kind,
    taxClassKey: input.taxClassKey,
  };
  return changeDraft(order, withNewLine(order, line), async (tx) => {
    const { id } = await tx.orderLine.create({
      data: {
        orderId,
        ...line,
        description: input.description?.trim() || null,
        reason,
        boundOverriddenBy: overriddenBy,
      },
      select: { id: true },
    });
    return id;
  });
}

/**
 * The chosen class must EXIST and must resolve to a rate where this order is
 * taxed (AC3).
 *
 * A class that exists but has no rate in the order's zone is the trap worth
 * catching: it would compose without complaint and charge the default rate,
 * which is precisely the shape of #550 and precisely what an explicit choice is
 * supposed to prevent. A shop with tax switched off is exempt from the second
 * half — there are no rates anywhere, and refusing every free line would make
 * the feature unusable for it.
 */
async function assertTaxClassApplies(order: OrderWithDetail, taxClassKey: string): Promise<void> {
  const taxClass = await findTaxClassByKey(taxClassKey);
  if (!taxClass) {
    throw new ValidationError(
      { taxClassKey: "order_desk.tax_class_unknown" },
      {
        messageKey: "order_desk.tax_class_unknown",
        params: { taxClassKey },
      },
    );
  }

  const { priceCtx, lines } = await compositionInputFor(order);
  const probe = await composeOrder({
    userId: order.userId,
    currency: priceCtx.currency,
    priceContext: priceCtx,
    // The class is probed on the order's OWN destination, which is what decides
    // the zone, so a class that applies in Italy and not in the US is caught
    // where the order is actually going.
    lines: [
      ...lines,
      {
        id: "probe",
        productEntryId: null,
        quantity: 1,
        unitPriceMinor: 0,
        kind: storedKind(SERVICE_KIND.key),
        lineKind: SERVICE_KIND.implementation,
        taxClassKey,
      },
    ],
    discountMinor: 0,
    couponCodes: [],
    shipping: { address: (order.shipTo as AddressSnapshot | null) ?? null },
    requireShippingSelection: false,
  });

  if (probe.taxContext.behavior === "NONE") return;
  const components = probe.taxContext.rates[taxClassKey];
  if (!components || components.length === 0) {
    throw new ValidationError(
      { taxClassKey: "order_desk.tax_class_not_applicable" },
      {
        messageKey: "order_desk.tax_class_not_applicable",
        params: { taxClassKey },
      },
    );
  }
}

/**
 * Bounds, and the capability that exceeds them (T39.2b).
 *
 * Returns the operator id to record against the line when the bound was
 * exceeded, or null when it was not — so "what did we wave through this month"
 * is a query rather than a reading of every order.
 */
async function assertWithinFreeLineBounds(
  input: FreeLineInput,
  currencyCode: string,
  actor: { adminUserId: string; capabilities: CapabilitySet },
): Promise<string | null> {
  const bounds = await getFreeLineBounds(PRODUCT_TYPE_KEY);
  // \u{1F534} The SECOND site, and the one to be careful about (#1020).
  //
  // Without the `?? 1` this is NaN, and `NaN > n` is false \u2014 so `overTotal`
  // never fires. It was not exploitable while the insert 500'd first, which is
  // exactly why repairing only the visible site would have converted a 500 into
  // a silent bound bypass: `getFreeLineBounds` reads the two limits
  // independently, so a shop may set a TOTAL bound below its unit bound, and
  // then this is the only check that would have stopped the line.
  //
  // Both sites, or neither.
  const lineTotal = input.unitPriceCents * Math.max(1, input.quantity ?? 1);
  const overUnit = input.unitPriceCents > bounds.maxUnitCents;
  const overTotal = lineTotal > bounds.maxTotalCents;
  if (!overUnit && !overTotal) return null;

  const held = permissionsForCapabilities(actor.capabilities);
  if (!permissionGranted(held, "order_desk.discounts.create")) {
    throw new ValidationError(
      { unitPriceCents: "order_desk.free_line_over_bound" },
      {
        messageKey: "order_desk.free_line_over_bound",
        params: {
          maxUnit: await amountForReader(bounds.maxUnitCents, currencyCode),
          maxTotal: await amountForReader(bounds.maxTotalCents, currencyCode),
        },
      },
    );
  }
  return actor.adminUserId;
}

/* -------------------------------------------------------------------------- */
/*  The adjustment and the override (M39 T39.3a, T39.3b, T39.3c)               */
/* -------------------------------------------------------------------------- */

/**
 * Two instruments that are constantly conflated, and are not the same thing.
 *
 * "10% off this order" is an ADJUSTMENT: it belongs to the order, it allocates
 * across the lines for tax, and it is reported as a discretionary reduction.
 * "this piece, this once, at this price" is an OVERRIDE: it belongs to one
 * line, it replaces what that line is charged at, and the catalogue price it
 * replaced is still readable beside it.
 *
 * Keeping them separate in the SCHEMA is what keeps margin reporting honest.
 * D39.1 removed the ceiling on both; it did not merge them, and it was never
 * about bounds.
 *
 * ## The control, since there is no bound
 *
 * The owner chose model A: whoever holds `order_desk.discounts.create` may set
 * any price. So the capability IS the control, and the two things that survive
 * from the precedent's failure are the ones that make it a decision rather than
 * a repeat: a MANDATORY REASON on every use, and an audit row carrying the
 * amount before and after. Quark's `setOverallDiscount($amount)` had no bound,
 * no reason and no permission check. The owner removed one of the three.
 */

/** How much of the order's discount a code took off, as opposed to an operator. */
export function couponDiscountCentsOf(order: {
  discountCents: number;
  manualDiscountCents: number;
}): number {
  return Math.max(0, order.discountCents - order.manualDiscountCents);
}

export interface OrderAdjustmentInput {
  /**
   * A fixed amount off, in minor units — or a percentage, resolved to minor
   * units at the moment it is applied (AC5). Stored resolved, never as a
   * percentage to be re-applied later against a base that has since moved.
   */
  amountCents?: number;
  percent?: number;
  /** Mandatory. An empty or whitespace reason is a keyed 422, never a warning. */
  reason: string;
}

function requireReason(reason: string): string {
  const trimmed = reason?.trim() ?? "";
  if (!trimmed) {
    throw new ValidationError(
      { reason: "order_desk.reason_required" },
      { messageKey: "order_desk.reason_required" },
    );
  }
  return trimmed;
}

/**
 * Takes an operator's own amount off the whole order.
 *
 * A PERCENTAGE is resolved here and stored in minor units (AC5). Storing the
 * percentage instead would mean the amount silently changed every time a line
 * moved — the operator agreed "€100 off", not "10% of whatever it becomes".
 *
 * The amount is clamped to the discountable base by `computeOrderMoney`, which
 * already refuses to let any discount exceed the goods it is discounting, so a
 * discretionary discount can never produce a negative total (AC6).
 */
export async function setOrderAdjustment(
  orderId: string,
  input: OrderAdjustmentInput,
  actor: { adminUserId: string; capabilities: CapabilitySet },
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);
  assertMayPrice(actor.capabilities);
  const reason = requireReason(input.reason);
  // One or the other (F-120). Both used to be taken as the percentage alone, and
  // neither as a discount of nothing.
  if ((input.percent === undefined) === (input.amountCents === undefined)) {
    throw new ValidationError(
      { amountCents: "order_desk.adjustment_one_of" },
      { messageKey: "order_desk.adjustment_one_of" },
    );
  }

  // Resolved against the goods as they stand, which is the base the operator is
  // looking at when they say "ten percent".
  const base = order.lines.reduce(
    (sum, line) => sum + (line.overriddenUnitPriceCents ?? line.unitPriceCents) * line.quantity,
    0,
  );
  const resolved =
    input.percent !== undefined
      ? Math.round((base * input.percent) / 100)
      : Math.max(0, input.amountCents ?? 0);

  return changeDraft(
    order,
    { manualDiscountCents: resolved, manualDiscountRequestedCents: resolved },
    async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: {
          manualDiscountRequestedCents: resolved,
          manualDiscountReason: reason,
          manualDiscountBy: actor.adminUserId,
          manualDiscountAt: new Date(),
        },
      });
    },
  );
}

/** Removes the discretionary discount, and the record that there was one. */
export async function clearOrderAdjustment(
  orderId: string,
  actor: { capabilities: CapabilitySet },
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);
  assertMayPrice(actor.capabilities);
  return changeDraft(
    order,
    { manualDiscountCents: 0, manualDiscountRequestedCents: null },
    async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: {
          manualDiscountRequestedCents: null,
          manualDiscountReason: null,
          manualDiscountBy: null,
          manualDiscountAt: null,
        },
      });
    },
  );
}

export interface LineOverrideInput {
  /** What this piece costs, this once. Null puts the catalogue price back. */
  unitPriceCents: number | null;
  reason: string;
}

/**
 * Agrees a price for one line.
 *
 * `unitPriceCents` keeps saying what the catalogue said (AC2). Overwriting it
 * would make "what did we discount, and from what" unanswerable a year later
 * from the order alone — which is the question the whole instrument exists to
 * leave answerable.
 */
export async function setLineOverride(
  orderId: string,
  lineId: string,
  input: LineOverrideInput,
  actor: { adminUserId: string; capabilities: CapabilitySet },
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);
  assertMayPrice(actor.capabilities);
  const line = order.lines.find((candidate) => candidate.id === lineId);
  if (!line) throw new NotFoundError({ messageKey: "order_desk.line_not_found" });

  const { unitPriceCents } = input;
  let agreed: Prisma.OrderLineUncheckedUpdateInput = {
    overriddenUnitPriceCents: null,
    overrideReason: null,
    overrideBy: null,
    overrideAt: null,
  };
  if (unitPriceCents !== null) {
    const reason = requireReason(input.reason);
    if (!Number.isInteger(unitPriceCents) || unitPriceCents < 0) {
      throw new ValidationError(
        { unitPriceCents: "order_desk.override_negative" },
        { messageKey: "order_desk.override_negative" },
      );
    }
    agreed = {
      overriddenUnitPriceCents: unitPriceCents,
      overrideReason: reason,
      overrideBy: actor.adminUserId,
      overrideAt: new Date(),
    };
  }
  return changeDraft(
    order,
    withLine(order, lineId, { overriddenUnitPriceCents: unitPriceCents }),
    async (tx) => {
      await tx.orderLine.update({ where: { id: lineId }, data: agreed });
    },
  );
}

/* -------------------------------------------------------------------------- */
/*  Customer selection, creation and the tax profile (M39 T39.1e)              */
/* -------------------------------------------------------------------------- */

export interface DeskCustomerInput {
  /** Which of the two must be there is the instance's `auth_required_identifiers`. */
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  locale?: string;
  /** The business-buyer facts that change the whole order's tax treatment. */
  tax?: {
    isBusiness?: boolean;
    businessName?: string | null;
    vatId?: string | null;
  };
}

const NEW_CUSTOMERS_PER_WINDOW = 30;
const NEW_CUSTOMERS_WINDOW_SECONDS = 3600;

/**
 * "This address (or number) has an account" is an answer about somebody the organisation may
 * never have dealt with, so an operator of one may not ask it address after address.
 */
async function assertMayAskAgain(operatorId: string): Promise<void> {
  const budget = await countAndCheck(`desk:new-customer:${operatorId}`, {
    limit: NEW_CUSTOMERS_PER_WINDOW,
    windowSeconds: NEW_CUSTOMERS_WINDOW_SECONDS,
    expectedInstances: 1,
    failClosed: true,
  });
  if (!budget.allowed) throw new RateLimitedError();
}

/**
 * Creates a customer from the desk — through the SAME service the users screen
 * uses, and no other.
 *
 * A second user-creation path is how an instance ends up with two kinds of
 * person: one with a wallet and a welcome email and a verification link, and
 * one without, distinguishable only by which screen happened to make them. So
 * this delegates rather than reimplements, and the things it does NOT do are
 * the point: no password is set (an operator choosing somebody's password is a
 * credential they now know), no session is issued, and nothing resembling a
 * token comes back.
 *
 * The precedent refused here is Quark's
 * `setUser($id, $should_add_customer_role = true)`, which grants a ROLE as a
 * side effect of putting a customer on an order. Building an order is not a
 * reason to change what somebody may do.
 *
 * ## The welcome notification (AC7)
 *
 * It fires, because `createUserForAdmin` sends it and this is the same act. A
 * silent variant would mean an account exists that its owner was never told
 * about, discovered when they try to register and find the address taken. The
 * decision is recorded here rather than left to be inferred from the absence of
 * a suppression flag.
 *
 * ## A customer with a phone and no email
 *
 * Who may be made is the instance's `auth_required_identifiers`, asked by that
 * same service, as sign-up and the customers import ask it. The number is kept
 * unproved: a code sent to it is the only way in, and proves it.
 */
export async function createDeskCustomer(
  input: DeskCustomerInput,
  baseUrl: string,
  operator: { id: string; reach: OrgReach },
): Promise<{ userId: string; email: string | null; phone: string | null }> {
  const email = input.email?.trim().toLowerCase() || null;
  const phone = await accountPhone(input.phone);
  const forInstance = speaksForTheInstance(operator.reach);
  // A tax profile is the account's in every organisation it buys from.
  if (input.tax) assertSpeaksForTheInstance(operator.reach, "user.instance_only");
  if (!forInstance) await assertMayAskAgain(operator.id);

  // A duplicate is not an error to be swallowed: the operator is told the
  // customer exists, so they look them up rather than being stuck (AC6). A second user is never created.
  if (email && (await findUserByEmail(email))) {
    throw new ConflictError({
      // An operator of one organisation may not see the account, so is not told
      // to attach the order to it.
      messageKey: forInstance ? "order_desk.customer_exists" : "order_desk.address_has_account",
      params: { email },
    });
  }
  if (phone && (await findUserByPhone(phone))) {
    throw new ConflictError({
      messageKey: forInstance ? "order_desk.phone_customer_exists" : "order_desk.phone_has_account",
      params: { phone },
    });
  }

  const created = await createUserForAdmin(
    {
      email,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      phone,
      ...(input.locale ? { locale: input.locale } : {}),
    },
    baseUrl,
    forInstance
      ? undefined
      : { organizationId: operator.reach.organizationId, introducedById: operator.id },
  );

  // The business-buyer facts, through the existing tax-profile service, which
  // format-checks the VAT id and confirms it remotely when a provider is
  // installed. Reverse charge then applies only if THAT said so — the desk has
  // no way to assert a validation it did not obtain.
  if (input.tax && (input.tax.isBusiness || input.tax.vatId)) {
    await saveCustomerTaxProfile(created.id, {
      isBusiness: input.tax.isBusiness ?? true,
      businessName: input.tax.businessName ?? null,
      vatId: input.tax.vatId ?? null,
    });
  }

  return { userId: created.id, email: created.email, phone: created.phone };
}

/* -------------------------------------------------------------------------- */
/*  Provenance: attribution, backdating, suppression (M39 T39.1h)              */
/* -------------------------------------------------------------------------- */

export interface DraftProvenanceInput {
  /** Who gets credit for the sale. Null clears it. */
  referrerUserId?: string | null;
  /** The date the sale actually happened, ISO. Null clears it. */
  effectiveAt?: string | null;
  /** The language the sale is happening in. */
  locale?: string | null;
}

/**
 * Everything that should DIFFER about a desk order, set deliberately.
 *
 * `createdByAdminId` is NOT here and never will be: it is set from the acting
 * session at finalisation, because an order that says it was built by somebody
 * else is worse than one that says nothing (AC1).
 */
export async function setDraftProvenance(
  orderId: string,
  input: DraftProvenanceInput,
  actor: { adminUserId: string },
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);

  let effectiveAt: Date | null | undefined;
  if (input.effectiveAt !== undefined) {
    effectiveAt = input.effectiveAt === null ? null : new Date(input.effectiveAt);
    if (effectiveAt !== null) {
      if (Number.isNaN(effectiveAt.getTime())) {
        throw new ValidationError(
          { effectiveAt: "order_desk.effective_at_invalid" },
          { messageKey: "order_desk.effective_at_invalid" },
        );
      }
      await assertBackdateWithinBound(effectiveAt);
    }
  }

  if (input.referrerUserId) {
    // Somebody the operator may see, or nobody: this names a person by id.
    if (!(await mayNamePerson(input.referrerUserId, access))) {
      throw new ValidationError(
        { referrerUserId: "order_desk.referrer_unknown" },
        { messageKey: "order_desk.referrer_unknown" },
      );
    }
  }

  void actor;
  return changeDraft(order, {}, async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: {
        ...(input.referrerUserId === undefined ? {} : { referrerUserId: input.referrerUserId }),
        ...(effectiveAt === undefined ? {} : { effectiveAt }),
        ...(input.locale === undefined ? {} : { locale: input.locale }),
      },
    });
  });
}

/**
 * A backdate must be inside the shop's window, and never in the future.
 *
 * Forward-dating is refused outright rather than bounded: "this sale happens
 * next month" is not a correction of when something happened, it is a claim
 * about something that has not, and no report should have to decide what to do
 * with it.
 */
async function assertBackdateWithinBound(
  when: Date,
  messages: BackdateMessages = EFFECTIVE_AT_BACKDATE,
  now: Date = new Date(),
): Promise<void> {
  if (when.getTime() > now.getTime()) {
    throw new ValidationError(
      { [messages.field]: messages.future },
      { messageKey: messages.future },
    );
  }
  const maxDays = await getOrderBackdateMaxDays(PRODUCT_TYPE_KEY);
  const days = (now.getTime() - when.getTime()) / (24 * 60 * 60 * 1000);
  if (days > maxDays) {
    throw new ValidationError(
      { [messages.field]: messages.tooOld },
      { messageKey: messages.tooOld, params: { maxDays } },
    );
  }
}

/**
 * Which field a backdating refusal is ABOUT.
 *
 * The rule is one rule and stays one rule (M50 T50.7 AC 3) — the window in
 * days is a single setting and a second copy of it is how two dates in the
 * same order come to disagree about what "too old" means. What differs is only
 * which field the operator has to correct, and a refusal that names the wrong
 * one is a refusal nobody can act on.
 */
interface BackdateMessages {
  /** The request property the refusal is attached to. */
  readonly field: string;
  readonly future: string;
  readonly tooOld: string;
}

const EFFECTIVE_AT_BACKDATE: BackdateMessages = {
  field: "effectiveAt",
  future: "order_desk.effective_at_future",
  tooOld: "order_desk.effective_at_too_old",
};

const HANDED_OVER_AT_BACKDATE: BackdateMessages = {
  field: "handedOverAt",
  future: "order_desk.handed_over_at_future",
  tooOld: "order_desk.handed_over_at_too_old",
};

/**
 * Silences the CUSTOMER's copies for one order (M39 T39.1h).
 *
 * A real need — an operator who has just spent an hour agreeing everything out
 * loud does not want the system emailing a confirmation of it — and a real
 * power, so it is capability-gated, carries a mandatory reason, and is recorded
 * with who. The OPS copies are unaffected: suppressing what the business is
 * told is a different decision and nobody has asked for it.
 */
export async function setDraftNotificationSuppression(
  orderId: string,
  suppressed: boolean,
  reason: string,
  actor: { adminUserId: string; capabilities: CapabilitySet },
  access: OrgReach,
  expectedVersion?: number,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);
  // Silencing a customer is its own power. An operator who may build an order
  // does not thereby get to decide the customer hears nothing about it.
  if (!permissionGranted(permissionsForCapabilities(actor.capabilities), "order_desk.process")) {
    throw new ForbiddenError({ messageKey: "order_desk.suppression_not_permitted" });
  }

  const suppressionReason = suppressed ? requireReason(reason) : null;
  return changeDraft(order, {}, async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: {
        notificationsSuppressed: suppressed,
        suppressedBy: suppressed ? actor.adminUserId : null,
        suppressionReason,
      },
    });
  });
}

/* -------------------------------------------------------------------------- */
/*  Converting a hold into a draft (M39 T39.4c)                                */
/* -------------------------------------------------------------------------- */

/**
 * The client decides: the piece goes from held-by-cart to held-by-draft without
 * ever becoming available in between.
 *
 * That "in between" is the whole task. Releasing and re-acquiring is the only
 * composition of the operations that existed before, it passes a test that runs
 * the conversion and THEN tries to buy the piece, and it is wrong: for the
 * length of a transaction the unit is back to `in_stock` and a concurrent buyer
 * takes the piece the operator was holding for somebody on the phone. So the
 * hold row is MOVED, the unit's availability is never touched, and the whole
 * thing — the transfer, the line, the expiry — commits or does not.
 */
export async function convertHoldToDraft(
  holdId: string,
  orderId: string,
  scope: HoldScope,
  access: OrgReach,
  expectedVersion?: number,
  seller: DeskSeller = PUBLISHED_ONLY,
): Promise<DraftOrder> {
  const order = await loadDraftAt(orderId, access, expectedVersion);

  // Bounded to the operator's organisation, and it took a correction to this
  // guard's own predicate to see that it was not (#704). A hold reached from
  // outside answers 404 rather than 403, so a stranger cannot learn that the
  // piece is held; and this is the surface that MUTATES, so an unbounded read
  // here moves another organisation's piece onto this one's draft.
  const hold = await prisma.reservation.findFirst({
    where: { id: holdId, ...holdOrgWhere(scope.orgScope, scope.organizationId) },
  });
  if (!hold) throw new NotFoundError({ messageKey: "order_desk.hold_not_found" });
  if (hold.status !== "ACTIVE") {
    throw new ConflictError({ messageKey: "order_desk.hold_not_active" });
  }
  if (hold.expiresAt.getTime() <= Date.now()) {
    throw new ConflictError({ messageKey: "order_desk.hold_already_expired" });
  }
  if (
    order.lines.some(
      (line) =>
        line.productEntryId === hold.productEntryId &&
        // Two sizes of one product are two pieces; the same one twice is not.
        (hold.productUnitId === null || line.productUnitId === hold.productUnitId),
    )
  ) {
    throw new ConflictError({ messageKey: "order_desk.piece_already_on_draft" });
  }

  // The price is resolved at CONVERSION time by the normal pipeline, not
  // carried from the cart (AC5). A cart's snapshot can be days old, and the
  // draft is a new quote rather than a continuation of an old one.
  const [resolved] = await resolveDraftLines(
    [{ productEntryId: hold.productEntryId, productUnitId: hold.productUnitId }],
    order.organizationId,
    seller,
    order.userId,
  );
  if (!resolved) {
    throw new NotFoundError({
      messageKey: "order_desk.piece_not_sellable",
      params: { reference: hold.productEntryId },
    });
  }

  // 🔒 A hold another draft or an unpaid order keeps is not this one's to take
  // (#337): its customer would go on paying for a piece they no longer had.
  const refuseIfOrders = async (tx: Prisma.TransactionClient) => {
    const now = await tx.reservation.findUnique({
      where: { id: holdId },
      select: { status: true, order: { select: { orderNumber: true } } },
    });
    if (now?.status !== "ACTIVE" || !now.order) return;
    throw new ConflictError({
      messageKey: "order_desk.hold_belongs_to_order",
      params: {
        reference: resolved.reference ?? resolved.title,
        orderNumber: now.order.orderNumber,
      },
    });
  };
  await refuseIfOrders(prisma);

  return changeDraft(order, withNewLine(order, catalogueLineOf(resolved)), async (tx) => {
    const moved = await transferHoldToOrder(holdId, orderId, tx);
    if (!moved) {
      // Somebody converted or released it between the read above and here.
      await refuseIfOrders(tx);
      throw new ConflictError({ messageKey: "order_desk.hold_not_active" });
    }
    const { id } = await tx.orderLine.create({
      data: { orderId, reference: resolved.reference, ...catalogueLineOf(resolved) },
      select: { id: true },
    });
    // The DOCUMENTED expiry rule (AC6): the hold keeps the customer's own
    // expiry, and the DRAFT's expiry is shortened to it if the draft would
    // otherwise outlive the hold. A draft that survives the piece it is built
    // on is a draft that cannot be finalised, and finding that out at
    // finalisation is worse than knowing now.
    if (order.expiresAt && hold.expiresAt.getTime() < order.expiresAt.getTime()) {
      await tx.order.update({ where: { id: orderId }, data: { expiresAt: hold.expiresAt } });
    }
    return id;
  });
}

/* -------------------------------------------------------------------------- */
/*  Handover — chain of custody for a sale handed over by hand (M50 T50.7)     */
/* -------------------------------------------------------------------------- */

export interface RecordHandoverInput {
  /** Who physically received the goods. Required, trimmed, never empty. */
  handedOverTo: string;
  /** When, ISO. Defaults to now; a past value is bounded by the desk's rule. */
  handedOverAt?: string;
}

/**
 * Records who physically received the goods, and when (#280).
 *
 * For a courier delivery the carrier's own record covers this. For a
 * private-appointment sale of a one-of-one piece it is the only record there
 * is, and before this it lived in whichever operator's memory happened to hold
 * it.
 *
 * **Three facts, not two** (AC 2): who gave it, who received it, when. The
 * giver is taken from the acting operator rather than accepted from the body —
 * an attribution a caller can choose is not an attribution.
 *
 * **Backdating is bounded by the rule the desk already enforces** (AC 3), not
 * by a new one. A handover recorded three days late is ordinary; one recorded
 * against a date beyond the instance's backdating window is the same problem
 * `effectiveAt` has, and it would be answered by two different rules if this
 * invented its own.
 *
 * **Amending is permitted and recorded** (AC 4). The write goes through
 * `updateOrder`, which captures an M37 change record, so a handover that is
 * corrected leaves both readings behind — a chain-of-custody fact that can be
 * rewritten without trace is not a chain of custody. The registry records the
 * recipient as CHANGED rather than by value, because it is a third party's
 * name on a record that survives the customer's erasure.
 *
 * 🔒 Not on a draft. A draft has not been sold, so there is nothing to hand
 * over, and recording one would put a custody fact on an order that may never
 * exist.
 */
export async function recordOrderHandover(
  orderId: string,
  input: RecordHandoverInput,
  actorId: string,
  access: OrgReach,
): Promise<OrderWithDetail> {
  // A WRITE of personal data across the boundary, where #1052 was filed for a
  // read: without this an operator of one tenant wrote a third party's name
  // onto another tenant's order.
  const order = await findOrderInOrganization(orderId, access);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  if (order.stateKey === DRAFT_STATE_KEY) {
    throw new ConflictError({ messageKey: "order_desk.handover_not_placed" });
  }

  const handedOverTo = input.handedOverTo.trim();
  if (!handedOverTo) {
    throw new ValidationError(
      { handedOverTo: "order_desk.handover_recipient_required" },
      { messageKey: "order_desk.handover_recipient_required" },
    );
  }

  let handedOverAt = new Date();
  if (input.handedOverAt !== undefined) {
    handedOverAt = new Date(input.handedOverAt);
    if (Number.isNaN(handedOverAt.getTime())) {
      throw new ValidationError(
        { handedOverAt: "order_desk.handed_over_at_invalid" },
        { messageKey: "order_desk.handed_over_at_invalid" },
      );
    }
    await assertBackdateWithinBound(handedOverAt, HANDED_OVER_AT_BACKDATE);
  }

  return updateOrder(orderId, { handedOverAt, handedOverTo, handedOverByUserId: actorId });
}
