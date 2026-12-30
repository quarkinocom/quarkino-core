import { randomBytes } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  createMethod,
  createRate,
  createZone,
  deleteRate,
  deleteZone,
  findMethodById,
  findMethodByKey,
  findZoneById,
  listMethodsPage,
  listRatesOfEnabledMethods,
  listRatesPage,
  listZonesPage,
  updateMethod,
  updateRate,
  updateZone,
  type MethodData,
  type ZoneData,
  countRates,
  findRateById,
} from "../../repositories/shipping/shipping.repository.js";
import {
  createSlot,
  deleteSlotUnlessBooked,
  countSlotsAndBookings,
  deleteMethodUnlessBooked,
  deleteWindowConfig,
  bookedSeatsByDateFrom,
  countBookedForSlots,
  findSlotById,
  listSlotsForMethod,
  findWindowConfigForMethod,
  listSlotsForMethodPage,
  updateSlot,
  upsertWindowConfig,
  WINDOW_DEFAULTS,
  type SlotData,
  type WindowConfigData,
} from "../../repositories/shipping/slot.repository.js";
import { assertMoneyFits } from "../../lib/money/amount-ceiling.js";
import { resolveBookableDates, todayInTimezone } from "./windows.js";
import { slotRunsOn } from "../../utils/weekday.js";
import { ZONE_MATCH_DIMENSIONS, zoneCanMatch } from "./zone-match.js";
import { shippingRuleWords, validateShippingRules } from "./rules/registry.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { isRecordNotFound } from "../../database/record-not-found.js";
import {
  shippingMethodListContract,
  shippingRateListContract,
  shippingSlotListContract,
  shippingZoneListContract,
} from "../../models/shipping/shipping.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { holdTaxClassFor, taxClassExists } from "../commerce/tax/tax.service.js";
import { listTaxClasses } from "../../repositories/commerce/tax.repository.js";
import { getDefaultCurrency, isActiveCurrency } from "../currency/currency.service.js";
import { findInstanceAsset, findInstanceForm } from "../organization/instance-references.js";
import { withMethodOffers } from "./method-offer.js";
import {
  currencyQuotableFor,
  quotableCurrencies,
  rateToDefaultExists,
  shopDefaultCurrencyCode,
} from "./rate-currency.js";
import { previewRules } from "./rate-preview.js";
import type { ShippingRule } from "./rules/types.js";
import { listDateContext } from "../settings/report-settings.js";

/** Enough to tell one key from another of the same name. */
const shortId = (): string => randomBytes(8).toString("hex");

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Reject an invalid rule list server-side (T29.21 AC9/AC10) before it is stored. */
function assertRulesValid(rules: unknown): void {
  if (rules === undefined) return;
  const problem = validateShippingRules(rules);
  if (problem) {
    throw new ValidationError(
      { rules: problem.key },
      {
        messageKey: "shipping.rules_invalid",
        ...(problem.params ? { fieldParams: { rules: problem.params } } : {}),
        fieldWords: { rules: shippingRuleWords(problem) },
      },
    );
  }
}

// --- zones -----------------------------------------------------------------

/**
 * 🔴 A zone must have somewhere to match (#852).
 *
 * `matchLevel` tests exactly five dimensions, so a zone with all five empty can
 * never match any destination — and nothing said so: the zone listed normally,
 * every rate attached to it listed normally, and the offer simply never
 * appeared. `POST /admin/campaigns` has refused the analogous configuration
 * since T29.11, with the reasoning written next to it — "a targeted campaign
 * with no targets would silently apply to nothing" — and the two endpoints
 * disagreed about the same sentence.
 *
 * **The dimensions come from `ZONE_MATCH_DIMENSIONS`, beside the matcher**, and
 * are listed in `details.fields` rather than restated in prose: an operator is
 * told which fields could fix it, and a sixth dimension cannot be added to the
 * matcher without this refusal learning about it (AC4).
 *
 * `matchesUnion: true` on its own is a perfectly good zone — it is a dimension,
 * and it is the one the complimentary EU zone is built from (AC3).
 */
function assertZoneCanMatch(zone: ZoneData): void {
  if (zoneCanMatch(zone)) return;
  throw new ValidationError(
    Object.fromEntries(ZONE_MATCH_DIMENSIONS.map((d) => [d, "shipping.zone_matches_nothing"])),
    { messageKey: "validation.failed" },
  );
}

