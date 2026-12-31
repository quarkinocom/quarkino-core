import { findPicturesByIds } from "../../repositories/media/asset.repository.js";
import { toPictureDto, type PictureDto } from "../../models/media/media-view.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { listCurrencies } from "../../repositories/currency/currency.repository.js";
import {
  createGiftPackagingOption,
  deleteGiftPackagingOption,
  findGiftPackagingOption,
  giftPackagingKeyTaken,
  listGiftPackagingOptions,
  listOfferedGiftPackaging,
  updateGiftPackagingOption,
  type GiftPackagingOptionData,
  type GiftPackagingOptionWithPrices,
  type GiftPackagingPriceInput,
} from "../../repositories/cart/gift-packaging.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import type { OrgScope } from "../authz/scope.js";
import { GIFT_PACKAGING_KIND } from "../catalog/product-kind.js";
import { storedKind, type LineKind } from "../../modules/commerce/public/line-kinds.js";

/**
 * On an order, the packaging is a line of its own: `origin` says what it is,
 * its title and price are frozen there, and the invoice, a refund and an
 * operator's recomposition all read it as they read any line.
 */
export const GIFT_PACKAGING_ORIGIN = "gift_packaging";

/**
 * How the order prices the packaging line: taxed as the goods are, where they
 * are delivered, but no parcel of its own, no weight in a quote, no stock.
 */
export const GIFT_PACKAGING_LINE_KIND: LineKind = GIFT_PACKAGING_KIND.implementation;

/** The kind the line stores, so the desk and an edit read what checkout did. */
export const GIFT_PACKAGING_STORED_KIND = storedKind(GIFT_PACKAGING_KIND.key);

/** The composition's id for the packaging line; a cart line's key is never this. */
export const GIFT_PACKAGING_LINE_ID = "gift_packaging";

/**
 * Gift wrapping as a shop offers it: a few options per organisation, each
 * priced per currency, one chosen per basket.
 *
 * ## Exact prices only
 *
 * An option without a price in a basket's currency is not offered in that
 * basket, and choosing it is refused. A product's price may be converted from
 * another currency and marked approximate; a box is a small fixed charge, and a
 * converted one would be a figure nobody set. So the operator's list answers
 * `missingCurrencies` for each option: the active currencies it is offered in
 * nowhere.
 */

/** The prices as the audit row stores them: plain JSON. */
function auditPrices(
  prices: GiftPackagingPriceInput[],
): { currencyCode: string; amountMinor: number }[] {
  return prices.map(({ currencyCode, amountMinor }) => ({ currencyCode, amountMinor }));
}

export interface GiftPackagingActor {
  id: string;
  organizationId: string;
  orgScope: OrgScope;
}

export interface GiftPackagingOptionInput {
  key?: string;
  name?: string;
  nameKey?: string | null;
  imageAssetId?: string | null;
  isActive?: boolean;
  position?: number;
  prices?: GiftPackagingPriceInput[];
}

export interface GiftPackagingAdminView {
  id: string;
  key: string;
  name: string;
  nameKey: string | null;
  imageAssetId: string | null;
  isActive: boolean;
  position: number;
  prices: { currencyCode: string; amountMinor: number }[];
  /** Active currencies with no price: where the option is offered nowhere. */
  missingCurrencies: string[];
  createdAt: Date;
  updatedAt: Date;
}

function adminView(
  row: GiftPackagingOptionWithPrices,
  activeCurrencies: readonly string[],
): GiftPackagingAdminView {
  const priced = new Set(row.prices.map((price) => price.currencyCode));
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    nameKey: row.nameKey,
    imageAssetId: row.imageAssetId,
    isActive: row.isActive,
    position: row.position,
    prices: row.prices.map((price) => ({
      currencyCode: price.currencyCode,
      amountMinor: price.amountMinor,
    })),
    missingCurrencies: activeCurrencies.filter((code) => !priced.has(code)),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function activeCurrencyCodes(): Promise<string[]> {
  return (await listCurrencies(true)).map((currency) => currency.code);
}

/**
 * A price list is one price per currency, each a currency the instance knows.
 * A currency known but switched off may be priced ahead of switching it on.
 */
async function checkPrices(prices: readonly GiftPackagingPriceInput[]): Promise<void> {
  const codes = prices.map((price) => price.currencyCode);
  if (new Set(codes).size !== codes.length) {
    throw new ValidationError({ prices: "gift_packaging.currency_repeated" });
  }
  if (codes.length === 0) return;
  const known = new Set((await listCurrencies(false)).map((currency) => currency.code));
  const unknown = codes.filter((code) => !known.has(code));
  if (unknown.length > 0) {
    throw new ValidationError(
      { prices: "gift_packaging.currency_unknown" },
      { messageKey: "gift_packaging.currency_unknown", params: { codes: unknown.join(", ") } },
    );
  }
}

async function optionOrThrow(actor: GiftPackagingActor, id: string) {
  const row = await findGiftPackagingOption(id, actor.orgScope, actor.organizationId);
  if (!row) throw new NotFoundError({ messageKey: "gift_packaging.not_found" });
  return row;
}

export async function listGiftPackagingForAdmin(
  actor: GiftPackagingActor,
): Promise<{ options: GiftPackagingAdminView[] }> {
  const [rows, currencies] = await Promise.all([
    listGiftPackagingOptions(actor.orgScope, actor.organizationId),
    activeCurrencyCodes(),
  ]);
  return { options: rows.map((row) => adminView(row, currencies)) };
}

export async function getGiftPackagingForAdmin(
  actor: GiftPackagingActor,
  id: string,
): Promise<{ option: GiftPackagingAdminView }> {
  const row = await optionOrThrow(actor, id);
  return { option: adminView(row, await activeCurrencyCodes()) };
}

export async function createGiftPackaging(
  actor: GiftPackagingActor,
  input: GiftPackagingOptionInput,
): Promise<{ option: GiftPackagingAdminView }> {
  const key = (input.key ?? "").trim().toLowerCase();
  const name = (input.name ?? "").trim();
  if (name.length === 0) throw new ValidationError({ name: "gift_packaging.name_required" });
  const prices = input.prices ?? [];
  await checkPrices(prices);
  if (await giftPackagingKeyTaken(actor.organizationId, key)) {
    throw new ConflictError({ messageKey: "gift_packaging.key_taken", params: { key } });
  }
  const data: GiftPackagingOptionData = {
    key,
    name,
    nameKey: input.nameKey ?? null,
    imageAssetId: input.imageAssetId ?? null,
    isActive: input.isActive ?? true,
    position: input.position ?? 0,
  };
  const row = await createGiftPackagingOption(actor.organizationId, data, prices);
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.GiftPackagingOptionCreated,
    targetType: AuditTargetType.GiftPackagingOption,
    targetId: row.id,
    organizationId: actor.organizationId,
    metadata: { key, prices: auditPrices(prices) },
  });
  return { option: adminView(row, await activeCurrencyCodes()) };
}

