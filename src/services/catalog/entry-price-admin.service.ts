import type { Prisma } from "../../generated/prisma/client.js";
import {
  deleteEntryPrice,
  findEntryPriceById,
  listEntryPricesPage,
  saveEntryPrice,
  statePriceChanged,
} from "../../repositories/catalog/entry-price.repository.js";
import { findEntryInOrganization } from "../../repositories/content/entry.repository.js";
import { findPriceListById } from "../../repositories/commerce/customer-group.repository.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import { findCurrency } from "../currency/currency.service.js";
import { NotFoundError, ValidationError } from "../../utils/app-error.js";
import { assertPriceAmounts, assertPriceListHoldsCurrency } from "./price-validation.js";
import { readBasePrice } from "./price-resolver.js";
import { pageMeta } from "../../utils/pagination.js";
import { entryPriceListContract } from "../../models/catalog/entry-price.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { prisma } from "../../database/prisma.js";
import { bustContentPagesForEntry } from "../../modules/content/public/pages.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { observePrice } from "./price-history.service.js";
import { getReportTimeZone } from "../settings/report-settings.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Authoring per-currency prices (M29 T29.9).
 *
 * The whole point of an authored price is that it is a *decision*, so this
 * service refuses everything that would make it accidental: an unknown or
 * inactive currency, a fractional or negative amount, a struck-through price
 * below the price, or an inverted validity window.
 */

export interface EntryPriceBody {
  currencyCode: string;
  amountMinor: number;
  compareAtMinor?: number | null;
  priceListId?: string | null;
  /** One of the product's units: the price is that unit's override (M79 T79.3). */
  productUnitId?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
}

export interface EntryPriceDTO {
  id: string;
  currencyCode: string;
  priceListId: string | null;
  productUnitId: string | null;
  amountMinor: number;
  compareAtMinor: number | null;
  validFrom: string | null;
  validTo: string | null;
  onSale: boolean;
}

function toDTO(row: {
  id: string;
  currencyCode: string;
  priceListId: string | null;
  productUnitId: string | null;
  amountMinor: number;
  compareAtMinor: number | null;
  validFrom: Date | null;
  validTo: Date | null;
}): EntryPriceDTO {
  return {
    id: row.id,
    currencyCode: row.currencyCode,
    priceListId: row.priceListId,
    productUnitId: row.productUnitId,
    amountMinor: row.amountMinor,
    compareAtMinor: row.compareAtMinor,
    validFrom: row.validFrom?.toISOString() ?? null,
    validTo: row.validTo?.toISOString() ?? null,
    onSale: row.compareAtMinor !== null && row.compareAtMinor > row.amountMinor,
  };
}

/**
 * The entry these prices hang off, narrowed by the caller (#1053).
 *
 * 🔴 A fourth `requireEntry` resolving through the unnarrowed `findEntryById`,
 * after the layout one (#966), the block one and the translation one. This is
 * the surface where it matters most: a price is money, and every read and write
 * on `/admin/entries/{id}/prices` came through here. An operator in one
 * organisation could read what another charges and change it.
 *
 * Found by auditing #1053's fifteen resolvers at the end of the wave rather
 * than by a report, which is the argument for the queue existing at all.
 */
async function requireEntry(entryId: string, access: AdminAccess) {
  const entry = await findEntryInOrganization(entryId, access);
  if (!entry || entry.deletedAt) throw new NotFoundError({ messageKey: "entry.not_found" });
  return entry;
}

function parseDate(value: string | null | undefined, key: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new ValidationError({ [key]: "price.invalid_date" });
  return parsed;
}

/**
 * Every authored price for an entry, plus the base price it falls back to — so
 * the admin screen can show "EUR 1,200.00 (base)" alongside the rows without a
 * second call.
 */