export async function listShippingZones(query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = shippingZoneListContract.resolve(query, dateContext);
  const { rows, total } = await listZonesPage({
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  // 🔴 #852's other half — the zones ALREADY stored with nothing to match on
  // (§6.6), the same answer W6.17 gave for an unquotable rate currency and #904
  // for an unresolvable tax class. Refusing to serve such a zone changes
  // nothing a customer sees (it already matches nothing) and refusing an
  // unrelated edit punishes whoever opens it next — but an operator looking at
  // this list could not tell a zone that serves nowhere from one that serves
  // everywhere, which is the whole defect.
  const zones = rows.map((zone) => ({ ...zone, matchable: zoneCanMatch(zone) }));
  return { zones, ...pageMeta(total, page) };
}

/** One zone, with how many rates go with it if it is deleted (#93). */
export async function getShippingZone(id: string) {
  const zone = await findZoneById(id);
  if (!zone) throw new NotFoundError({ messageKey: "shipping.zone_not_found" });
  return {
    zone: { ...zone, matchable: zoneCanMatch(zone) },
    uses: { rates: await countRates({ zoneId: id }) },
  };
}

/**
 * A zone's key from its name, for a create that gives none (#222): latin letters
 * and digits, the rest `_`. The migration that added the key wrote the stored
 * zones' the same way. Empty for a name with neither, such as a Persian one.
 */
export const zoneKeyFrom = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 38)
    .replace(/_+$/, "");

export async function createShippingZone(
  { key: given, ...data }: ZoneData & { key?: string; name: string },
  // The text a key is written from when none is given, where it is not the
  // name: a recipe writes a Persian name and keys the zone from its English one
  // (#305), since a key is ASCII.
  keySource: string = data.name,
) {
  assertZoneCanMatch(data);
  // After a validated write it is true, and all three zone surfaces answer with
  // the same shape — a client should not have to know which door it came
  // through.
  const create = async (key: string) => ({
    ...(await createZone({ ...data, key })),
    matchable: true,
  });
  const fromName = zoneKeyFrom(keySource);
  try {
    return await create(given ?? (fromName || `zone_${shortId()}`));
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // The key somebody chose is theirs to change; one written from a name is not
    // the caller's mistake, and two zones may have one name.
    if (given !== undefined) {
      throw new ConflictError({
        messageKey: "shipping.zone_key_exists",
        details: { fields: { key: "shipping.zone_key_exists" } },
      });
    }
    return create(`${fromName}_${shortId()}`);
  }
}
export async function updateShippingZone(id: string, data: ZoneData) {
  try {
    // 🔴 Judged on the zone the update would LEAVE, not on the body. This PATCH
    // is partial, so `{ countryCodes: [] }` on a country-only zone is the
    // request that empties it and the one an operator is most likely to send —
    // and a guard reading only the body would see four absent dimensions and a
    // fifth being cleared, exactly as it would on a harmless rename.
    const existing = await findZoneById(id);
    if (!existing) throw new NotFoundError({ messageKey: "shipping.zone_not_found" });
    // 🔴 The guard is about the TRANSITION, not the state. A zone stored
    // matching nothing — written before this existed — must still be editable,
    // or the only way out of it is deleting the zone and every rate on it. So
    // what is refused is TAKING AWAY the last dimension, which is §6.6's
    // reasoning applied to the write rather than to the read: an operator
    // should be able to fix a name without also having to fix a boundary.
    if (zoneCanMatch(existing)) assertZoneCanMatch({ ...existing, ...data });
    const zone = await updateZone(id, data);
    return { ...zone, matchable: zoneCanMatch(zone) };
  } catch (error) {
    // 🔴 The pre-read above is back — #852 needs the stored zone to judge what
    // the patch would LEAVE — but the catch is what answers the race, exactly as
    // it did when the read was gone (#842). A zone deleted between the two
    // statements reaches `updateZone` and comes back as `P2025`, which is a 404
    // and not the 500 this endpoint used to answer.
    if (isRecordNotFound(error)) throw new NotFoundError({ messageKey: "shipping.zone_not_found" });
    throw error;
  }
}
export async function deleteShippingZone(id: string) {
  // One statement (#842). On shipping the race did not even need whole-file
  // contention to reproduce — two plain concurrent deletes were enough.
  if (!(await deleteZone(id))) throw new NotFoundError({ messageKey: "shipping.zone_not_found" });
}

// --- methods ---------------------------------------------------------------

const taxClassGone = () =>
  new ValidationError(
    // Not `tax.class_not_found`, which interpolates a `{key}` that a
    // field-level message has no params to supply — the entry path's own
    // refusal prints the placeholder literally.
    { taxClassKey: "shipping.tax_class_not_found" },
    { messageKey: "validation.failed" },
  );

/**
 * 🔴 A shipping method's tax class must NAME one (#904).
 *
 * The schema bounds `taxClassKey` to 80 characters and nothing checked that the
 * class exists, so a mistyped key stored cleanly and the shipping line was
 * silently taxed under a different class — measured at 22% where 10% was
 * configured, and at 0% on a shop whose default class names no rate. A mistyped
 * key was indistinguishable from an OMITTED one, and an omitted one is a
 * documented choice: fall back to the order's default.
 *
 * Refused at SAVE time, on the entry-write precedent one subsystem over
 * (`assertEntryTaxClassValid`): a class that silently does not exist is
 * otherwise discovered at checkout, on a real order, by the customer.
 *
 * `null` and `""` are not keys and are not checked — they are the documented
 * fallback, and validating them would turn a choice into an error.
 */
async function assertTaxClassKnown(taxClassKey: string | null | undefined): Promise<void> {
  if (typeof taxClassKey !== "string" || taxClassKey.trim() === "") return;
  if (!(await taxClassExists(taxClassKey))) {
    throw taxClassGone();
  }
}

/** The write in one transaction with the hold on its class: one deleted since the check is refused too. */
function withTaxClassHeld<T>(
  taxClassKey: string | null | undefined,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await holdTaxClassFor(tx, taxClassKey, taxClassGone);
    return write(tx);
  });
}

