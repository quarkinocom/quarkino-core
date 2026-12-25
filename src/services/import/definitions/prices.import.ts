import { pricesExport } from "../../export/definitions/prices.export.js";
import { prisma } from "../../../database/prisma.js";
import { findTermIdsForEntries } from "../../../repositories/catalog/campaign.repository.js";
import { statePriceChanged } from "../../../repositories/catalog/entry-price.repository.js";
import {
  groupAuthoredByEntry,
  resolvePrice,
  type PriceContext,
  type ResolvedPrice,
} from "../../catalog/price-resolver.js";
import { buildPriceContext, type PriceContextInput } from "../../catalog/price.service.js";
import { priceListHoldsCurrency } from "../../catalog/price-validation.js";
import { defineImporter } from "../define.js";
import type {
  ImportCellError,
  ImportRunContext,
  ImportValue,
  MatchResult,
  PreviewEffect,
  PreviewEffectPrice,
  PreviewEffectRow,
  PreviewEffectSubject,
} from "../types.js";

/**
 * The price importer (M42 T42.3d) — the one importer in scope, and the one the
 * precedent proved was worth the most.
 *
 * ## Its columns are the exporter's, and that is what makes AC1 provable
 *
 * Nothing here declares a column. `exporterKey` points at `catalog.prices` and
 * the engine derives the set — same keys, same labels, same types, same order.
 * AC1 asks that an unmodified export re-import as zero changes, and the usual
 * way to fail it is a pair that agrees today and drifts next month. There is
 * nothing to drift: one list, one source.
 *
 * ## Why the whole identity is read-only
 *
 * `reference`, `productUnit`, `priceList` and `currency` together ARE the
 * record — `EntryPrice` is unique on exactly that tuple. Treating any of them
 * as writable would let a corrected spreadsheet silently rename a price into a
 * different product's, which looks like an update and is a move. So they match,
 * and `amountMinor`, `compareAtMinor`, `validFrom` and `validTo` are what an
 * import may change.
 *
 * ## Money is validated against the CURRENCY's minor unit, not against two
 *
 * AC7, and it is the reason `Currency.minorUnit` exists. JPY and IRT have no
 * minor unit at all and TND has three, so "amounts are in cents" is wrong for a
 * third of the world. The column type already refuses a decimal (T42.2a); what
 * this adds is the currency-specific part — an amount is an integer number of
 * THAT currency's minor units, and a row naming a currency the instance does
 * not have is refused rather than defaulted.
 *
 * ## What is NOT here: a change-history entry per price
 *
 * `EntryPrice` does not carry a change history — tracking is opt-in and eight
 * models have it (D37.1, D42.8). The record of what an import did to prices is
 * the touched-record ledger, which covers every model and is what T42.2e built
 * it for. Adding `EntryPrice` to the history registry to satisfy the wording
 * would make the largest table in the system grow by every repricing, which is
 * the decision D42.8 declined to reverse by the back door.
 */

/** Blank is a legitimate value here: "no price list" is the base price. */
function text(values: Record<string, ImportValue>, key: string): string {
  const value = values[key];
  return value === null || value === undefined ? "" : String(value);
}

/**
 * Find the price this row refers to.
 *
 * The three cases are the point (see {@link MatchResult}). `out_of_scope` is
 * returned for a product that EXISTS in another organisation, which is the case
 * that would otherwise create a duplicate price against a product this operator
 * cannot see — AC4, and the precedent's documented bug.
 */
/**
 * A row's unit: the one with this code among its OWN product's units (#1292).
 *
 * It was the first unit on the instance carrying the code, so a row for one
 * product could name another's unit — another organisation's, even — and
 * write an override for it that no read would ever apply, reported as
 * created. A product's units share its translation group, which is the unit's
 * binding (D38.5); another product's code is simply not one of this product's.
 */
function unitOfProduct(
  context: ImportRunContext,
  translationGroupId: string,
  code: string,
): Promise<{ id: string } | null> {
  return context.tx.productUnit.findFirst({
    where: { code, translationGroupId },
    select: { id: true },
  });
}

/**
 * The entry a row's reference names, read inside the type and the language the
 * row gives (F-194).
 *
 * A slug is unique per (type, language) only. A file exported before those two
 * columns existed still imports when its reference names one entry; one that
 * names several is refused as ambiguous rather than priced at whichever came
 * first.
 */
