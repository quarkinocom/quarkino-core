import { resolveSettingValue, type OrganizationContext } from "../settings/setting-resolution.js";
import { resolveSaleRules } from "./sale-rules/resolve.js";

/**
 * Reservation behaviour is admin-tunable through the dynamic settings store, so
 * the owner can shorten/lengthen the hold or switch "Reserve the Piece" off
 * entirely without a deploy. Each hold snapshots its own `expiresAt` at
 * reserve-time, so changing the TTL later never retroactively moves existing
 * holds — it only affects new ones.
 *
 * Since M29 T29.3 the values come from the sale-rule resolver rather than from
 * these rows directly: a per-type rule wins, the legacy global row is the
 * fallback, and the code default is the floor. Both readers keep their
 * signatures — passing a `typeKey` is what opts into per-shop rules — so no
 * call site had to change when the rules moved onto panels.
 */
export const RESERVE_ENABLED_KEY = "reserve_enabled";
export const RESERVE_TTL_HOURS_KEY = "reserve_ttl_hours";
export const DEFAULT_RESERVE_TTL_HOURS = 48;

export interface ReservationConfig {
  enabled: boolean;
  ttlHours: number;
}

/** The inventory rule field that governs the availability state machine (T29.16). */
export const INVENTORY_TRANSITIONS_KEY = "inventory_transitions_enabled";

/** Reads the reservation rules, falling back to sane defaults when unset. */
export async function getReservationConfig(typeKey?: string): Promise<ReservationConfig> {
  const { values } = await resolveSaleRules(typeKey);

  const enabledValue = values[RESERVE_ENABLED_KEY];
  const ttl = values[RESERVE_TTL_HOURS_KEY];
  // A hold IS an availability transition, so switching inventory tracking off
  // (T29.16) disables reservations too — a shop that doesn't track stock has
  // nothing to hold. Absent ⇒ tracked (the one-of-one default).
  const transitions = values[INVENTORY_TRANSITIONS_KEY];
  const transitionsEnabled = typeof transitions === "boolean" ? transitions : true;
  return {
    enabled: (typeof enabledValue === "boolean" ? enabledValue : true) && transitionsEnabled,
    // A non-positive TTL would create holds that expire on arrival — floor it.
    ttlHours:
      typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULT_RESERVE_TTL_HOURS,
  };
}

/**
 * Checkout is likewise admin-tunable (M6 Decisions): guest checkout is off by
 * default; shipping is treated as VAT-inclusive by default; checkout may place
 * a hold on un-reserved pieces by default. The accepted Terms version is
 * snapshotted on the order.
 */
export const CHECKOUT_GUEST_ENABLED_KEY = "checkout_guest_enabled";
export const SHIPPING_VAT_INCLUSIVE_KEY = "shipping_vat_inclusive";
export const CHECKOUT_AUTO_RESERVE_KEY = "checkout_auto_reserve";
export const CONSENT_DOC_VERSION_KEY = "consent_doc_version";

/**
 * The document a checkout agrees to (F-522): its key, `terms` until the
 * operator names another, or null when the setting is emptied. The order
 * records that document's current version, when it has one.
 */
export const CHECKOUT_TERMS_DOCUMENT_KEY = "checkout_terms_document";
export const DEFAULT_CHECKOUT_TERMS_DOCUMENT = "terms";

export async function resolveCheckoutTermsDocumentKey(): Promise<string | null> {
  const value = await resolveSettingValue(CHECKOUT_TERMS_DOCUMENT_KEY);
  if (typeof value !== "string") return DEFAULT_CHECKOUT_TERMS_DOCUMENT;
  return value.trim() === "" ? null : value.trim();
}

/**
 * What a guest gives a checkout to be reached by (#68): `email`, as it always
 * was, `phone`, or `either`. A signed-in buyer is reached as their account is.
 */
export const CHECKOUT_GUEST_CONTACT_KEY = "checkout_guest_contact";
export const GUEST_CONTACTS = ["email", "phone", "either"] as const;
export type GuestContact = (typeof GUEST_CONTACTS)[number];