/**
 * Whether a stored method's `taxClassKey` names a class that exists (#904).
 *
 * `null` resolves: no key at all is the documented fallback to the order's
 * default, and reporting it as broken would be a false alarm on every shop that
 * never pinned one.
 */
async function taxClassResolvedFor(taxClassKey: string | null): Promise<boolean> {
  return taxClassKey === null || (await taxClassExists(taxClassKey));
}

/** The subset of `ids` that still resolve, looked up once per distinct id. */
async function resolvedIds(
  ids: (string | null)[],
  find: (id: string) => Promise<unknown>,
): Promise<Set<string>> {
  const found = new Set<string>();
  await Promise.all(
    [...new Set(ids.filter((id): id is string => typeof id === "string" && id !== ""))].map(
      async (id) => {
        if (await find(id)) found.add(id);
      },
    ),
  );
  return found;
}

export async function listShippingMethods(query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = shippingMethodListContract.resolve(query, dateContext);
  const { rows, total } = await listMethodsPage({
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  // 🔴 #904's other half — the rows that are ALREADY wrong (§6.5).
  //
  // The validation above stops new ones and does nothing about the methods a
  // shop already stored with an unresolvable key. Three answers were on the
  // table: refuse the next write on such a method, run a one-off report, or
  // leave them for the new validation to catch on the next edit.
  //
  // None on its own. Refusing an unrelated edit punishes an operator for a row
  // they may not have written and blocks them from fixing a typo in the title
  // until they have also chosen a tax class. A one-off report is a script
  // nobody runs twice. And leaving them silent IS the defect.
  //
  // So the disagreement is published where an operator already looks, beside
  // the key it is about — the same move #943 made for the wallet counter. One
  // query for the whole page, so the cost does not grow with it.
  const known = new Set((await listTaxClasses()).map((taxClass) => taxClass.key));
  // #911's two references, resolved once per DISTINCT id on the page rather than
  // once per row: a shop's methods share a handful of forms and images between
  // them, so the cost is the number of references and not the page size.
  const resolvedForms = await resolvedIds(
    rows.map((m) => m.formId),
    (id) => findInstanceForm(id),
  );
  const resolvedAssets = await resolvedIds(
    rows.map((m) => m.mediaAssetId),
    (id) => findInstanceAsset(id),
  );
  const methods = (await withMethodOffers(rows)).map((method) => ({
    ...method,
    taxClassResolved: method.taxClassKey === null || known.has(method.taxClassKey),
    formResolved: !method.formId || resolvedForms.has(method.formId),
    mediaAssetResolved: !method.mediaAssetId || resolvedAssets.has(method.mediaAssetId),
  }));
  // One query for the whole page rather than `taxClassResolvedFor` per row: the
  // predicate is the same, the cost is not.
  return { methods, ...pageMeta(total, page) };
}

/**
 * One method, with what its deletion takes with it: its rates and its slots, and
 * the deliveries still to come, for which it is refused (#93).
 */
export async function getShippingMethod(id: string, now: Date = new Date()) {
  const method = await findMethodById(id);
  if (!method) throw new NotFoundError({ messageKey: "shipping.method_not_found" });
  const [taxClassResolved, references, rates, slots] = await Promise.all([
    taxClassResolvedFor(method.taxClassKey),
    referencesResolvedFor(method),
    countRates({ methodId: id }),
    todayAtMethod(id, now).then((today) => countSlotsAndBookings(id, today)),
  ]);
  const currency = await getDefaultCurrency().catch(() => null);
  const [offer] = await withMethodOffers([method]);
  return {
    method: { ...offer!, taxClassResolved, ...references },
    uses: { rates, ...slots },
    // The fee after each rule for a sample parcel, so the order of the list can be read (F-496).
    rulesPreview: previewRules(
      Array.isArray(method.rules) ? (method.rules as unknown as ShippingRule[]) : [],
      currency ?? { code: "EUR", minorUnit: 2 },
    ),
  };
}

/**
 * 🔴 A method's `formId` and `mediaAssetId` must NAME something (#911).
 *
 * Both are plain `String?` columns with no relation and nothing checking them.
 * A method whose form is deleted **silently stops asking its required checkout
 * questions** — a door code, an access instruction, a customs declaration — and
 * the order is accepted looking complete. `taxClassKey` is the third of the
 * three and has been checked since W5.11 (#904); these are the two that were
 * left.
 *
 * Refused in the same shape and for the same reason: a reference that silently
 * does not resolve is discovered at checkout, on a real order, by a customer
 * who is never asked the question.
 *
 * `null` and `""` are not references and are not checked — a method with no
 * form asks nothing, which is a choice rather than a mistake.
 *
 * 🔴 Both reads are narrowed to the INSTANCE's own rows (#1093). `Form` and
 * `Asset` are organisation-scoped and a shipping method is not, so the
 * unscoped reads this check first used let an operator attach another
 * company's form to a method the whole instance offers — and publish
 * `formResolved: true` about it. A reference may not point from a wider scope
 * into a narrower one; see `instance-references.ts` for the two options that
 * were rejected.
 */
async function assertReferencesResolve(data: {
  formId?: string | null;
  mediaAssetId?: string | null;
}): Promise<void> {
  const errors: Record<string, string> = {};
  if (typeof data.formId === "string" && data.formId.trim() !== "") {
    if (!(await findInstanceForm(data.formId))) errors.formId = "shipping.form_not_found";
  }
  if (typeof data.mediaAssetId === "string" && data.mediaAssetId.trim() !== "") {
    if (!(await findInstanceAsset(data.mediaAssetId))) {
      errors.mediaAssetId = "shipping.media_asset_not_found";
    }
  }
  // Both at once: an operator fixing one reference should not have to submit
  // again to be told about the other.
  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, { messageKey: "validation.failed" });
  }
}

