import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import type { OrgReach } from "../authz/org-reach.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";

/**
 * Looking a serial up (M38 T38.2b).
 *
 * ## The endpoint is a serial oracle unless it is designed not to be
 *
 * That is the whole security story of this file, and AC4 is the assertion that
 * holds it. A verification endpoint answers "is this piece genuine", which means
 * anybody may ask about any string — so an attacker enumerates the numbering
 * space and learns which serials exist. From there: which models a shop sells,
 * roughly how many, and whether a specific piece offered on a resale site is one
 * the shop has records for.
 *
 * The defence is that **a serial that does not exist and a serial the instance
 * has chosen not to disclose produce the identical response**. Not a similar
 * one — the same 404, from the same branch, with no timing tell worth the name
 * because both do one indexed lookup and stop. Nothing anywhere returns "that
 * serial exists but I will not tell you about it".
 *
 * ## Closed by default
 *
 * Verification is off until an operator turns it on, and each disclosable field
 * is opted into separately. Provenance is commercially sensitive — what a shop
 * paid for a piece is nobody's business — so the settings are an allow-list
 * rather than a deny-list: a field added to the model in future is invisible
 * until somebody decides otherwise.
 */

/** Whether the public endpoint answers at all. Default OFF. */
export const SERIAL_VERIFICATION_ENABLED_KEY = "inventory_serial_verification_enabled";
/** Which fields it may disclose. Default: none beyond the bare confirmation. */
export const SERIAL_VERIFICATION_FIELDS_KEY = "inventory_serial_verification_fields";

/**
 * The fields an instance may choose to disclose.
 *
 * `acquisitionCostMinor` is deliberately ABSENT and cannot be added by
 * configuration: what a shop paid is not a fact about the piece's authenticity,
 * and no setting should be one mis-click away from publishing a margin.
 */
export const DISCLOSABLE_FIELDS = ["productTitle", "condition", "acquiredAt", "state"] as const;
export type DisclosableField = (typeof DISCLOSABLE_FIELDS)[number];

export interface VerifiedSerial {
  /** Always present: the whole point of the endpoint. */
  serial: string;
  productTitle?: string;
  condition?: string | null;
  acquiredAt?: string | null;
  state?: string;
}

/**
 * Which fields the operator has opted into.
 *
 * Stored as a comma-separated TEXT setting rather than a multi-select, because
 * the settings surface has no multi-select type and inventing one for four
 * values would widen a shared vocabulary for one feature. An array is accepted
 * too, so the day that type exists this needs no migration.
 *
 * Either way the result is filtered against {@link DISCLOSABLE_FIELDS}: the
 * allow-list belongs to the CODE, so a setting naming `acquisitionCostMinor`
 * discloses nothing.
 */
async function disclosedFields(): Promise<DisclosableField[]> {
  const raw = await resolveSettingValue(SERIAL_VERIFICATION_FIELDS_KEY);
  const asked = Array.isArray(raw)
    ? raw.map(String)
    : typeof raw === "string"
      ? raw.split(",").map((part) => part.trim())
      : [];
  return DISCLOSABLE_FIELDS.filter((field) => asked.includes(field));
}

async function isEnabled(): Promise<boolean> {
  return (await resolveSettingValue(SERIAL_VERIFICATION_ENABLED_KEY)) === true;
}

/**
 * The public answer for a serial, or a 404.
 *
 * Every negative path throws the SAME error: verification switched off, serial
 * unknown, serial known but its product long gone. A caller cannot tell them
 * apart, which is exactly what stops the endpoint being an enumeration oracle
 * (AC3, AC4).
 */
