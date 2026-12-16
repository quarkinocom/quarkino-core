import type { Prisma } from "../../../generated/prisma/client.js";
import { SUPPLY_KINDS, type SupplyKind } from "../../../services/commerce/tax/place-of-supply.js";
import {
  defineStrategy,
  defineStrategySlot,
  type Strategy,
} from "../../../services/strategies/define.js";

/**
 * What an order line IS (M76 T76.5): a kind a module may add. Part of
 * commerce's public entry.
 *
 * A product names its kind in its `product_kind` field, and each line of an
 * order keeps the name it was sold under. The kind answers the questions cart,
 * checkout, tax, shipping and fulfilment used to answer by comparing that name
 * with three literals: whether the line ships, whether it takes a piece off the
 * shelf, which place-of-supply rule taxes it, and what the buyer is given once
 * it is paid. Commerce ships `physical`, `digital` and `service`; a module
 * contributes another through `contributes.strategies`, and a product of that
 * kind is carted, taxed, ordered and fulfilled with no change to commerce.
 *
 * The name is stored in upper case, as it always has been (`PHYSICAL`): a kind's
 * key is that name in lower case, the way every strategy key is written.
 */

export type { SupplyKind };

/** A line of an order, as a kind's hooks see it. */
export interface KindLine {
  readonly id: string;
  readonly productEntryId: string | null;
  readonly quantity: number;
  readonly title: string;
}

/** The order a kind's hooks act for. */
export interface KindOrder {
  readonly id: string;
  /** The buyer's account; null on a guest order. */
  readonly userId: string | null;
  /** 🔒 The organisation the order was placed in: nothing is granted outside it. */
  readonly organizationId: string;
}

export interface LineKind {
  /**
   * The place-of-supply rule that taxes it: where it is delivered (`PHYSICAL`),
   * where the customer is (`DIGITAL`, and `SERVICE` for a service supplied at
   * a distance, as a membership is), or where a service the customer receives
   * in person is supplied (`SERVICE_IN_PERSON`: an appointment, a class, an
   * admission; #1322). Named rather than computed, because the rules are the
   * law's and there are these four; a kind says which one it falls under.
   */
  readonly supply: SupplyKind;
  /** It travels in a parcel: checkout quotes and charges a method for it, and a shipment carries it. */
  readonly requiresShipping: boolean;
  /** It is a piece on a shelf: held in the cart, sold on payment, back in stock after a reversal. */
  readonly holdsStock: boolean;
  /** What it delivers waits in the buyer's account, so the shop's `require_account` rule applies to it. */
  readonly needsAccount: boolean;
  /** Commerce issues download grants for its product's files once paid, and revokes them on a reversal. */
  readonly deliversDownloads: boolean;
  /**
   * The membership plans a paid line confers, by key. Each is looked up in the
   * order's own organisation and activated the way a purchased membership is,
   * so a kind cannot confer access anywhere else.
   */
  grants?(line: KindLine): readonly string[];
  /**
   * Delivers the paid lines of this kind: after the move to a paid state
   * commits, and again if that move is retried, so it must be idempotent (the
   * order and line ids are stable). A failure is logged; the payment stands.
   */
  fulfil?(lines: readonly KindLine[], order: KindOrder): Promise<void>;
  /** Takes back what `fulfil` delivered, inside the transaction of the move that reverses the sale. */
  revoke?(
    lines: readonly KindLine[],
    order: KindOrder,
    tx: Prisma.TransactionClient,
  ): Promise<void>;
}

const FLAGS = ["requiresShipping", "holdsStock", "needsAccount", "deliversDownloads"] as const;
const HOOKS = ["grants", "fulfil", "revoke"] as const;

function isLineKind(candidate: unknown): boolean {
  if (typeof candidate !== "object" || candidate === null) return false;
  const kind = candidate as Record<string, unknown>;
  return (
    (SUPPLY_KINDS as readonly unknown[]).includes(kind.supply) &&
    FLAGS.every((flag) => typeof kind[flag] === "boolean") &&
    HOOKS.every((hook) => kind[hook] === undefined || typeof kind[hook] === "function")
  );
}

/**
 * The kinds of line an order may carry. A product's kind names one; a product
 * that names none is `physical`, the kind every product was before kinds.
 */
export const LINE_KINDS = defineStrategySlot<LineKind>({
  id: "commerce.order.lineKind",
  since: "1.0.0",
  contractTest: "test/contract/line-kinds.test.ts",
  description:
    "What an order line is: whether it ships and holds stock, how it is taxed, and what a paid line delivers.",
  defaultKey: "physical",
  implements: isLineKind,
});

/**
 * The longest name a kind may have: what a request naming one accepts (an
 * operator's free line), so a kind no request could name is refused where it
 * is defined.
 */
export const LINE_KIND_NAME_MAX_LENGTH = 64;

/** A kind of line, contributed through `contributes.strategies`. */
export function defineLineKind(
  kind: { key: string; label: string } & LineKind,
): Strategy<LineKind> {
  const { key, label, ...implementation } = kind;
  if (key.length > LINE_KIND_NAME_MAX_LENGTH) {
    throw new Error(
      `Line kind "${key}": its key is longer than ${LINE_KIND_NAME_MAX_LENGTH} characters, which no request could name.`,
    );
  }
  return defineStrategy(LINE_KINDS, { key, label, implementation: Object.freeze(implementation) });
}

/** The name a product's `product_kind` field and an order line store for a kind. */
export const storedKind = (key: string): string => key.toUpperCase();