/**
 * Whether a stored method's references still resolve (#911, §6.9).
 *
 * The write above stops new ones; this is what an operator sees for a method
 * whose form was deleted afterwards — the `taxClassResolved` precedent from
 * #904, on the same DTO, rather than a second shape for the same idea. It is
 * the half that matters most here, because the checkout refusal that the same
 * issue installs is a REFUSAL: without this the operator's first news of a
 * dangling reference is a customer who cannot pay.
 */
async function referencesResolvedFor(method: {
  formId: string | null;
  mediaAssetId: string | null;
}): Promise<{ formResolved: boolean; mediaAssetResolved: boolean }> {
  return {
    formResolved: !method.formId || (await findInstanceForm(method.formId)) !== null,
    mediaAssetResolved:
      !method.mediaAssetId || (await findInstanceAsset(method.mediaAssetId)) !== null,
  };
}

export async function createShippingMethod(data: MethodData & { key: string; title: string }) {
  assertRulesValid(data.rules);
  await assertTaxClassKnown(data.taxClassKey);
  await assertReferencesResolve(data);
  if (await findMethodByKey(data.key.trim())) {
    throw new ConflictError({ messageKey: "shipping.method_key_exists" });
  }
  try {
    const [method] = await withMethodOffers([
      await withTaxClassHeld(data.taxClassKey, (tx) => createMethod(tx, data)),
    ]);
    // The same shape all three method surfaces answer with — a client should not
    // have to know which door a method came through. After a validated write it
    // is true, and saying so costs one indexed lookup on a rare admin write.
    return {
      ...method!,
      taxClassResolved: await taxClassResolvedFor(method!.taxClassKey),
      // True by construction after a validated write, and computed anyway so
      // all three method surfaces answer with one shape.
      ...(await referencesResolvedFor(method!)),
    };
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError({ messageKey: "shipping.method_key_exists" });
    throw error;
  }
}
export async function updateShippingMethod(id: string, data: MethodData) {
  assertRulesValid(data.rules);
  await assertTaxClassKnown(data.taxClassKey);
  await assertReferencesResolve(data);
  try {
    const [method] = await withMethodOffers([
      await withTaxClassHeld(data.taxClassKey, (tx) => updateMethod(tx, id, data)),
    ]);
    // 🔴 Computed, not assumed true. An update that does not MENTION
    // `taxClassKey` leaves an unresolvable stored one exactly where it was, so
    // the flag is about the row rather than about this request.
    return {
      ...method!,
      taxClassResolved: await taxClassResolvedFor(method!.taxClassKey),
      // 🔴 Computed for the same reason as `taxClassResolved`: an update that
      // does not MENTION `formId` leaves a dangling stored one exactly where it
      // was, and the answer has to say so.
      ...(await referencesResolvedFor(method!)),
    };
  } catch (error) {
    // 🔴 BOTH arms, because both refusals are reachable (#842). The `key`
    // collision was already mapped; the vanished row was not, and its `P2025`
    // escaped as a 500 where the route documents 404. The read that used to
    // stand above went with it: it answered the same question this arm does,
    // one statement earlier, which is the whole of the defect.
    if (isRecordNotFound(error))
      throw new NotFoundError({ messageKey: "shipping.method_not_found" });
    if (isUniqueViolation(error))
      throw new ConflictError({ messageKey: "shipping.method_key_exists" });
    throw error;
  }
}
export async function deleteShippingMethod(id: string) {
  // Its slots go with it, and their bookings with them (F-147).
  const outcome = await deleteMethodUnlessBooked(id, await todayAtMethod(id, new Date()));
  if (outcome === "booked") throw new ConflictError({ messageKey: "shipping.method_booked" });
  if (outcome === "missing") throw new NotFoundError({ messageKey: "shipping.method_not_found" });
}