export async function resolveGuestContact(): Promise<GuestContact> {
  const value = await resolveSettingValue(CHECKOUT_GUEST_CONTACT_KEY);
  return GUEST_CONTACTS.find((contact) => contact === value) ?? "email";
}

export interface CheckoutConfig {
  guestEnabled: boolean;
  shippingVatInclusive: boolean;
  autoReserve: boolean;
  consentDocVersion: string;
}

export async function getCheckoutConfig(typeKey?: string): Promise<CheckoutConfig> {
  const { values } = await resolveSaleRules(typeKey);
  const bool = (key: string, fallback: boolean): boolean =>
    typeof values[key] === "boolean" ? values[key] : fallback;

  return {
    guestEnabled: bool(CHECKOUT_GUEST_ENABLED_KEY, false),
    shippingVatInclusive: bool(SHIPPING_VAT_INCLUSIVE_KEY, true),
    autoReserve: bool(CHECKOUT_AUTO_RESERVE_KEY, true),
    consentDocVersion:
      typeof values[CONSENT_DOC_VERSION_KEY] === "string" ? values[CONSENT_DOC_VERSION_KEY] : "1.0",
  };
}

/**
 * The instance's default payment terms, in days from issue (M40 T40.2f).
 *
 * Zero — immediate — and that is deliberate: it is exactly today's behaviour, so
 * a shop that does not sell on terms sees no change at all. A business buyer on
 * net-30 is ordinary and is what this exists for, and the order desk's assisted
 * sales are where it is actually agreed.
 */
export const PAYMENT_TERM_DAYS_KEY = "payment_term_days";
export const DEFAULT_PAYMENT_TERM_DAYS = 0;

/**
 * The terms an order is invoiced under.
 *
 * The ORDER's own value wins, because it is a negotiated fact — the desk agreed
 * net-30 with someone on the phone, and that agreement has to survive the
 * instance default being changed afterwards.
 */
export async function resolvePaymentTermDays(
  orderTermDays: number | null | undefined,
  organization?: OrganizationContext | null,
): Promise<number> {
  if (typeof orderTermDays === "number" && Number.isFinite(orderTermDays) && orderTermDays >= 0) {
    return Math.trunc(orderTermDays);
  }
  const value = Number(await resolveSettingValue(PAYMENT_TERM_DAYS_KEY, organization));
  // A negative or unreadable term falls back to immediate rather than to
  // something arbitrary: "due before it was issued" is not a state to invent.
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : DEFAULT_PAYMENT_TERM_DAYS;
}

export const ORDER_CLOSE_AFTER_DAYS_KEY = "order_close_after_days";

/**
 * The RECOMMENDED window, in days — the owner's figure, and what the setting's
 * hint tells an operator to type. Deliberately NOT a fallback: see below.
 */
export const RECOMMENDED_ORDER_CLOSE_AFTER_DAYS = 90;

