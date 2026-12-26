import { createHash } from "node:crypto";

/**
 * Tamper evidence for a stored fiscal document (M40 T40.2c).
 *
 * ## The trap this file is shaped around
 *
 * The obvious implementation hashes the row. It works, and it breaks the first
 * time somebody adds a nullable column — every historical document fails
 * verification at once, and the only way to tell a schema change from tampering
 * is to remember which happened. That is not a control; it is an alarm nobody
 * can act on.
 *
 * So the digest is taken over a **declared field list**, and each list is
 * FROZEN under a version number stored on the document beside the digest. v1
 * never changes. Covering a new field means declaring v2 and issuing new
 * documents under it, while every v1 document keeps verifying under v1 for ever.
 * `legal-document-integrity.test.ts` pins v1's list, so "somebody edited v1" is
 * a failing test rather than a silent invalidation of the whole archive.
 *
 * ## Canonical means reproducible in another process, in ten years
 *
 * Field ORDER is the declared list's order, not object-key order. Dates are
 * ISO-8601 in UTC. Money is an integer of minor units. Nested values (the tax
 * breakdown, the jurisdictions) are serialised with sorted keys, because
 * `JSON.stringify` preserves insertion order and two processes that built the
 * same object differently would otherwise disagree about an identical document.
 */

/**
 * The version new documents are issued under. 2 covers the buyer's phone,
 * which an invoice names where there is no email (#68).
 */
export const CURRENT_HASH_VERSION = 2;

/**
 * The fields v1 covers, in the order they are fed to the digest.
 *
 * This list is FROZEN. Changing it invalidates every document ever issued under
 * v1. To cover a new field, declare version 2 below and leave this alone.
 *
 * `id` and `createdAt` are deliberately absent: they are row metadata rather
 * than the document, and hashing them would make a document restored from a
 * backup fail a check it should pass. `contentHash` and `hashVersion` are absent
 * for the obvious reason.
 */
const HASH_FIELDS_V1 = [
  "kind",
  "documentNumber",
  "periodKey",
  "number",
  "issuedAt",
  "effectiveAt",
  "documentedAt",
  "dueAt",
  "paymentTermDays",
  "sellerLegalName",
  "sellerVatNumber",
  "sellerRegistrationNumber",
  "sellerAddress",
  "sellerPostalCode",
  "sellerCity",
  "sellerCountryCode",
  "sellerPhone",
  "sellerGoverningLaw",
  "buyerName",
  "buyerEmail",
  "buyerVatNumber",
  "buyerAddress",
  "buyerPostalCode",
  "buyerCity",
  "buyerCountryCode",
  "currency",
  "netMinor",
  "taxMinor",
  "grossMinor",
  "discountMinor",
  "shippingMinor",
  "taxBreakdown",
  "jurisdictions",
  "reverseCharge",
  "taxNoteKey",
  "reversesDocumentId",
  "reasonKey",
  "reasonNote",
  "paymentReference",
] as const;

/** Per line, fed after the document's own fields. */
const LINE_HASH_FIELDS_V1 = [
  "sortOrder",
  "title",
  "reference",
  "quantity",
  "unit",
  "unitPriceMinor",
  "discountMinor",
  "netMinor",
  "taxMinor",
  "grossMinor",
  "taxClassKey",
  "taxPercentBasis",
  "kind",
  "reversesLineId",
] as const;

/** The fields v2 covers: v1's, and the buyer's phone. FROZEN, as v1 is. */
const HASH_FIELDS_V2 = [...HASH_FIELDS_V1, "buyerPhone"] as const;

export interface HashFieldSet {
  document: readonly string[];
  line: readonly string[];
}

const FIELD_SETS: Readonly<Record<number, HashFieldSet>> = {
  1: { document: HASH_FIELDS_V1, line: LINE_HASH_FIELDS_V1 },
  2: { document: HASH_FIELDS_V2, line: LINE_HASH_FIELDS_V1 },
};

/** The frozen field list a version covers — exported so a test can pin it. */
export function hashFieldSet(version: number): HashFieldSet {
  const set = FIELD_SETS[version];
  if (!set) throw new Error(`Unknown legal-document hash version: ${version}`);
  return set;
}

/** `JSON.stringify` with keys sorted at every depth, so order cannot vary. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/**
 * One value, rendered so two processes agree.
 *
 * `undefined` and `null` collapse to the same token on purpose: a column that is
 * NULL and one the caller omitted describe the same document, and separating
 * them would make a document hash differently depending on how it was read back.
 */
function canonicalValue(value: unknown): string {
  if (value === null || value === undefined) return "~null";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(10);
  if (typeof value === "string") return value;
  return canonicalJson(value);
}

/** The document as the hash sees it, for a caller that wants to show its work. */
export function canonicalDocument(
  document: Record<string, unknown>,
  lines: readonly Record<string, unknown>[],
  version: number = CURRENT_HASH_VERSION,
): string {
  const set = hashFieldSet(version);
  const parts = [`v${version}`];
  for (const field of set.document) parts.push(`${field}=${canonicalValue(document[field])}`);
  // Lines in their declared `sortOrder`, never in whatever order the query
  // returned them — a document whose hash depends on row order is a document
  // that fails verification after a routine maintenance operation.
  const ordered = [...lines].sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0));
  ordered.forEach((line, index) => {
    parts.push(`line.${index}`);
    for (const field of set.line) parts.push(`.${field}=${canonicalValue(line[field])}`);
  });
  return parts.join("\n");
}

/** The digest of a document, hex-encoded SHA-256. */
export function hashDocument(
  document: Record<string, unknown>,
  lines: readonly Record<string, unknown>[],
  version: number = CURRENT_HASH_VERSION,
): string {
  return createHash("sha256")
    .update(canonicalDocument(document, lines, version), "utf8")
    .digest("hex");
}
