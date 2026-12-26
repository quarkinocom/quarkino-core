import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AVAILABILITY, PIECE_UNIT_KEY } from "../../services/inventory/constants.js";
import { recordMovement } from "../../services/inventory/ledger.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { ConflictError } from "../../utils/app-error.js";
import { offeredAvailability } from "../../utils/unit-on-offer-sql.js";

/**
 * Reading and minting a product's sellable units (M38 T38.1b).
 *
 * ## Why the implicit unit is created lazily
 *
 * The T38.1b migration mints one unit for every product that already exists, so
 * an upgraded shop is complete the moment it deploys. What it cannot do is mint
 * one for a product created afterwards, and there are two ways to cover that: a
 * hook in `createEntry`, or creating on first use.
 *
 * First use wins, for a reason worth stating. `createEntry` mints EVERY entry —
 * brands, collections, articles — so a hook there would have to ask the sale
 * rules "is this a shop type?" on every content write, and would still leave a
 * gap for every row written by a seed, a fixture or an import that reasonably
 * goes straight to Prisma. Creating on first use has no gap by construction:
 * the paths that need a unit are exactly the paths that create one.
 *
 * The race is real and is handled by the database rather than by checking
 * first. `product_units_one_implicit_per_entry` is a partial unique index, so
 * two concurrent reserves of a brand-new product cannot both mint a unit — one
 * wins, the other reads the winner's row.
 */

export interface ProductUnitRow {
  id: string;
  organizationId: string;
  /** The PRODUCT this is a unit of — a translation group, not a row (D38.5). */
  translationGroupId: string;
  code: string | null;
  availability: string;
  quantity: number;
  isImplicit: boolean;
  position: number;
}

const SELECT = {
  id: true,
  organizationId: true,
  translationGroupId: true,
  code: true,
  availability: true,
  quantity: true,
  isImplicit: true,
  position: true,
} as const;

/** Run `body` in the caller's transaction, or in one of our own. */
function inTransaction<T>(
  client: Prisma.TransactionClient | undefined,
  body: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return client ? body(client) : prisma.$transaction(body);
}

/**
 * The product's implicit unit, minted from the entry's own values if it is not
 * there yet. Idempotent, and safe to call concurrently.
 *
 * Takes an ENTRY id because that is what every caller has, and resolves it to
 * the entry's translation GROUP, which is what stock actually belongs to
 * (D38.5). Two sisters therefore resolve to the same unit — which is the whole
 * point: they are one product and one physical piece.
 *
 * The mint copies `reference` and `availability` off the entry for the same
 * reason the migration does: the unit must start life saying exactly what the
 * product already says, or the first read after it appears is a behaviour
 * change nobody asked for.
 */