/**
 * How long a FINISHED order stays editable before the sweep freezes it into a
 * settled period (M50 T50.5b, #278). `null` means close only by hand.
 *
 * A `Setting` and NOT a sale-rule panel field, which is where this was first
 * drafted. A panel value is stored on a CONTENT TYPE and resolves per type; an
 * order carries lines from any number of types, and closing is a property of
 * the order and of the books behind it, so a per-type window could not express
 * the thing being configured. This is the `legal_document_retention_years`
 * shape directly above, and for the same reason: both are accounting periods,
 * not product rules.
 *
 * ⚠️ Therefore INSTANCE-WIDE, and not per-organisation (F50.3, corrected by
 * T62.1). The brief assumed a tenant could override it, since settings are
 * overridable on an opt-out basis. Two separate things made that false, and
 * only one of them is still true.
 *
 * `commerce` is named in `INSTANCE_ONLY_GROUPS` — the opted-out list — and that
 * remains the answer: an accounting boundary belongs to whoever keeps the
 * books. The owner reaffirmed it as D62.1 on 2026-09-04.
 *
 * The other reason has been removed. When #278 was written there was no
 * overlay reader on this path at all: this function called `findSetting`
 * directly, so the key would have been instance-wide even if `commerce` had
 * been overridable, and the classification was not what decided it. Since
 * T62.1 (#674) it reads through `resolveSettingValue` like every other reader
 * here, so the group above is now the ONLY thing keeping it instance-wide. If
 * a tenant ever needs its own close window, the honest move is to split the
 * `commerce` group — never to except this key from it.
 *
 * ## An absent row means MANUAL ONLY, and does not fall back to 90 (D50.18)
 *
 * The brief said "default 90 days" and, two clauses later, "an unset or zero
 * value means manual-only". Both cannot be literally true, and the reading that
 * makes them both hold is that **90 is what an operator is shown and can
 * accept, not what runs behind their back**.
 *
 * It matters because of who is on the other end of the wrong answer. Falling
 * back to 90 would arm this sweep on every instance that upgrades into it, and
 * the first nightly run would freeze every finished order older than three
 * months — on live books, for a shop that never asked, and reversible only by a
 * supervisory capability and a written reason on each order. An instruction
 * written for a new instance, applied to an existing one, is a migration
 * nobody wrote.
 *
 * So the seed writes the row with a NULL value: every instance, new or
 * upgraded, gets a visible field that is plainly unset, with the recommendation
 * in its hint. Nothing sweeps until somebody types a number. That also avoids
 * two instances behaving differently according to when they were created,
 * which is what seeding 90 only-when-absent would have produced.
 *
 * Fail-closed on anything that is not a positive finite number — unset, zero,
 * negative and unparseable all mean manual-only. That is the opposite of the
 * fallback its neighbour above uses, and deliberately so: there, a missing
 * value that fell back to the default protects against under-retaining fiscal
 * documents. Here a bad value read as "zero days elapsed" would close every
 * finished order in the shop on the next sweep.
 */
