import type { ShippingLine } from "./rules/types.js";

/**
 * The weight and dimensions a shipping rule reasons about (M29 T29.21), read
 * from an entry's `shipping` content-field group. Absent or malformed ⇒ 0,
 * never a crash: a shop that never fills weights simply gets flat/price-based
 * rates, which is exactly today's behaviour.
 */
export function readShippingDims(data: unknown): {
  weightGrams: number;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  fragile: boolean;
} {
  const root = typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
  // Prefer a nested `shipping` group, fall back to top-level keys.
  const group =
    typeof root.shipping === "object" && root.shipping !== null
      ? (root.shipping as Record<string, unknown>)
      : root;
  const num = (key: string): number => {
    const v = group[key];
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
  };
  return {
    weightGrams: num("weight_grams"),
    lengthMm: num("length_mm"),
    widthMm: num("width_mm"),
    heightMm: num("height_mm"),
    /**
     * 🔴 `fragile` reads from HERE, and `ProductUnit.fragile` is retired
     * (M67 D67.4a, #251).
     *
     * The flag lived on `ProductUnit` and this context is built from the
     * entry's `shipping` field group — two sources, and the rate engine could
     * only ever see one of them. Writing a rule against the column would have
     * been writing a rule against a value the engine cannot reach, which is the
     * failure F5.2 names.
     *
     * The flag moved rather than the reader, and that is the direction the
     * decision took for a reason: this context stays **pure**, built from one
     * `data` blob, and adding a `ProductUnit` query would break that on a hot
     * path. Fragility is also a shipping attribute — it belongs beside the
     * dimensions and the weight, which is where every other one already is.
     *
     * The old column is DROPPED in the same migration, per M58 T58.8: a
     * milestone that adds without retiring produces the duplicate it was meant
     * to remove.
     */
    fragile: group.fragile === true,
  };
}

export interface BuildShippingLineInput {
  productId: string;
  quantity: number;
  unitPriceMinor: number;
  kind: string;
  collectionIds: string[];
  data: unknown;
}

export function buildShippingLine(input: BuildShippingLineInput): ShippingLine {
  return {
    productId: input.productId,
    quantity: input.quantity,
    unitPriceMinor: input.unitPriceMinor,
    kind: input.kind,
    collectionIds: input.collectionIds,
    ...readShippingDims(input.data),
  };
}