export async function ensureImplicitUnit(
  entryId: string,
  client?: Prisma.TransactionClient,
): Promise<ProductUnitRow> {
  return inTransaction(client, async (tx) => {
    const entry = await tx.entry.findUniqueOrThrow({
      where: { id: entryId },
      select: { data: true, organizationId: true, translationGroupId: true },
    });

    const existing = await tx.productUnit.findFirst({
      where: { translationGroupId: entry.translationGroupId, isImplicit: true },
      select: SELECT,
    });
    if (existing) return existing;
    // A product sold by variant has no unit of its own: its first variant took
    // it (M79 D79.2). Minting another here would put a second, unnamed thing on
    // sale beside the sizes, with an opening balance nobody counted. That holds
    // when every variant has been retired too: the operator starts again with
    // a variant, not with a piece that appears on its own.
    const variants = await tx.productUnit.count({
      where: { translationGroupId: entry.translationGroupId },
    });
    if (variants > 0) throw new ConflictError({ messageKey: "inventory.variant_required" });
    const data = (entry.data ?? {}) as Record<string, unknown>;
    const reference =
      typeof data.reference === "string" && data.reference.trim() !== "" ? data.reference : null;
    const availability =
      data.availability === "reserved" || data.availability === "sold"
        ? (data.availability as string)
        : "in_stock";
    const unitOfMeasure = await tx.unitOfMeasure.findUniqueOrThrow({
      where: { key: PIECE_UNIT_KEY },
      select: { id: true },
    });

    // A code names one live unit of an organisation (M79 D79.4). The
    // reference is unique among products, and a unit's code is a copy of it
    // taken here and not kept since, so another product's unit may still hold
    // this one. The product is sold either way: it is minted without the copy.
    const taken =
      reference !== null &&
      (await tx.productUnit.findFirst({
        where: { organizationId: entry.organizationId, code: reference, retiredAt: null },
        select: { id: true },
      })) !== null;

    // The create runs under a savepoint: when it loses at the unique index the
    // database has aborted the transaction, and nothing may be read in it until
    // the abort is rolled back to here (F-478).
    await tx.$executeRaw`SAVEPOINT implicit_unit`;
    let created;
    try {
      created = await tx.productUnit.create({
        data: {
          organizationId: entry.organizationId,
          translationGroupId: entry.translationGroupId,
          code: taken ? null : reference,
          availability,
          unitOfMeasureId: unitOfMeasure.id,
          isImplicit: true,
        },
        select: SELECT,
      });
    } catch (error) {
      // The partial unique index fired: another caller minted it first, which
      // is a correct outcome and not an error. Read theirs.
      if (!isUniqueViolation(error)) throw error;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT implicit_unit`;
      return tx.productUnit.findFirstOrThrow({
        where: { translationGroupId: entry.translationGroupId, isImplicit: true },
        select: SELECT,
      });
    }
    await tx.$executeRaw`RELEASE SAVEPOINT implicit_unit`;
    // A piece that is here counts as one, and the ledger has to say so or the
    // first reconciliation reports drift on a shop that has done nothing
    // wrong (M38 T38.3b). `sold` gets no movement: nothing arrived, and
    // inventing one would be inventing history rather than recording it.
    if (availability !== "sold") {
      await recordMovement(tx, {
        productUnitId: created.id,
        quantity: 1,
        kind: "stock_in",
        reasonKey: "opening_balance",
        note: "Opening balance recorded when the unit was created.",
      });
    }
    return { ...created, quantity: availability === "sold" ? 0 : 1 };
  });
}

/**
 * Every unit of the product an entry belongs to, in display order.
 *
 * Resolves the entry to its translation group first, so asking through the `fa`
 * sister returns exactly what asking through the `en` one does.
 */
export async function listUnitsForEntry(entryId: string): Promise<ProductUnitRow[]> {
  const entry = await prisma.entry.findUnique({
    where: { id: entryId },
    select: { translationGroupId: true },
  });
  if (!entry) return [];
  return listUnitsForGroup(entry.translationGroupId);
}

/**
 * Every unit of one product that can still be sold, addressed the way stock is
 * stored. A retired unit (M79 D79.5) is kept for the orders that name it and
 * is not among them.
 */
export function listUnitsForGroup(translationGroupId: string): Promise<ProductUnitRow[]> {
  return prisma.productUnit.findMany({
    where: { translationGroupId, retiredAt: null },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: SELECT,
  });
}

/**
 * Mirrors an entry-level availability transition onto its units.
 *
 * Called from inside the same transaction as the jsonb write it mirrors, which
 * is the only arrangement under which the two cannot disagree. Until T38.1d the
 * entry's jsonb is still the guard every transition tests against; this keeps
 * the unit truthful in the meantime so that flipping authority over to it is a
 * change of which column is READ, not a backfill.
 */
export async function mirrorAvailabilityToUnits(
  entryId: string,
  availability: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  const entry = await tx.entry.findUnique({
    where: { id: entryId },
    select: { translationGroupId: true },
  });
  if (!entry) return;
  await tx.productUnit.updateMany({
    where: { translationGroupId: entry.translationGroupId },
    data: { availability },
  });
}

/** What the purchase path needs to know about a unit a line names. */
export interface LineUnit {
  id: string;
  translationGroupId: string;
  code: string | null;
  isImplicit: boolean;
  retiredAt: Date | null;
  availability: string;
  optionValues: Prisma.JsonValue;
  maxPerOrder: number | null;
  saleFrom: Date | null;
  saleTo: Date | null;
}

const LINE_UNIT = {
  id: true,
  translationGroupId: true,
  code: true,
  isImplicit: true,
  retiredAt: true,
  availability: true,
  optionValues: true,
  maxPerOrder: true,
  saleFrom: true,
  saleTo: true,
} as const;

/** The units a set of cart lines name, by id, retired ones included. */
export async function findUnitsForLines(ids: readonly string[]): Promise<Map<string, LineUnit>> {
  if (ids.length === 0) return new Map();
  const units = await prisma.productUnit.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: LINE_UNIT,
  });
  return new Map(units.map((unit) => [unit.id, unit]));
}

/**
 * The unit a customer adds, for a product they named (M79 T79.5).
 *
 * `asked` is the unit the request names, if any. A product sold by variant
 * must be told which, and is told only one of its own on sale. A product
 * without variants has its one unit and needs no telling; naming it is allowed.
 *
 * Returns `null` for the product's own unit that nothing has minted yet: the
 * add mints it.
 */
export async function unitForAdd(
  productEntryId: string,
  asked: string | null,
): Promise<{ ok: true; unit: LineUnit | null } | { ok: false; reason: "required" | "not_found" }> {
  const entry = await prisma.entry.findUnique({
    where: { id: productEntryId },
    select: { translationGroupId: true },
  });
  if (!entry) return { ok: false, reason: "not_found" };
  const units = await prisma.productUnit.findMany({
    where: { translationGroupId: entry.translationGroupId },
    select: LINE_UNIT,
  });
  const byVariant = units.some((unit) => !unit.isImplicit);
  if (asked === null) {
    if (byVariant) return { ok: false, reason: "required" };
    return { ok: true, unit: units[0] ?? null };
  }
  const unit = units.find((candidate) => candidate.id === asked);
  if (!unit || unit.retiredAt !== null) return { ok: false, reason: "not_found" };
  return { ok: true, unit };
}

/**
 * Rewrites `data.availability` on EVERY sister of a product, from its units.
 *
 * Every sister, not just the one that was acted on, and that is the half of
 * D38.5 the storefront actually sees: the stock is the group's, so selling
 * through the English row has to make the Persian row say `sold` too. Before
 * this, each row carried its own availability and the two could disagree — a
 * customer reading the other translation would still be offered a piece that
 * had gone.
 *
 * A product with one unit reads exactly that unit, which is every product a
 * one-of-one shop has. With several, the row says what a storefront card has
 * always meant by one word: `in_stock` if anything can still be bought,
 * `reserved` if something is merely held, `sold` only when nothing is left.
 */
export async function projectToSisters(
  tx: Prisma.TransactionClient,
  translationGroupId: string,
): Promise<void> {
  // The units on offer: a retired one that still holds stock is not a reason
  // to show the product as available.
  const units = await tx.productUnit.findMany({
    where: { translationGroupId, retiredAt: null },
    select: { availability: true, quantity: true, stopSellThreshold: true },
  });
  if (units.length === 0) {
    // Nothing on offer. A product that never had a unit says what it said; one
    // whose units were all retired (M79 D79.5) has nothing left to buy.
    if ((await tx.productUnit.count({ where: { translationGroupId } })) === 0) return;
  }
  // A unit at or under its stop-sell threshold refuses the sale, so it is not
  // a reason to say the product is in stock (F-458).
  const states = new Set(units.map((unit) => offeredAvailability(unit)));
  const projected = states.has("in_stock")
    ? "in_stock"
    : states.has("reserved")
      ? "reserved"
      : "sold";
  // The version moves too (#95): an edit form read before the sale still says
  // "in stock", and saving it would put the sold piece back on offer.
  await tx.$executeRaw`
    UPDATE "entries"
    SET data = jsonb_set(data, '{availability}', ${`"${projected}"`}::jsonb),
        updated_at = NOW()
    WHERE translation_group_id = ${translationGroupId}
      AND data->>'availability' IS DISTINCT FROM ${projected}`;
}

/**
 * Copies an entry-level availability edit onto its units, when it actually
 * changed. Reads both sides rather than the write payload because `data` is
 * replaced wholesale, so "did availability change" is a question about the row
 * before and after, not about what the caller passed.
 */
export async function mirrorEntryAvailability(
  tx: Prisma.TransactionClient,
  entryId: string,
  before: { data: Prisma.JsonValue } | null,
  after: { data: Prisma.JsonValue },
): Promise<void> {
  const read = (row: { data: Prisma.JsonValue } | null): string | null => {
    const value = (row?.data ?? null) as Record<string, unknown> | null;
    return typeof value?.availability === "string" ? value.availability : null;
  };
  const next = read(after);
  if (next === null || next === read(before)) return;
  // An unrecognised token is ignored rather than written. The unit's CHECK
  // constraint would reject it and take the entry's own save down with it —
  // and a content type free-typing its availability options is a content
  // problem, not a reason a save should fail.
  if (!(AVAILABILITY as readonly string[]).includes(next)) return;
  // Stock belongs to the translation GROUP (D38.5), so an operator editing the
  // field on one sister is editing the product's availability, not that row's.
  const entry = await tx.entry.findUnique({
    where: { id: entryId },
    select: { translationGroupId: true },
  });
  if (!entry) return;
  // A product sold by variant has no single availability to edit (M79 T79.4):
  // each size is in stock or not on its own, and writing the edited word onto
  // every one of them would put a sold-out size back on sale. The product
  // reads the best of its units, so the edit is answered by putting that back.
  const variants = await tx.productUnit.count({
    where: { translationGroupId: entry.translationGroupId, isImplicit: false },
  });
  if (variants > 0) {
    await projectToSisters(tx, entry.translationGroupId);
    return;
  }
  await tx.productUnit.updateMany({
    where: { translationGroupId: entry.translationGroupId },
    data: { availability: next },
  });
}