export async function updateGiftPackaging(
  actor: GiftPackagingActor,
  id: string,
  input: GiftPackagingOptionInput,
): Promise<{ option: GiftPackagingAdminView }> {
  const current = await optionOrThrow(actor, id);
  const data: Partial<GiftPackagingOptionData> = {};
  if (input.key !== undefined) {
    const key = input.key.trim().toLowerCase();
    if (await giftPackagingKeyTaken(current.organizationId, key, current.id)) {
      throw new ConflictError({ messageKey: "gift_packaging.key_taken", params: { key } });
    }
    data.key = key;
  }
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length === 0) throw new ValidationError({ name: "gift_packaging.name_required" });
    data.name = name;
  }
  if (input.nameKey !== undefined) data.nameKey = input.nameKey;
  if (input.imageAssetId !== undefined) data.imageAssetId = input.imageAssetId;
  if (input.isActive !== undefined) data.isActive = input.isActive;
  if (input.position !== undefined) data.position = input.position;
  if (input.prices) await checkPrices(input.prices);

  const row = await updateGiftPackagingOption(current.id, data, input.prices);
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.GiftPackagingOptionUpdated,
    targetType: AuditTargetType.GiftPackagingOption,
    targetId: row.id,
    organizationId: current.organizationId,
    metadata: {
      key: row.key,
      changed: Object.keys(data).concat(input.prices ? ["prices"] : []),
      ...(input.prices ? { prices: auditPrices(input.prices) } : {}),
    },
  });
  return { option: adminView(row, await activeCurrencyCodes()) };
}

/**
 * Removes an option. A basket that chose it loses the choice with it, and
 * reads as wanting packaging with none chosen; an order placed with it keeps
 * its own line, name and price.
 */
export async function deleteGiftPackaging(
  actor: GiftPackagingActor,
  id: string,
): Promise<{ option: GiftPackagingAdminView }> {
  const current = await optionOrThrow(actor, id);
  // Another delete got there first: the option is gone, as it is for a stranger.
  if (!(await deleteGiftPackagingOption(current.id))) {
    throw new NotFoundError({ messageKey: "gift_packaging.not_found" });
  }
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.GiftPackagingOptionDeleted,
    targetType: AuditTargetType.GiftPackagingOption,
    targetId: current.id,
    organizationId: current.organizationId,
    metadata: { key: current.key },
  });
  return { option: adminView(current, await activeCurrencyCodes()) };
}

/* ── What a basket is offered ─────────────────────────────────────────────── */

/** One option as a basket offers it: its price in the basket's currency. */
export interface OfferedGiftPackaging {
  optionId: string;
  key: string;
  name: string;
  image: PictureDto | null;
  priceMinor: number;
}

/** The options a basket of this organisation and currency is offered, named in `locale`. */
export async function offeredGiftPackaging(
  organizationId: string,
  currencyCode: string,
  locale: string,
): Promise<OfferedGiftPackaging[]> {
  const rows = await listOfferedGiftPackaging(organizationId, currencyCode);
  const ids = new Set(rows.flatMap((row) => (row.imageAssetId ? [row.imageAssetId] : [])));
  const pictures = new Map(
    (await findPicturesByIds([...ids])).map(
      (asset) => [asset.id, toPictureDto(asset, "")] as const,
    ),
  );
  return rows.map((row) => ({
    optionId: row.id,
    key: row.key,
    name: row.nameKey ? resolveMessage(row.nameKey, locale, { fallback: row.name }) : row.name,
    image: pictures.get(row.imageAssetId ?? "") ?? null,
    priceMinor: row.prices[0]!.amountMinor,
  }));
}

/**
 * Which packaging a basket gets, from what it chose and what it is offered.
 *
 * - A chosen option still offered: that one.
 * - A chosen option no longer offered (switched off, its price in this currency
 *   gone, deleted): none, and `dropped` says so; the caller clears the choice.
 * - `giftPackaging` with nothing chosen: the default, the first offered; none
 *   offered, it is free, as every basket was before options existed.
 */
export function resolveGiftPackaging(
  wants: boolean,
  chosenOptionId: string | null,
  offered: readonly OfferedGiftPackaging[],
): { option: OfferedGiftPackaging | null; dropped: boolean } {
  if (!wants) return { option: null, dropped: false };
  if (chosenOptionId) {
    const chosen = offered.find((option) => option.optionId === chosenOptionId);
    return chosen ? { option: chosen, dropped: false } : { option: null, dropped: true };
  }
  return { option: offered[0] ?? null, dropped: false };
}