async function entryOfReference(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<
  | { kind: "found"; entry: { id: string; organizationId: string; translationGroupId: string } }
  | { kind: "none" }
  | { kind: "ambiguous" }
> {
  const slug = text(values, "reference");
  if (!slug) return { kind: "none" };
  const typeKey = text(values, "typeKey");
  const locale = text(values, "locale");
  const all = await context.tx.entry.findMany({
    where: {
      slug,
      ...(typeKey ? { contentType: { key: typeKey } } : {}),
      ...(locale ? { locale } : {}),
    },
    select: { id: true, organizationId: true, translationGroupId: true },
  });
  if (all.length === 0) return { kind: "none" };
  // Ambiguity is judged inside the caller's reach: twins elsewhere are not
  // theirs to be told about. With none inside it, the first one found is
  // returned and the caller's scope check answers `out_of_scope` as before.
  const scopeOrg = (context.scope.where as { organizationId?: string }).organizationId;
  const reachable = scopeOrg ? all.filter((entry) => entry.organizationId === scopeOrg) : all;
  if (reachable.length > 1) return { kind: "ambiguous" };
  return { kind: "found", entry: reachable[0] ?? all[0]! };
}

async function findPrice(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<MatchResult> {
  const scopeWhere = context.scope.where as { organizationId?: string };

  // Deliberately UNSCOPED, then compared. Looking only inside the operator's
  // organisation would answer "not found" for somebody else's product, and
  // "not found" is what makes an importer create a second one.
  const found = await entryOfReference(values, context);
  // An ambiguous reference is reported by `validateRow`; it is never matched.
  if (found.kind !== "found") return { kind: "none" };
  const entry = found.entry;
  if (scopeWhere.organizationId && entry.organizationId !== scopeWhere.organizationId) {
    return { kind: "out_of_scope" };
  }

  const unitCode = text(values, "productUnit");
  const listKey = text(values, "priceList");
  const unit = unitCode ? await unitOfProduct(context, entry.translationGroupId, unitCode) : null;
  const list = listKey
    ? await context.tx.priceList.findFirst({ where: { key: listKey }, select: { id: true } })
    : null;

  // A named unit or price list that does not exist cannot be matched OR
  // created — the row names something the instance has never heard of, and
  // inventing it would be an import silently extending the catalogue's
  // vocabulary. `validateRow` reports it; this just declines to match.
  if ((unitCode && !unit) || (listKey && !list)) return { kind: "none" };

  const price = await context.tx.entryPrice.findFirst({
    where: {
      entryId: entry.id,
      productUnitId: unit?.id ?? null,
      priceListId: list?.id ?? null,
      currencyCode: text(values, "currency"),
    },
    select: { id: true },
  });
  return price ? { kind: "matched", id: price.id } : { kind: "none" };
}

/** Everything the column types cannot express (AC3, AC7). */
async function validatePriceRow(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<ImportCellError[]> {
  const errors: ImportCellError[] = [];

  const code = text(values, "currency").toUpperCase();
  const currency = code
    ? await context.tx.currency.findUnique({
        where: { code },
        select: { minorUnit: true, isActive: true },
      })
    : null;

  if (!currency) {
    errors.push({ column: "currency", key: "transfer.import.price.unknown_currency", value: code });
  }

  const amount = values.amountMinor;
  if (typeof amount === "number") {
    if (amount < 0) {
      errors.push({
        column: "amountMinor",
        key: "transfer.import.price.negative_amount",
        value: String(amount),
      });
    }
    // AC7. The column type already refused a decimal; this is the part that
    // needs the currency, and it is why the check cannot live in `coerce.ts`.
    if (!Number.isInteger(amount)) {
      errors.push({
        column: "amountMinor",
        key: "transfer.import.price.not_minor_units",
        value: String(amount),
      });
    }
  } else if (amount !== null && amount !== undefined) {
    errors.push({
      column: "amountMinor",
      key: "transfer.import.price.not_minor_units",
      value: String(amount),
    });
  }

  const compareAt = values.compareAtMinor;
  if (typeof compareAt === "number" && typeof amount === "number" && compareAt < amount) {
    // A struck-through price BELOW the price it is struck through against is a
    // discount of a negative amount. The database says `>=`; saying so here
    // means the operator learns it from their own row rather than from a
    // constraint violation with no row number in it.
    errors.push({
      column: "compareAtMinor",
      key: "transfer.import.price.compare_at_below_amount",
      value: String(compareAt),
    });
  }

  const reference = text(values, "reference");
  const found = await entryOfReference(values, context);
  const entry = found.kind === "found" ? found.entry : null;
  if (found.kind === "ambiguous") {
    errors.push({
      column: "reference",
      key: "transfer.import.price.ambiguous_reference",
      value: reference,
    });
  } else if (!entry) {
    errors.push({
      column: "reference",
      key: "transfer.import.price.unknown_reference",
      value: reference,
    });
  }

  const unitCode = text(values, "productUnit");
  // Only once the product is known: a unit is one of a product's, and a row
  // with no product has already been refused for that.
  if (unitCode && entry) {
    const unit = await unitOfProduct(context, entry.translationGroupId, unitCode);
    if (!unit) {
      errors.push({
        column: "productUnit",
        key: "transfer.import.price.unknown_unit",
        value: unitCode,
      });
    }
  }

  const listKey = text(values, "priceList");
  if (listKey) {
    const list = await context.tx.priceList.findFirst({
      where: { key: listKey },
      select: { id: true, currencyCode: true },
    });
    if (!list) {
      errors.push({
        column: "priceList",
        key: "transfer.import.price.unknown_price_list",
        value: listKey,
      });
      // The list existing is not the whole of the reference being valid (#868).
      // A row naming a real list in another currency creates a price the
      // resolver — which picks a list by `(group, currency)` — will never
      // select, and an import is where a hundred of them arrive at once.
    } else if (!priceListHoldsCurrency(list, code)) {
      errors.push({
        column: "priceList",
        key: "transfer.import.price.price_list_currency",
        value: listKey,
      });
    }
  }

  return errors;
}

/** A date column that the export writes as an ISO string and blank for null. */
function dateOrNull(value: ImportValue): Date | null {
  if (value === null || value === undefined || value === "") return null;
  return value instanceof Date ? value : new Date(String(value));
}

/**
 * The resolved effect a preview shows beside the stored one (M57 T57.9, #673).
 *
 * ## No second pricing engine, and this is the sentence that guarantees it
 *
 * Everything below prepares inputs for `resolvePrice` — the SAME pure function
 * the storefront card, the cart line and the order desk resolve through — and
 * then reads its answer. There is no arithmetic here, no precedence rule and no
 * campaign logic. If pricing changes, this changes with it, because it never
 * knew the rules in the first place.
 *
 * M42 declined this deliberately and said why: `PreviewRow` describes one row's
 * action, and a resolved effect is one row times N buyer contexts. The missing
 * piece was a SHAPE, not a resolver — which is why the fix is one optional hook
 * and a bounded, labelled context list.
 *
 * ## The bound is the design
 *
 * The temptation is the cross product: every currency, every price list, every
 * group, every row. That is a preview nobody reads and a query count nobody
 * bounded. So: the default context plus the active price lists, capped, over
 * the rows the operator is already being shown — and the number left out
 * travels with the answer, because a truncation that does not say it truncated
 * is worse than none.
 *
 * ## Why there is no per-customer-group context
 *
 * A group changes a price through the price LIST it points at, and each active
 * list is already a context here. Nothing else about a group reaches
 * `resolvePrice`'s amount: `CampaignScope` is `ALL | CONTENT_TYPE | TERM |
 * ENTRY | PRICE_LIST` and has no group case, so a group with no list of its own
 * resolves the figure the default context already shows. Listing it would add a
 * labelled duplicate, which is the opposite of telling an operator which figure
 * belongs to whom.
 */

/** Buyer contexts per preview. The bound is the design — see above. */
const MAX_EFFECT_CONTEXTS = 4;

/** The columns `resolvePrice` consumes, plus the entry they hang off. */
const AUTHORED_SELECT = {
  entryId: true,
  currencyCode: true,
  priceListId: true,
  amountMinor: true,
  compareAtMinor: true,
  validFrom: true,
  validTo: true,
  productUnitId: true,
} as const;

interface EffectContext {
  key: string;
  labelKey: string;
  /** Filled from the built context when the shop's own currency decides it. */
  label: string;
  input: PriceContextInput;
}

/**
 * The contexts worth resolving in, most specific first, and how many were left.
 *
 * `PriceList` is instance-wide by owner decision (`scoped-tables.ts`), so this
 * read has no organisation to narrow by — the same reason `CustomerGroup` and
 * `Campaign` are recorded there as `global_`.
 */
async function effectContexts(
  context: ImportRunContext,
): Promise<{ used: EffectContext[]; omitted: number }> {
  const at = context.now;
  const lists = await context.tx.priceList.findMany({
    where: {
      isActive: true,
      AND: [
        { OR: [{ validFrom: null }, { validFrom: { lte: at } }] },
        { OR: [{ validTo: null }, { validTo: { gt: at } }] },
      ],
    },
    orderBy: [{ priority: "desc" }, { key: "asc" }],
    select: { id: true, name: true, currencyCode: true },
  });

  const candidates: EffectContext[] = [
    // The shop's own default: no price list, no buyer. Its label is the
    // currency, which is only known once the context has been built.
    { key: "default", labelKey: "transfer.preview.effect.context.default", label: "", input: {} },
    ...lists.map((list) => ({
      key: `price_list:${list.id}`,
      labelKey: "transfer.preview.effect.context.price_list",
      label: list.name,
      input: { currency: list.currencyCode, priceListId: list.id },
    })),
  ];

  return {
    used: candidates.slice(0, MAX_EFFECT_CONTEXTS),
    omitted: Math.max(0, candidates.length - MAX_EFFECT_CONTEXTS),
  };
}

/**
 * A resolved price as the effect reports it.
 *
 * `null` is "not for sale" and becomes a CASE, never a zero. `resolvePrice`
 * returns it for a type whose `pricing_enabled` is off and for one with nothing
 * authored, and an operator told their repriced product will cost nothing is
 * being told something false.
 */
function toEffectPrice(price: ResolvedPrice | null): PreviewEffectPrice {
  if (!price) return { forSale: false };
  return {
    forSale: true,
    amountMinor: price.amountMinor,
    currency: price.currency.code,
    source: price.source,
    ...(price.approximate ? { approximate: true as const } : {}),
    ...(price.campaign ? { campaignKey: price.campaign.campaignKey } : {}),
  };
}

/** The contexts as they leave — the input that built them is not the operator's business. */
function labelled(used: readonly EffectContext[]) {
  return used.map(({ key, labelKey, label }) => ({ key, labelKey, label }));
}

async function pricePreviewEffect(
  subjects: readonly PreviewEffectSubject[],
  context: ImportRunContext,
): Promise<Omit<PreviewEffect, "omittedRows">> {
  const at = context.now;
  const slugs = [...new Set(subjects.map((subject) => text(subject.values, "reference")))];
  const entries = await context.tx.entry.findMany({
    where: { slug: { in: slugs }, ...context.scope.where },
    select: { id: true, slug: true, data: true, contentType: { select: { key: true } } },
  });
  const { used, omitted } = await effectContexts(context);
  if (entries.length === 0) {
    return { kind: "price", contexts: labelled(used), rows: [], omittedContexts: omitted };
  }

  const bySlug = new Map(entries.map((entry) => [entry.slug, entry]));
  const entryIds = entries.map((entry) => entry.id);

  // AFTER — read through the TRANSACTION, so these are the rows the applies
  // just wrote. AC3 is exactly this line: resolved anywhere else, the operator
  // is shown today's figure and told it is tomorrow's.
  const after = groupAuthoredByEntry(
    await context.tx.entryPrice.findMany({
      where: { entryId: { in: entryIds } },
      select: AUTHORED_SELECT,
    }),
  );
  // BEFORE — the COMMITTED state, which is the pre-import one by definition.
  // The transaction cannot show it, because the transaction is what changed it;
  // and a preview that could not say what the price is TODAY would be asking an
  // operator to approve a difference it declined to show them.
  const beforeRows = await prisma.entryPrice.findMany({
    where: { entryId: { in: entryIds } },
    select: { id: true, ...AUTHORED_SELECT },
  });
  const before = groupAuthoredByEntry(beforeRows);
  const beforeById = new Map(beforeRows.map((row) => [row.id, row]));

  // One built context per (context, content type) — the type decides
  // `pricing_enabled` and the shop's own currency, so it cannot be hoisted out.
  // Bounded by contexts times the SAMPLED rows' distinct types, never by the
  // file's length (AC7).
  const typeKeys = [...new Set(entries.map((entry) => entry.contentType.key))];
  const built = new Map<string, PriceContext>();
  for (const effectContext of used) {
    for (const typeKey of typeKeys) {
      const ctx = await buildPriceContext({ ...effectContext.input, typeKey, at });
      built.set(`${effectContext.key}|${typeKey}`, ctx);
      if (!effectContext.label) effectContext.label = ctx.currency.code;
    }
  }

  // One more batched read, and only when a TERM-scoped campaign could use it —
  // the same test `resolvePricesFor` applies, for the same reason.
  const needsTerms = [...built.values()].some((ctx) =>
    (ctx.campaigns ?? []).some((campaign) => campaign.scope === "TERM"),
  );
  const termsByEntry = needsTerms ? await findTermIdsForEntries(entryIds) : undefined;

  const rows: PreviewEffectRow[] = [];
  for (const subject of subjects) {
    const entry = bySlug.get(text(subject.values, "reference"));
    if (!entry) continue;
    const typeKey = entry.contentType.key;
    const data = entry.data as Record<string, unknown>;
    const priced = { entryId: entry.id, typeKey };

    rows.push({
      rowNumber: subject.rowNumber,
      storedBeforeMinor: subject.recordId
        ? (beforeById.get(subject.recordId)?.amountMinor ?? null)
        : null,
      storedAfterMinor: Number(subject.values.amountMinor ?? 0),
      charged: used.map((effectContext) => {
        const base = built.get(`${effectContext.key}|${typeKey}`)!;
        const ctx = termsByEntry ? { ...base, termsByEntry } : base;
        return {
          contextKey: effectContext.key,
          before: toEffectPrice(resolvePrice(data, before.get(entry.id) ?? [], ctx, priced)),
          after: toEffectPrice(resolvePrice(data, after.get(entry.id) ?? [], ctx, priced)),
        };
      }),
    });
  }

  return { kind: "price", contexts: labelled(used), rows, omittedContexts: omitted };
}

export const pricesImport = defineImporter(
  {
    key: "catalog.prices",
    label: "Prices",
    labelKey: "commerce_transfer.import.catalog_prices.label",
    description:
      "Reprice a catalogue from a spreadsheet. Amounts are integer minor units of the row's own " +
      "currency, which is what makes the round trip lossless.",
    descriptionKey: "commerce_transfer.import.catalog_prices.description",
    exporterKey: "catalog.prices",
    // The WRITE permission, never the exporter's read one: being allowed to take
    // a file of prices out is not being allowed to put one back.
    permission: "content_types.edit",
    model: "EntryPrice",
    // The identity tuple. `EntryPrice` is unique on exactly these four, so a
    // writable one would let a corrected file move a price to another product.
    readOnly: ["reference", "typeKey", "locale", "productUnit", "priceList", "currency"],
    match: { columns: ["reference", "productUnit", "priceList", "currency"], find: findPrice },
    validateRow: validatePriceRow,
    previewEffect: pricePreviewEffect,

    apply: async (values, existing, context) => {
      const amountMinor = Number(values.amountMinor ?? 0);
      const compareAtMinor =
        values.compareAtMinor === null || values.compareAtMinor === undefined
          ? null
          : Number(values.compareAtMinor);
      const validFrom = dateOrNull(values.validFrom ?? null);
      const validTo = dateOrNull(values.validTo ?? null);

      if (existing) {
        const current = await context.tx.entryPrice.findUniqueOrThrow({
          where: { id: existing.id },
          select: {
            amountMinor: true,
            compareAtMinor: true,
            validFrom: true,
            validTo: true,
            entryId: true,
            currencyCode: true,
          },
        });
        // AC1's mechanism, and the reason it is a SKIP rather than a no-op
        // update: re-importing an unmodified export must report zero updates and
        // leave the ledger empty, not rewrite every row with identical data.
        const same =
          current.amountMinor === amountMinor &&
          current.compareAtMinor === compareAtMinor &&
          current.validFrom?.getTime() === validFrom?.getTime() &&
          current.validTo?.getTime() === validTo?.getTime();
        if (same) return { action: "skip", recordId: existing.id, model: "EntryPrice" };

        await context.tx.entryPrice.update({
          where: { id: existing.id },
          data: { amountMinor, compareAtMinor, validFrom, validTo },
        });
        // One event per product however many of its rows the file holds: each
        // row folds its currency into the product's waiting event.
        await statePriceChanged(context.tx, current.entryId, [current.currencyCode]);
        return { action: "update", recordId: existing.id, model: "EntryPrice" };
      }

      const entry = await context.tx.entry.findFirstOrThrow({
        where: { slug: text(values, "reference") },
        select: { id: true, translationGroupId: true },
      });
      const unitCode = text(values, "productUnit");
      const listKey = text(values, "priceList");
      const unit = unitCode
        ? await unitOfProduct(context, entry.translationGroupId, unitCode)
        : null;
      const list = listKey
        ? await context.tx.priceList.findFirst({ where: { key: listKey }, select: { id: true } })
        : null;

      const created = await context.tx.entryPrice.create({
        data: {
          entryId: entry.id,
          currencyCode: text(values, "currency"),
          productUnitId: unit?.id ?? null,
          priceListId: list?.id ?? null,
          amountMinor,
          compareAtMinor,
          validFrom,
          validTo,
        },
      });
      await statePriceChanged(context.tx, entry.id, [created.currencyCode]);
      return { action: "create", recordId: created.id, model: "EntryPrice" };
    },
  },
  pricesExport,
);
