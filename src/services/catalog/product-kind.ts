import { ServiceUnavailableError, ValidationError } from "../../utils/app-error.js";
import {
  defineLineKind,
  LINE_KINDS,
  storedKind,
  type LineKind,
} from "../../modules/commerce/public/line-kinds.js";
import { strategiesOf, strategyFor } from "../strategies/registry.js";
import { defineFieldOptionSource } from "../fields/option-sources.js";

/**
 * What a product IS, for fulfillment purposes (M29 T29.15), and since M76
 * T76.5 a kind a module may add (`commerce.order.lineKind`).
 *
 * Until M29 every product was implicitly physical: checkout always resolved a
 * shipping method, every line took a stock reservation, and tax was always
 * decided at the destination address. None of that is true of a file or of a
 * consultation. The kind answers each of those questions itself, so cart,
 * checkout, tax and fulfilment ask the kind rather than compare its name with
 * a list, and a module's kind needs no change to any of them.
 *
 * The field is **absent on every product authored before M29**, and the answer
 * for an absent field is `PHYSICAL` — the behaviour those products already
 * have. A missing configuration must not change what a shop charges.
 */

/** A kind's stored name: `PHYSICAL`, or a module's kind's key in upper case. */
export type ProductKind = string;

/** The content field an entry declares its kind in. */
export const PRODUCT_KIND_FIELD = "product_kind";

/** Goods: they ship, they hold stock, and they are taxed where they are delivered. */
export const PHYSICAL_KIND = defineLineKind({
  key: "physical",
  label: "Physical goods",
  supply: "PHYSICAL",
  requiresShipping: true,
  holdsStock: true,
  needsAccount: false,
  deliversDownloads: false,
});

/** A file: sold any number of times, delivered as download grants, taxed where the customer is. */
export const DIGITAL_KIND = defineLineKind({
  key: "digital",
  label: "Digital download",
  supply: "DIGITAL",
  requiresShipping: false,
  holdsStock: false,
  needsAccount: true,
  deliversDownloads: true,
});

/** A service: nothing to send and nothing to hold. A membership is priced by one. */
export const SERVICE_KIND = defineLineKind({
  key: "service",
  label: "Service",
  supply: "SERVICE",
  requiresShipping: false,
  holdsStock: false,
  needsAccount: false,
  deliversDownloads: false,
});

/** What commerce contributes to its own slot. */
export const BUILT_IN_LINE_KINDS = [PHYSICAL_KIND, DIGITAL_KIND, SERVICE_KIND] as const;

/**
 * The gift wrapping a basket chose, as a line of its order: taxed where the
 * goods are delivered, but no parcel of its own, no weight, no stock.
 *
 * Stored on the line (`GIFT_PACKAGING`) so every later reader (the desk's
 * recomposition, an edit, a return) reads the same answer checkout did, rather
 * than reading `PHYSICAL` and weighing a box that never ships alone. It is not
 * a kind a product may be: it is never offered in the product editor, and no
 * module contributes it.
 */
export const GIFT_PACKAGING_KIND = defineLineKind({
  key: "gift_packaging",
  label: "Gift packaging",
  // Taxed as the goods it wraps are: the physical kind's supply, asked of it.
  supply: PHYSICAL_KIND.implementation.supply,
  requiresShipping: false,
  holdsStock: false,
  needsAccount: false,
  deliversDownloads: false,
});

export const DEFAULT_PRODUCT_KIND: ProductKind = storedKind(PHYSICAL_KIND.key);

const BUILT_IN: ReadonlyMap<string, LineKind> = new Map(
  [...BUILT_IN_LINE_KINDS, GIFT_PACKAGING_KIND].map((kind) => [
    storedKind(kind.key),
    kind.implementation,
  ]),
);

/** The id a `product_kind` field names in `config.optionsFrom`. */
export const LINE_KIND_OPTIONS_ID = "commerce.order.lineKind";

/**
 * The kinds a product may be, as a choice field's options (#1303): commerce's
 * three, then each kind an enabled module contributes, under the names a
 * product stores. The `product_kind` field takes its options from here, so a
 * module's kind can be chosen in the product editor the day the module is on,
 * and is no longer offered the day it is off.
 */