export async function getOrderCloseAfterDays(
  organization?: OrganizationContext | null,
): Promise<number | null> {
  // `undefined` is "no such setting" and `null` is "the row exists and is
  // unset". Both mean manual-only here, and the resolver keeps them distinct
  // so a caller that needs to tell them apart still can.
  const raw = await resolveSettingValue(ORDER_CLOSE_AFTER_DAYS_KEY, organization);
  if (raw === undefined || raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
}

/**
 * The order desk (M39 T39.1b). A draft an operator forgot must not hold a
 * one-of-one piece for ever, so every draft carries an expiry from the moment
 * it is created — snapshotted onto the row, exactly as a reservation snapshots
 * its own TTL, so changing the setting later never moves a live draft.
 */
export const DRAFT_ORDER_TTL_HOURS_KEY = "order_draft_ttl_hours";
export const DEFAULT_DRAFT_ORDER_TTL_HOURS = 72;

export interface OrderDeskConfig {
  draftTtlHours: number;
}

export async function getOrderDeskConfig(typeKey?: string): Promise<OrderDeskConfig> {
  const { values } = await resolveSaleRules(typeKey);
  const ttl = values[DRAFT_ORDER_TTL_HOURS_KEY];
  return {
    // A non-positive TTL would create drafts that expire on arrival — floor it.
    draftTtlHours:
      typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0
        ? ttl
        : DEFAULT_DRAFT_ORDER_TTL_HOURS,
  };
}

/**
 * Bounds on what an operator may type onto an order (M39 T39.2b).
 *
 * An arbitrary-amount line is an arbitrary-money endpoint, and the failure that
 * actually happens is a mistyped amount rather than a malicious one — both are
 * caught by the same control. Beyond the bound a distinct capability is
 * required and the override is recorded against the line.
 *
 * The defaults are deliberately GENEROUS. A bound set so tight that every
 * operator ends up holding the override is not a bound; it is a second click.
 */
export const FREE_LINE_MAX_UNIT_CENTS_KEY = "order_free_line_max_unit_cents";
export const FREE_LINE_MAX_TOTAL_CENTS_KEY = "order_free_line_max_total_cents";
export const DEFAULT_FREE_LINE_MAX_UNIT_CENTS = 500_000;
export const DEFAULT_FREE_LINE_MAX_TOTAL_CENTS = 2_000_000;

export interface FreeLineBounds {
  maxUnitCents: number;
  maxTotalCents: number;
}

/**
 * Never absent (AC5): a shop that has not opened the panel is still bounded,
 * because the code default is the floor rather than "no limit".
 */
export async function getFreeLineBounds(typeKey?: string): Promise<FreeLineBounds> {
  const { values } = await resolveSaleRules(typeKey);
  const positive = (key: string, fallback: number): number => {
    const raw = values[key];
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
  };
  return {
    maxUnitCents: positive(FREE_LINE_MAX_UNIT_CENTS_KEY, DEFAULT_FREE_LINE_MAX_UNIT_CENTS),
    maxTotalCents: positive(FREE_LINE_MAX_TOTAL_CENTS_KEY, DEFAULT_FREE_LINE_MAX_TOTAL_CENTS),
  };
}

/**
 * How far back an operator may date a sale (M39 T39.1h).
 *
 * Backdating is genuinely needed — a sale agreed on Friday and entered on
 * Monday belongs to Friday, and every report that asks "what did we sell in
 * August" has to agree with the paperwork — and genuinely abusable, because
 * moving revenue between periods is the oldest trick there is. So it is
 * bounded, audited, and an owner who wants it off sets the bound to ZERO.
 *
 * Zero is therefore a meaningful value and not "unset", which is why this
 * reader accepts it where `getFreeLineBounds` floors at a positive number.
 */
export const ORDER_BACKDATE_MAX_DAYS_KEY = "order_backdate_max_days";
export const DEFAULT_ORDER_BACKDATE_MAX_DAYS = 30;

export async function getOrderBackdateMaxDays(typeKey?: string): Promise<number> {
  const { values } = await resolveSaleRules(typeKey);
  const raw = values[ORDER_BACKDATE_MAX_DAYS_KEY];
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0
    ? raw
    : DEFAULT_ORDER_BACKDATE_MAX_DAYS;
}

/**
 * Bounds on extending a hold (M39 T39.4b).
 *
 * The bound that matters is the TOTAL LIFETIME, not the per-extension one. An
 * indefinitely extendable hold on a one-of-one piece blocks every other
 * customer for ever, and that is a fairness problem before it is a technical
 * one — a per-extension cap alone just means clicking the button more often.
 */
export const HOLD_MAX_EXTENSION_HOURS_KEY = "reserve_max_extension_hours";
export const HOLD_MAX_LIFETIME_HOURS_KEY = "reserve_max_lifetime_hours";
export const DEFAULT_HOLD_MAX_EXTENSION_HOURS = 72;
export const DEFAULT_HOLD_MAX_LIFETIME_HOURS = 336;

export interface HoldExtensionBounds {
  maxExtensionHours: number;
  maxLifetimeHours: number;
}

export async function getHoldExtensionBounds(typeKey?: string): Promise<HoldExtensionBounds> {
  const { values } = await resolveSaleRules(typeKey);
  const positive = (key: string, fallback: number): number => {
    const raw = values[key];
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
  };
  return {
    maxExtensionHours: positive(HOLD_MAX_EXTENSION_HOURS_KEY, DEFAULT_HOLD_MAX_EXTENSION_HOURS),
    maxLifetimeHours: positive(HOLD_MAX_LIFETIME_HOURS_KEY, DEFAULT_HOLD_MAX_LIFETIME_HOURS),
  };
}

/**
 * How long before a hold expires its holder is told (M39 T39.4d). Zero or unset
 * means the notice is off — a shop that does not want to chase does not have to.
 */
export const HOLD_EXPIRY_NOTICE_HOURS_KEY = "reserve_expiry_notice_hours";
export const DEFAULT_HOLD_EXPIRY_NOTICE_HOURS = 6;

export async function getHoldExpiryNoticeHours(typeKey?: string): Promise<number> {
  const { values } = await resolveSaleRules(typeKey);
  const raw = values[HOLD_EXPIRY_NOTICE_HOURS_KEY];
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0
    ? raw
    : DEFAULT_HOLD_EXPIRY_NOTICE_HOURS;
}