// --- rates -----------------------------------------------------------------

/**
 * 🔴 A shipping rate's currency must be one the shop can quote in (#851).
 *
 * The schema bounds `currencyCode` to three characters and nothing checked that
 * the currency exists, that it is active, or that a rate to the shop's default
 * is configured. At quote time the converter finds no rate, **keeps the number**
 * and flags it `approximate: true` — so `IRR 5 000 000` was quoted as
 * **€50 000** of shipping, and `"XYZ"`, which is not a currency at all, as €50.
 * Both writes answered 201.
 *
 * Refused at SAVE time, on the `assertTaxClassKnown` precedent above: a rate
 * that cannot be converted is otherwise discovered at the checkout of a real
 * order, by the customer, as a number four orders of magnitude wrong.
 *
 * **The anchor is the shop's DEFAULT currency, not the order's**, because the
 * order's is not knowable at write time and every active currency is quotable
 * in principle. A rate convertible to the default and not to some third
 * currency a customer chose still falls back to `approximate: true` at quote
 * time, which is the last-resort behaviour this task deliberately leaves alone.
 *
 * 🔴 **An instance with no default currency at all is left exactly as it was.**
 * `quoteShipping` answers such a shop by falling back to EUR rather than failing
 * a customer's quote, so there is no anchor here to validate against either, and
 * inventing a refusal would turn a shop that has not finished its setup into one
 * that cannot price delivery. The guard applies where the question has an answer.
 */
async function assertRateCurrencyQuotable(currencyCode: string): Promise<void> {
  const defaultCode = await shopDefaultCurrencyCode();
  if (defaultCode === null) return;
  const code = currencyCode.trim().toUpperCase();
  // The default itself is always accepted — there is nothing to convert, and a
  // shop that has configured no rate FROM its own currency is the normal case.
  if (code === defaultCode) return;
  const fail = (messageKey: string) => {
    throw new ValidationError({ currencyCode: messageKey }, { messageKey: "validation.failed" });
  };
  if (!(await isActiveCurrency(code))) fail("shipping.rate_currency_unknown");
  if (!(await rateToDefaultExists(code, defaultCode))) fail("shipping.rate_currency_unconvertible");
}

/**
 * The stored rates checkout cannot quote right now, for the ops sweep (#1120).
 *
 * Since #1087 such a rate makes its method UNAVAILABLE at quote time rather
 * than quoting a raw figure, which is right for the customer and silent for the
 * operator: a delivery option disappears from checkout, and the only trace was
 * `currencyQuotable: false` on a list nobody was looking at. The definition is
 * `currencyQuotableFor`, the same one the admin list prints, so the alert and
 * the flag cannot disagree.
 */
export async function findUnquotableShippingRates() {
  const rates = await listRatesOfEnabledMethods();
  const quotable = await quotableCurrencies(rates.map((rate) => rate.currencyCode));
  return rates.filter((rate) => quotable.get(rate.currencyCode) === false);
}

/** One rate, with whether its currency can still be quoted (#93). */
export async function getShippingRate(id: string) {
  const rate = await findRateById(id);
  if (!rate) throw new NotFoundError({ messageKey: "shipping.rate_not_found" });
  return { rate: { ...rate, currencyQuotable: await currencyQuotableFor(rate.currencyCode) } };
}