export async function verifySerial(
  serial: string,
  /** The storefront's organisation, or root when the request named none (#1106). */
  organizationId: string,
): Promise<VerifiedSerial> {
  const notFound = (): never => {
    throw new NotFoundError({ messageKey: "inventory.serial_not_verified" });
  };

  if (!(await isEnabled())) return notFound();

  // Scoped to ONE organisation, because serials are unique per organisation and
  // two of them legitimately collide: an unscoped lookup would answer with
  // whichever tenant happened to match. Which one is the storefront's, named by
  // `x-storefront-key` (#1106) — root when the request named none, which is
  // what this answered for before a public request could name a shop.
  const item = await prisma.inventoryItem.findFirst({
    where: { serial, organizationId },
    select: {
      serial: true,
      state: true,
      condition: true,
      acquiredAt: true,
      productUnit: { select: { translationGroupId: true } },
    },
  });
  if (!item) return notFound();

  const fields = await disclosedFields();
  const out: VerifiedSerial = { serial: item.serial };

  if (fields.includes("state")) out.state = item.state;
  if (fields.includes("condition")) out.condition = item.condition;
  if (fields.includes("acquiredAt")) {
    out.acquiredAt = item.acquiredAt ? item.acquiredAt.toISOString() : null;
  }
  if (fields.includes("productTitle")) {
    // The product's own title, in whichever language it was first written. The
    // group has no title of its own, so the oldest sister supplies it.
    const entry = await prisma.entry.findFirst({
      where: { translationGroupId: item.productUnit.translationGroupId, deletedAt: null },
      orderBy: { createdAt: "asc" },
      select: { title: true },
    });
    if (entry) out.productTitle = entry.title;
  }
  return out;
}

/**
 * The OPERATOR's lookup — everything, because they are entitled to it.
 *
 * A separate function from {@link verifySerial} rather than a flag on it. The
 * two answer different questions for different audiences, and a single function
 * with a `full` parameter is one wrong argument away from publishing what a shop
 * paid for a handbag.
 */
export async function lookupSerialForAdmin(
  serial: string,
  reach: OrgReach,
  options: { mayReadCost: boolean },
) {
  // `InventoryItem`'s own key is `@@unique([organizationId, serial])`, so two
  // organisations may hold the SAME serial by design — and this query had no
  // organisation in it (#1032). An operator asking about their own serial was
  // shown somebody else's piece: a different state, a different condition, a
  // different cost, and a different set of order lines. They never saw their
  // own item at all, and nothing in the response said whose it was.
  //
  // `acquisitionCostMinor` is in this projection and is the field this module's
  // own comment singles out — "one wrong argument away from publishing what a
  // shop paid for a handbag". It is excluded from `DISCLOSABLE_FIELDS` and
  // cannot be added by configuration, so the public endpoint cannot leak it by
  // any setting. The operator endpoint handed it to any tenant that asked.
  //
  // F-073: a reach over every organisation still matched several rows and took
  // whichever came first. Several matches now resolve to the acting
  // organisation's own piece, and without one the operator is asked to say
  // which organisation they mean rather than shown somebody's at random.
  const items = await prisma.inventoryItem.findMany({
    where: { serial, ...whereForOrg(reach.orgScope, reach.organizationId) },
    select: {
      id: true,
      organizationId: true,
      serial: true,
      state: true,
      condition: true,
      acquiredAt: true,
      acquisitionCostMinor: true,
      acquisitionCurrencyCode: true,
      note: true,
      productUnitId: true,
      productUnit: { select: { code: true, translationGroupId: true } },
      orderLines: {
        select: {
          id: true,
          orderId: true,
          order: { select: { orderNumber: true, createdAt: true } },
        },
      },
    },
  });
  const item =
    items.length > 1
      ? items.find((candidate) => candidate.organizationId === reach.organizationId)
      : items[0];
  if (items.length > 1 && !item) {
    throw new ConflictError({ messageKey: "inventory.serial_in_several_organizations" });
  }
  if (!item) throw new NotFoundError({ messageKey: "inventory.item_not_found" });
  // F-073: what a piece cost is `inventory_cost.view`'s, a right of its own, and
  // is left out for an operator who holds only `inventory.view`.
  const {
    organizationId: _organizationId,
    acquisitionCostMinor,
    acquisitionCurrencyCode,
    ...rest
  } = item;
  return options.mayReadCost ? { ...rest, acquisitionCostMinor, acquisitionCurrencyCode } : rest;
}