export async function listEntryPricesForAdmin(
  entryId: string,
  access: AdminAccess,
  query: ListQueryInput = {},
) {
  const entry = await requireEntry(entryId, access);
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = entryPriceListContract.resolve(query, dateContext);
  const { rows, total } = await listEntryPricesPage(entryId, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return {
    prices: rows.map(toDTO),
    // The entry's own base price is a scalar on the entry, not a row in the
    // paginated set — it is returned whole on every page.
    base: readBasePrice((entry.data ?? {}) as Prisma.InputJsonObject),
    ...pageMeta(total, page),
  };
}

/** The columns of a price an audit row keeps: what it cost, in which list, unit, currency and period (F-381). */
function auditShape(row: ReturnType<typeof toDTO> | null) {
  if (!row) return null;
  return {
    id: row.id,
    currencyCode: row.currencyCode,
    priceListId: row.priceListId,
    productUnitId: row.productUnitId,
    amountMinor: row.amountMinor,
    compareAtMinor: row.compareAtMinor,
    validFrom: row.validFrom,
    validTo: row.validTo,
  };
}

export async function saveEntryPriceForAdmin(
  entryId: string,
  body: EntryPriceBody,
  access: AdminAccess,
  /** Who saves: given, the write is audited with the row before and after (F-381). */
  actorId?: string,
): Promise<EntryPriceDTO> {
  const entry = await requireEntry(entryId, access);
  // Resolving the currency is also the existence + active check. A currency
  // the caller NAMED in the body, so an unknown or deactivated one is a 422
  // naming the field rather than a 404 (#859).
  const currency = await findCurrency(body.currencyCode);
  if (!currency) {
    // The key interpolates `{code}`, and a `details.fields` value is rendered
    // with the ERROR's params — so an unbound one reaches the panel as a brace.
    throw new ValidationError(
      { currencyCode: "currency.not_found" },
      { messageKey: "currency.not_found", params: { code: body.currencyCode } },
    );
  }
  /*
   * And the list beside it (#868). Both references on this body are resolved
   * BEFORE the transaction, for the same two reasons: an unresolved id reaches
   * the foreign key and escapes as an unmapped `P2003` — a 500 out of a write
   * that also owes a history bar — and a list in another currency is worse,
   * because it is a 200 nobody looks at. The row it writes is unreachable
   * through the resolver that selects a list by currency.
   */
  const priceList = body.priceListId ? await findPriceListById(body.priceListId) : null;
  if (body.priceListId && !priceList)
    throw new NotFoundError({ messageKey: "price_list.not_found" });
  if (priceList) assertPriceListHoldsCurrency(priceList, currency.code);
  assertPriceAmounts(body.amountMinor, body.compareAtMinor);
  /*
   * And the unit (M79 T79.3): one of THIS product's, on sale. The entry was
   * resolved within the caller's organisation, and the unit is found through
   * the entry's own translation group, so another product's unit, another
   * organisation's, and one that does not exist are the same 404.
   */
  const unit = body.productUnitId
    ? await prisma.productUnit.findFirst({
        where: {
          id: body.productUnitId,
          translationGroupId: entry.translationGroupId,
          retiredAt: null,
          // A variant. A product's own unit is priced by the product's price:
          // an override on it would be charged in a cart and shown nowhere.
          isImplicit: false,
          ...whereForOrg(access.orgScope, access.organizationId),
        },
        select: { id: true },
      })
    : null;
  if (body.productUnitId && !unit) {
    throw new NotFoundError({ messageKey: "inventory.unit_not_found" });
  }

  const validFrom = parseDate(body.validFrom, "validFrom");
  const validTo = parseDate(body.validTo, "validTo");
  if (validFrom && validTo && validTo.getTime() <= validFrom.getTime()) {
    throw new ValidationError({ validTo: "price.window_inverted" });
  }

  const at = new Date();
  const timeZone = await getReportTimeZone();

  /*
   * The price and its history bar commit together (M55 T55.1b AC12).
   *
   * Not because a failed fold should cost somebody their price edit — it will,
   * and that is the accepted cost — but because the opposite arrangement loses
   * the observation permanently. The old amount is overwritten in place and is
   * recorded nowhere else, so a fold that fails after the write has nothing to
   * be retried FROM. This is the same rule M50 established for the order effect
   * ledger (#285).
   */
  let previous: Parameters<typeof toDTO>[0] | null = null;
  const saved = await prisma.$transaction(async (tx) => {
    previous = await tx.entryPrice.findFirst({
      where: {
        entryId,
        currencyCode: currency.code,
        priceListId: priceList?.id ?? null,
        productUnitId: unit?.id ?? null,
      },
    });
    const row = await saveEntryPrice(
      entryId,
      currency.code,
      priceList?.id ?? null,
      {
        amountMinor: body.amountMinor,
        compareAtMinor: body.compareAtMinor ?? null,
        validFrom: validFrom ?? null,
        validTo: validTo ?? null,
      },
      tx,
      unit?.id ?? null,
    );
    if (feedsPriceHistory(row, at)) {
      await observePrice(
        tx,
        { entryId, currencyCode: currency.code, listMinor: row.amountMinor, at },
        timeZone,
      );
    }
    // Told to a storefront in the same transaction (`commerce.price.changed`).
    await statePriceChanged(tx, entryId, [currency.code]);
    return row;
  });
  // The composed page and the facets carry the price: refresh them now, not at the TTL (F-379).
  await bustContentPagesForEntry(entryId);
  const after = toDTO(saved);
  if (actorId) {
    await recordAudit({
      actorId,
      action: AuditAction.EntryPriceWrite,
      targetType: AuditTargetType.Entry,
      targetId: entryId,
      metadata: asRecord(
        JSON.stringify({
          currencyCode: after.currencyCode,
          amountMinor: after.amountMinor,
          before: auditShape(previous ? toDTO(previous) : null),
          after: auditShape(after),
        }),
      ),
    });
  }
  return after;
}

/**
 * Does this row feed the price series?
 *
 * Only the PUBLIC price does (D-1): no price list, no per-unit override. And
 * only one that is actually in effect — a price staged to start next Monday is
 * not what the shop is charging today, and recording it as today's close would
 * put next week's number on this week's chart. The same three conditions are
 * the sampler's `WHERE`, and they are stated in both places because the fold
 * happens in two.
 */
function feedsPriceHistory(
  row: {
    priceListId: string | null;
    productUnitId: string | null;
    validFrom: Date | null;
    validTo: Date | null;
  },
  at: Date,
): boolean {
  if (row.priceListId !== null || row.productUnitId !== null) return false;
  if (row.validFrom && row.validFrom.getTime() > at.getTime()) return false;
  if (row.validTo && row.validTo.getTime() <= at.getTime()) return false;
  return true;
}

export async function deleteEntryPriceForAdmin(
  entryId: string,
  priceId: string,
  access: AdminAccess,
  actorId?: string,
): Promise<void> {
  await requireEntry(entryId, access);
  const row = await findEntryPriceById(priceId);
  // Scoped to the entry, so a price belonging to another entry is a 404 rather
  // than a cross-entry deletion.
  if (!row || row.entryId !== entryId) {
    throw new NotFoundError({ messageKey: "price.not_found" });
  }
  await deleteEntryPrice(priceId);
  await bustContentPagesForEntry(entryId);
  if (actorId) {
    await recordAudit({
      actorId,
      action: AuditAction.EntryPriceWrite,
      targetType: AuditTargetType.Entry,
      targetId: entryId,
      metadata: asRecord(
        JSON.stringify({ deleted: priceId, before: auditShape(toDTO(row)), after: null }),
      ),
    });
  }
}

/** A value through JSON, so a date or an amount is the text an audit row stores. */
function asRecord(json: string): Prisma.InputJsonObject {
  return JSON.parse(json) as Prisma.InputJsonObject;
}