export const LINE_KIND_OPTIONS = defineFieldOptionSource({
  id: LINE_KIND_OPTIONS_ID,
  since: "1.0.0",
  labelKey: "order.field_option.line_kind",
  description:
    "The kinds of thing this instance sells: commerce's own, and each an enabled module " +
    "contributes to `commerce.order.lineKind`. Values are the names a product stores.",
  options: () => {
    const shipped = new Set<string>(BUILT_IN_LINE_KINDS.map((kind) => kind.key));
    return [
      ...BUILT_IN_LINE_KINDS,
      ...strategiesOf(LINE_KINDS).filter((kind) => !shipped.has(kind.key)),
    ].map((kind) => ({ value: storedKind(kind.key), label: kind.label }));
  },
});

/** A stored name: a kind's key in upper case. */
const STORED_NAME = /^[A-Z][A-Z0-9_-]*$/;

/**
 * The kind an entry's stored `data` declares. Absent, empty or not a name at
 * all reads as `PHYSICAL` rather than throwing: a catalog read must never fail
 * on one bad field.
 *
 * A name no kind composed here answers to is kept as it is, NOT read as
 * `PHYSICAL` (M76 T76.5 AC3). It is most often a module's kind with the module
 * turned off, and selling a booking as a parcel — held from stock, charged a
 * courier — is the wrong answer that looks right. The cart drops such a line
 * and a write that needs its kind refuses it instead.
 */
export function resolveProductKind(data: unknown): ProductKind {
  if (typeof data !== "object" || data === null) return DEFAULT_PRODUCT_KIND;
  const raw = (data as Record<string, unknown>)[PRODUCT_KIND_FIELD];
  if (typeof raw !== "string") return DEFAULT_PRODUCT_KIND;
  const name = raw.trim().toUpperCase();
  return STORED_NAME.test(name) ? name : DEFAULT_PRODUCT_KIND;
}

/**
 * The kind a stored name answers to where this runs: one commerce ships, or
 * one an enabled module contributes. Undefined when neither does.
 */
export function lineKindFor(kind: ProductKind): LineKind | undefined {
  const name = kind.trim().toUpperCase();
  return BUILT_IN.get(name) ?? strategyFor(LINE_KINDS, name.toLowerCase());
}

/**
 * {@link lineKindFor}, for a caller that cannot go on without the kind.
 *
 * A name no enabled module answers to is a STORED reference this instance
 * cannot resolve — its module is off — so it is a 503 and never a 4xx
 * (`docs/api-contract-standards.md` §1): the buyer or operator named nothing
 * wrong, and can choose another product. The line and its order are kept and
 * read; only what needs the kind is refused (the M72 T72.3 rule).
 */
export function requireLineKind(kind: ProductKind): LineKind {
  const found = lineKindFor(kind);
  if (!found) {
    throw new ServiceUnavailableError({
      messageKey: "order.line_kind_unavailable",
      params: { kind },
    });
  }
  return found;
}

/**
 * A kind a request body names: an operator typing a line in. The name is read
 * as a stored one is (case and padding), and one no enabled module answers to
 * is a word the caller typed wrong, so it is a 422 naming the field
 * (`docs/api-contract-standards.md` §1) — unlike a stored name, which is the
 * instance's to resolve.
 */
export function namedLineKind(
  raw: string,
  field = "kind",
): { kind: ProductKind; lineKind: LineKind } {
  const kind = raw.trim().toUpperCase();
  const lineKind = lineKindFor(kind);
  if (!lineKind) {
    throw new ValidationError(
      { [field]: "order.line_kind_unknown" },
      { messageKey: "order.line_kind_unknown", params: { kind: raw } },
    );
  }
  return { kind, lineKind };
}

/**
 * Only a stock-holding kind is reserved. In a one-of-one catalogue a physical
 * line reserves its piece and marks it sold; a file can be sold any number of
 * times and must never be taken off the shelf (M29 T29.15 AC7).
 */
export function requiresReservation(kind: ProductKind): boolean {
  return requireLineKind(kind).holdsStock;
}

/** True when some line in the basket has somewhere to be shipped (M29 T29.15 AC1). */
export function basketRequiresShipping(kinds: readonly LineKind[]): boolean {
  return kinds.some((kind) => kind.requiresShipping);
}
