import { randomInt } from "node:crypto";
import { referenceExists } from "../../repositories/content/entry.repository.js";
import { resolveSaleRules } from "../commerce/sale-rules/resolve.js";

/**
 * Product-code generation (M29 T29.16) — the `کدهای کالا` panel made real.
 *
 * When a shop type turns `product_code_auto_generate` on, a new piece that was
 * created without a `reference` is minted one: `<prefix>-<random>`. The random
 * suffix is drawn from an unambiguous alphabet (no 0/O/1/I) so a code read off a
 * label is never mistyped, and it lands on the same unique `reference` column an
 * operator-typed code does — the `entries_product_reference_unique` index is the
 * real one-per-shop guarantee, this just keeps a fresh code from colliding on
 * the first try.
 */

// Crockford-ish: digits and uppercase letters minus the four that look alike.
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const SUFFIX_LENGTH = 6;
const MAX_ATTEMPTS = 6;

/** A random `<prefix>-<suffix>` (or just `<suffix>` when no prefix). Pure-ish. */
export function generateProductCode(prefix: string): string {
  let suffix = "";
  for (let i = 0; i < SUFFIX_LENGTH; i += 1) suffix += ALPHABET[randomInt(ALPHABET.length)];
  const clean = prefix.trim().toUpperCase();
  return clean ? `${clean}-${suffix}` : suffix;
}

/**
 * The code to store for a new entry, or `null` when nothing should be assigned.
 *
 * Returns `null` — leaving the field exactly as the author left it — whenever
 * auto-generation is off, or a `reference` was already supplied (a generated
 * code never overwrites an operator's, AC6). Otherwise it mints a collision-free
 * code, retrying a handful of times before giving up and letting the DB index
 * be the backstop.
 */
export async function resolveGeneratedProductCode(
  typeKey: string,
  currentReference: unknown,
): Promise<string | null> {
  if (typeof currentReference === "string" && currentReference.trim() !== "") return null;

  const { values } = await resolveSaleRules(typeKey);
  if (values.product_code_auto_generate !== true) return null;

  const prefix = typeof values.product_code_prefix === "string" ? values.product_code_prefix : "";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const code = generateProductCode(prefix);
    if (!(await referenceExists(code))) return code;
  }
  // Every attempt collided (astronomically unlikely): fall back to a wider code
  // and let the unique index reject it if it somehow still clashes.
  return generateProductCode(prefix) + generateProductCode("");
}