export async function listShippingRates(
  query: ListQueryInput & { methodId?: string; zoneId?: string } = {},
) {
  const { where, orderBy, page } = shippingRateListContract.resolve(query);
  const { rows, total } = await listRatesPage({
    filter: {
      ...where,
      ...(query.methodId ? { methodId: query.methodId } : {}),
      ...(query.zoneId ? { zoneId: query.zoneId } : {}),
    },
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  // One pass over the page's DISTINCT currencies rather than a lookup per row:
  // a rate table is one row per (method, zone) and they share a handful of
  // currencies, so the cost is the number of currencies and not the page size.
  const quotable = await quotableCurrencies(rows.map((rate) => rate.currencyCode));
  const rates = rows.map((rate) => ({
    ...rate,
    currencyQuotable: quotable.get(rate.currencyCode) ?? false,
  }));
  return { rates, ...pageMeta(total, page) };
}
export async function createShippingRate(data: {
  methodId: string;
  zoneId: string;
  amountMinor: number;
  currencyCode?: string;
}) {
  assertMoneyFits(data.amountMinor, "amountMinor");
  if (!(await findMethodById(data.methodId)))
    throw new NotFoundError({ messageKey: "shipping.method_not_found" });
  if (!(await findZoneById(data.zoneId)))
    throw new NotFoundError({ messageKey: "shipping.zone_not_found" });
  // 🔴 An omitted currency resolves to the SHOP's default here, not to the
  // repository's `?? "EUR"` — which is a hardcoded currency in the one
  // subsystem whose own service says it never falls back to one. On a shop
  // whose default is not EUR, omitting the field stored a foreign rate that
  // then needed converting, and the operator had typed no currency at all.
  // `undefined` still reaches the repository when the shop has configured no
  // default, so the constant stays in exactly one place.
  const currencyCode =
    data.currencyCode?.trim().toUpperCase() ?? (await shopDefaultCurrencyCode()) ?? undefined;
  if (currencyCode !== undefined) await assertRateCurrencyQuotable(currencyCode);
  try {
    const rate = await createRate({ ...data, currencyCode });
    // The same shape all three rate surfaces answer with. After a validated
    // write it is true, and saying so costs nothing a client has to infer.
    return { ...rate, currencyQuotable: true };
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "shipping.rate_exists" });
    }
    throw error;
  }
}
export async function updateShippingRate(
  id: string,
  data: { amountMinor: number; currencyCode?: string },
) {
  assertMoneyFits(data.amountMinor, "amountMinor");
  if (data.currencyCode !== undefined) await assertRateCurrencyQuotable(data.currencyCode);
  try {
    const rate = await updateRate(id, data);
    // 🔴 Computed, not assumed true. An update that does not MENTION the
    // currency leaves an unquotable stored one exactly where it was, so the
    // flag is about the row rather than about this request.
    return { ...rate, currencyQuotable: await currencyQuotableFor(rate.currencyCode) };
  } catch (error) {
    if (isRecordNotFound(error)) throw new NotFoundError({ messageKey: "shipping.rate_not_found" });
    throw error;
  }
}
export async function deleteShippingRate(id: string) {
  if (!(await deleteRate(id))) throw new NotFoundError({ messageKey: "shipping.rate_not_found" });
}

// --- delivery windows & slots (T29.22) -------------------------------------

async function assertMethodExists(methodId: string): Promise<void> {
  if (!(await findMethodById(methodId)))
    throw new NotFoundError({ messageKey: "shipping.method_not_found" });
}

/** Validates a window config server-side: sane numbers, a real IANA zone, and
 * well-formed times/dates (a bad timezone would silently mis-schedule everyone). */
function assertWindowValid(data: WindowConfigData): void {
  const errors: Record<string, string> = {};
  if (data.leadDays !== undefined && (!Number.isInteger(data.leadDays) || data.leadDays < 0))
    errors.leadDays = "shipping.window_lead_days";
  if (
    data.maxAdvanceDays !== undefined &&
    (!Number.isInteger(data.maxAdvanceDays) || data.maxAdvanceDays < 1)
  )
    errors.maxAdvanceDays = "shipping.window_max_advance_days";
  if (data.closedWeekdays?.some((d) => !Number.isInteger(d) || d < 0 || d > 6))
    errors.closedWeekdays = "shipping.window_weekdays";
  if (data.holidays?.some((h) => !ISO_DATE.test(h) || Number.isNaN(Date.parse(h))))
    errors.holidays = "shipping.window_holidays";
  if (data.cutoffTime != null && !HH_MM.test(data.cutoffTime))
    errors.cutoffTime = "shipping.time_malformed";
  if (data.timezone !== undefined && !isValidTimezone(data.timezone))
    errors.timezone = "shipping.window_timezone";
  // F-493: the first day on offer is past the last one, so the calendar would be
  // empty for ever and nothing would say why. Equal is one day, which is allowed.
  const leadDays = data.leadDays ?? WINDOW_DEFAULTS.leadDays;
  const maxAdvanceDays = data.maxAdvanceDays ?? WINDOW_DEFAULTS.maxAdvanceDays;
  if (!errors.leadDays && !errors.maxAdvanceDays && leadDays > maxAdvanceDays)
    errors.leadDays = "shipping.window_never_opens";
  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, {
      messageKey: "shipping.window_invalid",
      ...(errors.leadDays === "shipping.window_never_opens"
        ? { fieldParams: { leadDays: { maxAdvanceDays } } }
        : {}),
    });
  }
}

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function getShippingWindow(methodId: string) {
  await assertMethodExists(methodId);
  return findWindowConfigForMethod(methodId);
}

export async function saveShippingWindow(methodId: string, data: WindowConfigData) {
  await assertMethodExists(methodId);
  assertWindowValid(data);
  return upsertWindowConfig(methodId, data);
}

export async function deleteShippingWindow(methodId: string) {
  await assertMethodExists(methodId);
  await deleteWindowConfig(methodId);
}

export async function listShippingSlots(methodId: string, query: ListQueryInput = {}) {
  await assertMethodExists(methodId);
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = shippingSlotListContract.resolve(query, dateContext);
  const { rows, total } = await listSlotsForMethodPage(methodId, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { slots: rows, ...pageMeta(total, page) };
}

/** Validates a slot: a well-formed start/end (start before end) and capacity ≥ 1. */
function assertSlotValid(data: SlotData): void {
  const errors: Record<string, string> = {};
  if (data.startTime !== undefined && !HH_MM.test(data.startTime))
    errors.startTime = "shipping.time_malformed";
  if (data.endTime !== undefined && !HH_MM.test(data.endTime))
    errors.endTime = "shipping.time_malformed";
  if (
    data.startTime !== undefined &&
    data.endTime !== undefined &&
    HH_MM.test(data.startTime) &&
    HH_MM.test(data.endTime) &&
    data.startTime >= data.endTime
  )
    errors.endTime = "shipping.slot_ends_before_start";
  if (data.capacity !== undefined && (!Number.isInteger(data.capacity) || data.capacity < 1))
    errors.capacity = "shipping.slot_capacity";
  if (
    data.weekdays !== undefined &&
    (data.weekdays.length > 7 ||
      new Set(data.weekdays).size !== data.weekdays.length ||
      data.weekdays.some((d) => !Number.isInteger(d) || d < 1 || d > 7))
  )
    errors.weekdays = "shipping.slot_weekdays";
  if (Object.keys(errors).length > 0)
    throw new ValidationError(errors, { messageKey: "shipping.slot_invalid" });
}

export async function createShippingSlot(
  methodId: string,
  data: SlotData & { startTime: string; endTime: string; capacity: number },
) {
  await assertMethodExists(methodId);
  assertSlotValid(data);
  return createSlot(methodId, data);
}

/** One slot on one date, as the operator's calendar shows it (#764). */
export interface AvailabilitySlot {
  slotId: string;
  label: string | null;
  startTime: string;
  endTime: string;
  enabled: boolean;
  /** ISO weekdays this slot is offered on; empty means every day (#145). */
  weekdays: number[];
  capacity: number;
  booked: number;
  /** `capacity - booked`. 🔴 NEGATIVE means over-subscribed, and is not clamped. */
  remaining: number;
}

export interface AvailabilityDay {
  date: string;
  slots: AvailabilitySlot[];
}

export interface Availability {
  /** False when the method has no window config: no calendar, so no dates. */
  windowConfigured: boolean;
  timezone: string | null;
  days: AvailabilityDay[];
}

/**
 * What next week actually looks like (#764).
 *
 * The admin surface showed configuration and never consumption: the slot list
 * carries `capacity` and nothing carried the per-`(slot, date)` booking count,
 * so an operator reading "capacity 10" on a slot with ten seats gone could not
 * tell, and a panel had nothing to derive it from. The only way to find out was
 * to attempt a booking and be refused.
 *
 * Usage is per DATE, and the slot list is per SLOT, so this could never have
 * been one more column: a slot has as many numbers as its window has bookable
 * days. Hence a calendar read.
 *
 * ## What it does not do, deliberately
 *
 * The range is the method's **own** bookable window — `resolveBookableDates`,
 * which already applies lead days, the cut-off, closed weekdays, holidays and
 * `maxAdvanceDays`. There is no `from`/`to` to widen it with: a caller cannot
 * ask this to enumerate a year, because the bound is the configuration rather
 * than a parameter somebody might pass 3650 to.
 *
 * Unlike the storefront's `resolveMethodWindow`, which hides capacity on purpose
 * and lists only enabled slots, this shows **capacity, bookings and disabled
 * slots** — an operator needs to see the band they switched off, and the number
 * they are spending. `remaining` is deliberately **not clamped**: a negative is
 * an over-subscribed date, which is the thing this endpoint exists to make
 * visible (#763 reports it at the moment of the change; this shows it whenever
 * anybody looks).
 */
export async function getShippingAvailability(
  methodId: string,
  now: Date = new Date(),
): Promise<Availability> {
  await assertMethodExists(methodId);
  const config = await findWindowConfigForMethod(methodId);
  if (!config) return { windowConfigured: false, timezone: null, days: [] };

  const dates = resolveBookableDates(
    {
      leadDays: config.leadDays,
      maxAdvanceDays: config.maxAdvanceDays,
      closedWeekdays: config.closedWeekdays,
      holidays: config.holidays,
      cutoffTime: config.cutoffTime,
      timezone: config.timezone,
    },
    now,
  );
  const slots = await listSlotsForMethod(methodId);
  const counts = await countBookedForSlots(
    slots.map((slot) => slot.id),
    dates,
  );

  return {
    windowConfigured: true,
    timezone: config.timezone,
    days: dates.map((date) => ({
      date,
      // A band not offered on this day of the week is not on its calendar (#145).
      slots: slots
        .filter((slot) => slotRunsOn(slot, date))
        .map((slot) => {
          const booked = counts.get(`${slot.id}|${date}`) ?? 0;
          return {
            slotId: slot.id,
            label: slot.label,
            startTime: slot.startTime,
            endTime: slot.endTime,
            enabled: slot.enabled,
            weekdays: slot.weekdays,
            capacity: slot.capacity,
            booked,
            remaining: slot.capacity - booked,
          };
        }),
    })),
  };
}

/** One future date this slot now holds more deliveries than it claims to (#763). */
export interface OverSubscribedDate {
  date: string;
  booked: number;
  capacity: number;
}

/**
 * 🔴 Cutting capacity below live bookings, reported rather than refused (#763).
 *
 * `assertSlotValid` checks the number and never looks at bookings, so an
 * operator could take a slot from 3 to 1 with two seats booked and get a plain
 * 200. That does not overbook — the seat count is derived from rows, so
 * `bookSlotAtomic` simply refuses everything after the second — but it leaves
 * the date **over-subscribed**, and nothing said so: not the response, not the
 * audit entry, not the slot list.
 *
 * Refusing it outright was the other option and is worse: an operator reducing
 * capacity because a courier called in sick still needs to, and the workaround
 * is to delete and recreate the slot, which cascades every booking away.
 *
 * So the operation stays possible and the consequence becomes visible. Only
 * dates from today forward are reported — where "today" is read in the method's
 * own timezone, because a delivery already made is not something anyone can act
 * on.
 */
/** Today where the method delivers, as a booking writes its date. */
async function todayAtMethod(methodId: string, now: Date): Promise<string> {
  const window = await findWindowConfigForMethod(methodId);
  return todayInTimezone(now, window?.timezone ?? "UTC");
}

async function overSubscribedAfter(
  slotId: string,
  methodId: string,
  capacity: number,
  now: Date,
): Promise<OverSubscribedDate[]> {
  const from = await todayAtMethod(methodId, now);
  const counts = await bookedSeatsByDateFrom(slotId, from);
  return counts
    .filter((count) => count.booked > capacity)
    .map((count) => ({ date: count.slotDate, booked: count.booked, capacity }));
}

export async function updateShippingSlot(slotId: string, data: SlotData, now: Date = new Date()) {
  const existing = await findSlotById(slotId);
  if (!existing) throw new NotFoundError({ messageKey: "shipping.slot_not_found" });
  // F-492: as it will stand, so moving the start alone past the stored end is seen.
  assertSlotValid({ startTime: existing.startTime, endTime: existing.endTime, ...data });
  const slot = await updateSlot(slotId, data);
  // An optimisation, not a correctness gate — and worth saying, because it reads
  // like one. Bookings can never exceed the capacity in force when they were
  // made, so raising it cannot over-subscribe anything and the filter below
  // would return nothing anyway; removing this condition changes no response,
  // only the number of queries. (Verified by sabotage: it passed.)
  const overSubscribed =
    data.capacity !== undefined && data.capacity < existing.capacity
      ? await overSubscribedAfter(slotId, slot.methodId, data.capacity, now)
      : [];
  return { slot, overSubscribed };
}

export async function deleteShippingSlot(slotId: string, now: Date = new Date()) {
  const slot = await findSlotById(slotId);
  if (!slot) throw new NotFoundError({ messageKey: "shipping.slot_not_found" });
  const outcome = await deleteSlotUnlessBooked(slotId, await todayAtMethod(slot.methodId, now));
  if (outcome === "booked") throw new ConflictError({ messageKey: "shipping.slot_booked" });
  if (outcome === "missing") throw new NotFoundError({ messageKey: "shipping.slot_not_found" });
}
