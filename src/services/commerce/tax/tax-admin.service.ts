import { Prisma } from "../../../generated/prisma/client.js";
import type { TaxClassKind } from "../../../generated/prisma/enums.js";
import {
  countRatesForClass,
  countRatesForZone,
  createTaxClass,
  createTaxRate,
  createTaxZone,
  withTaxRatePairLocked,
  findSiblingRates,
  listRatesOfClass,
  findTaxClassByKey,
  findTaxClassById,
  findTaxRateById,
  findTaxZoneById,
  findTaxZoneByKey,
  listTaxClasses,
  listTaxClassesPage,
  listTaxRatesPage,
  listTaxZones,
  listTaxZonesPage,
  updateTaxClass,
  updateTaxRate,
  updateTaxZone,
  deleteTaxRate,
  deleteTaxZone,
  deleteTaxZoneUnlessDefault,
  deleteTaxClassUnlessDefault,
  countTaxClassUses,
} from "../../../repositories/commerce/tax.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../../../utils/app-error.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../../authz/org-reach.js";
import { effectivePercent, type TaxComponent } from "./types.js";
import { readComponents } from "./tax.service.js";
import { readContentTypeConfig } from "../../../modules/content/public/content-type-config.js";
import { isUniqueViolation } from "../../../database/unique-violation.js";
import { pageMeta } from "../../../utils/pagination.js";
import {
  taxClassListContract,
  taxRateListContract,
  taxZoneListContract,
} from "../../../models/commerce/tax.schemas.js";
import type { ListQueryInput } from "../../../utils/list-query.js";
import { listDateContext } from "../../settings/report-settings.js";

/**
 * Tax administration (M29 T29.6): classes, zones and effective-dated rates.
 *
 * The rule this file exists to enforce is **one answer per (class, zone,
 * moment)**. Two active rates whose date windows overlap would make the tax on
 * an order depend on query order, so an overlapping write is refused with both
 * rates named. Everything else — a class that still has rates, a zone that does
 * — is likewise refused rather than silently orphaning history.
 */

const KEY_RE = /^[a-z][a-z0-9_-]*$/;
const MAX_PERCENT = 100;

function assertKey(key: string, field: string): string {
  const normalized = key.trim().toLowerCase();
  if (!KEY_RE.test(normalized)) {
    throw new ValidationError({ [field]: "tax.invalid_key" }, { messageKey: "validation.failed" });
  }
  return normalized;
}

/**
 * Validate a component list: at least one, unique keys, sane percentages. A
 * blank list would make a rate that exists but taxes nothing — which is what a
 * ZERO class is for, said explicitly.
 */
export function normalizeComponents(raw: unknown): TaxComponent[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ValidationError(
      { components: "tax.components_required" },
      { messageKey: "validation.failed" },
    );
  }
  const seen = new Set<string>();
  const out: TaxComponent[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      throw new ValidationError(
        { components: "tax.component_invalid" },
        { messageKey: "validation.failed" },
      );
    }
    const value = item as Record<string, unknown>;
    if (typeof value.key !== "string") {
      throw new ValidationError(
        { components: "tax.component_invalid" },
        { messageKey: "validation.failed" },
      );
    }
    const key = assertKey(value.key, "components");
    if (seen.has(key)) {
      throw new ValidationError(
        { components: "tax.component_duplicate" },
        { messageKey: "validation.failed" },
      );
    }
    seen.add(key);

    const percent = value.percent;
    if (
      typeof percent !== "number" ||
      !Number.isFinite(percent) ||
      percent < 0 ||
      percent > MAX_PERCENT
    ) {
      throw new ValidationError(
        { components: "tax.component_percent_range" },
        { messageKey: "validation.failed" },
      );
    }
    out.push({
      key,
      percent,
      ...(typeof value.label === "string" && value.label ? { label: value.label } : {}),
      ...(value.compound === true ? { compound: true } : {}),
      ...(value.kind === "WITHHOLDING" ? { kind: "WITHHOLDING" as const } : {}),
      ...(typeof value.priority === "number" && Number.isFinite(value.priority)
        ? { priority: value.priority }
        : {}),
    });
  }
  return out;
}

// --- classes ---------------------------------------------------------------

export interface TaxClassBody {
  key?: string;
  name?: string;
  kind?: TaxClassKind;
  isDefault?: boolean;
  sortOrder?: number;
  isActive?: boolean;
}

export async function listTaxClassesForAdmin(query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = taxClassListContract.resolve(query, dateContext);
  const { rows, total } = await listTaxClassesPage({
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return {
    classes: rows.map(toClassDTO),
    ...pageMeta(total, page),
  };
}

function toClassDTO(c: NonNullable<Awaited<ReturnType<typeof findTaxClassById>>>) {
  return {
    id: c.id,
    key: c.key,
    name: c.name,
    kind: c.kind,
    isDefault: c.isDefault,
    sortOrder: c.sortOrder,
    isActive: c.isActive,
  };
}

/** One class, in the shape its list gives (#1470 D7). */
export async function getTaxClassForAdmin(id: string) {
  const found = await findTaxClassById(id);
  if (!found) throw new NotFoundError({ messageKey: "tax.class_not_found", params: { key: id } });
  return toClassDTO(found);
}

export async function createTaxClassForAdmin(body: TaxClassBody & { key: string; name: string }) {
  const key = assertKey(body.key, "key");
  // The unique index decides, not a look-up: of two requests for one key the loser used to find
  // the key free, upsert, and rewrite the winner's row (F-500).
  try {
    return await createTaxClass(key, { ...body, key, name: body.name });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "tax.class_exists", params: { key } });
    }
    throw error;
  }
}

export async function updateTaxClassForAdmin(id: string, body: TaxClassBody) {
  const existing = await findTaxClassById(id);
  if (!existing)
    throw new NotFoundError({ messageKey: "tax.class_not_found", params: { key: id } });
  if (body.isDefault === false && existing.isDefault) {
    // Without a default class a product that names none has no rate at all.
    throw new ConflictError({ messageKey: "tax.default_class_required" });
  }
  if (body.isActive === false && existing.isDefault) {
    // The class a product that names none falls into must stay choosable.
    throw new ConflictError({ messageKey: "tax.default_class_required" });
  }
  if (body.kind !== undefined && isUntaxedKind(body.kind) && !isUntaxedKind(existing.kind)) {
    const charging = (await listRatesOfClass(id)).filter(
      (rate) => rate.isActive && effectivePercent(readComponents(rate.components)) > 0,
    );
    if (charging.length > 0) {
      throw new ConflictError({
        messageKey: "tax.class_still_charges",
        params: { count: charging.length },
      });
    }
  }
  return updateTaxClass(id, body);
}

/**
 * Delete a class nothing names (#20). A class is the instance's, like a zone: an operator
 * acting for one organisation is refused. A rate, a shipping method, a product (one in the trash
 * too, since it can be restored) or a content
 * type's sale config naming it is a 409 that says which and how many; retire the class
 * (`isActive: false`) instead. The default class is never deleted.
 */
export async function deleteTaxClassForAdmin(
  id: string,
  reach: OrgReach,
): Promise<{ key: string }> {
  assertSpeaksForTheInstance(reach, "tax.classes_are_the_instances");
  const existing = await findTaxClassById(id);
  if (!existing)
    throw new NotFoundError({ messageKey: "tax.class_not_found", params: { key: id } });
  if (existing.isDefault) throw new ConflictError({ messageKey: "tax.default_class_required" });
  await assertTaxClassUnused(existing);
  let deleted: boolean;
  try {
    deleted = await deleteTaxClassUnlessDefault(id);
  } catch (error) {
    // A rate that named the class after the check: the key refused, and the answer is the check's own.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      await assertTaxClassUnused(existing);
    }
    throw error;
  }
  if (!deleted) {
    if (await findTaxClassById(id)) {
      throw new ConflictError({ messageKey: "tax.default_class_required" });
    }
    throw new NotFoundError({ messageKey: "tax.class_not_found", params: { key: id } });
  }
  return { key: existing.key };
}

async function assertTaxClassUnused(taxClass: { id: string; key: string }): Promise<void> {
  const uses = await countTaxClassUses(taxClass);
  const types = uses.typeConfigs.filter(
    (config) => readContentTypeConfig(config).sale?.values.tax_class === taxClass.key,
  ).length;
  const blockers = [
    uses.rates > 0 ? `rates:${uses.rates}` : null,
    uses.shippingMethods > 0 ? `shippingMethods:${uses.shippingMethods}` : null,
    uses.products > 0 ? `products:${uses.products}` : null,
    uses.trashedProducts > 0 ? `trashedProducts:${uses.trashedProducts}` : null,
    types > 0 ? `contentTypes:${types}` : null,
  ].filter((entry): entry is string => entry !== null);
  if (blockers.length > 0) {
    throw new ConflictError({
      messageKey: "tax.class_in_use",
      params: { key: taxClass.key, blockers: blockers.join(", ") },
    });
  }
}

/**
 * What a class's `kind` promises (F-212): goods of a ZERO or EXEMPT class are
 * sold without tax. It was stored and shown and held to by nothing, so such a
 * class could charge 22 %.
 */
function isUntaxedKind(kind: TaxClassKind): boolean {
  return kind === "ZERO" || kind === "EXEMPT";
}

function assertRateFitsClass(kind: TaxClassKind, components: TaxComponent[]): void {
  if (isUntaxedKind(kind) && effectivePercent(components) > 0) {
    throw new ValidationError(
      { components: "tax.class_is_untaxed" },
      { messageKey: "validation.failed" },
    );
  }
}

// --- zones -----------------------------------------------------------------

export interface TaxZoneBody {
  key?: string;
  name?: string;
  countryCodes?: string[];
  regionCodes?: string[];
  postcodePrefixes?: string[];
  priority?: number;
  isDefault?: boolean;
}

export async function listTaxZonesForAdmin(query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = taxZoneListContract.resolve(query, dateContext);
  const { rows, total } = await listTaxZonesPage({
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return {
    zones: rows.map(toZoneDTO),
    ...pageMeta(total, page),
  };
}

function toZoneDTO(z: NonNullable<Awaited<ReturnType<typeof findTaxZoneById>>>) {
  return {
    id: z.id,
    key: z.key,
    name: z.name,
    countryCodes: z.countryCodes,
    regionCodes: z.regionCodes,
    postcodePrefixes: z.postcodePrefixes,
    priority: z.priority,
    isDefault: z.isDefault,
  };
}

/** One zone, in the shape its list gives (#1470 D7). */
export async function getTaxZoneForAdmin(id: string) {
  const found = await findTaxZoneById(id);
  if (!found) throw new NotFoundError({ messageKey: "tax.zone_not_found", params: { key: id } });
  return toZoneDTO(found);
}

/**
 * Delete a zone nothing names (#1470 D7). A rate that names it, or the default
 * zone, refuses with a 409 and nothing is deleted; the returned key is for the
 * audit row.
 */
export async function deleteTaxZoneForAdmin(id: string, reach: OrgReach): Promise<{ key: string }> {
  assertSpeaksForTheInstance(reach, "tax.zones_are_the_instances");
  const existing = await findTaxZoneById(id);
  if (!existing) throw new NotFoundError({ messageKey: "tax.zone_not_found", params: { key: id } });
  if (existing.isDefault) throw new ConflictError({ messageKey: "tax.default_zone_required" });
  await assertNoDependentRates("zone", id);
  let deleted: boolean;
  try {
    deleted = await deleteTaxZoneUnlessDefault(id);
  } catch (error) {
    // A rate that named the zone after the check: the key refused, and the
    // answer is the check's own.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      await assertNoDependentRates("zone", id);
    }
    throw error;
  }
  if (!deleted) {
    // Made the default, or deleted, since it was read.
    if (await findTaxZoneById(id)) {
      throw new ConflictError({ messageKey: "tax.default_zone_required" });
    }
    throw new NotFoundError({ messageKey: "tax.zone_not_found", params: { key: id } });
  }
  return { key: existing.key };
}

/**
 * Create a zone. A zone is the instance's, not an organisation's (#97): an
 * operator acting for one organisation is refused, as on delete.
 */
export async function createTaxZoneForAdmin(
  body: TaxZoneBody & { key: string; name: string },
  reach: OrgReach,
) {
  assertSpeaksForTheInstance(reach, "tax.zones_are_the_instances");
  return createTaxZoneRow(body);
}

/** The write itself, for the instance's own recipe, which has no organisation to check. */
export async function createTaxZoneRow(body: TaxZoneBody & { key: string; name: string }) {
  const key = assertKey(body.key, "key");
  // The index decides (F-502); a second default is the other index (F-501).
  try {
    return await createTaxZone({ ...body, key, name: body.name });
  } catch (error) {
    throw zoneWriteError(error, key);
  }
}

/** What a unique violation on a zone write means: the key is taken, or a default was set meanwhile. */
function zoneWriteError(error: unknown, key: string | undefined): unknown {
  if (!isUniqueViolation(error)) return error;
  const target = JSON.stringify((error as { meta?: { target?: unknown } }).meta?.target ?? "");
  if (target.includes("one_default") || target.includes("is_default")) {
    return new ConflictError({ messageKey: "tax.default_zone_changed" });
  }
  return new ConflictError({ messageKey: "tax.zone_exists", params: { key: key ?? "" } });
}

export async function updateTaxZoneForAdmin(id: string, body: TaxZoneBody, reach: OrgReach) {
  assertSpeaksForTheInstance(reach, "tax.zones_are_the_instances");
  const existing = await findTaxZoneById(id);
  if (!existing) throw new NotFoundError({ messageKey: "tax.zone_not_found", params: { key: id } });
  if (body.isDefault === false && existing.isDefault) {
    // Without a default zone an address no zone names has no tax at all (F-501). Another
    // zone is made the default instead, which demotes this one.
    throw new ConflictError({ messageKey: "tax.default_zone_required" });
  }
  try {
    // `isDefault: false` on a zone that is not the default says nothing new, so it is not
    // written: made the default since it was read, it would be unset by it.
    const { isDefault, ...rest } = body;
    return await updateTaxZone(id, isDefault ? body : rest);
  } catch (error) {
    throw zoneWriteError(error, body.key);
  }
}

// --- rates -----------------------------------------------------------------

export interface TaxRateBody {
  taxClassKey?: string;
  taxZoneKey?: string;
  name?: string;
  components?: unknown;
  validFrom?: string;
  validTo?: string | null;
  isActive?: boolean;
  priority?: number;
}

function parseDate(value: string | undefined | null, field: string): Date | null {
  if (value === undefined || value === null) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ValidationError({ [field]: "tax.invalid_date" }, { messageKey: "validation.failed" });
  }
  return date;
}

/** Half-open windows `[from, to)` overlap when each starts before the other ends. */
function windowsOverlap(
  a: { from: Date; to: Date | null },
  b: { from: Date; to: Date | null },
): boolean {
  const aEnds = a.to?.getTime() ?? Number.POSITIVE_INFINITY;
  const bEnds = b.to?.getTime() ?? Number.POSITIVE_INFINITY;
  return a.from.getTime() < bEnds && b.from.getTime() < aEnds;
}

async function assertNoOverlap(
  taxClassId: string,
  taxZoneId: string,
  window: { from: Date; to: Date | null },
  excludeId: string | undefined,
  client: Prisma.TransactionClient,
): Promise<void> {
  const siblings = await findSiblingRates(taxClassId, taxZoneId, excludeId, client);
  const clash = siblings.find((s) => windowsOverlap(window, { from: s.validFrom, to: s.validTo }));
  if (clash) {
    throw new ConflictError({
      messageKey: "tax.rate_overlap",
      params: { rate: clash.id, name: clash.name },
    });
  }
}

export async function listTaxRatesForAdmin(
  filter: { classKey?: string; zoneKey?: string } & ListQueryInput = {},
) {
  const [taxClass, zone] = await Promise.all([
    filter.classKey ? findTaxClassByKey(filter.classKey) : null,
    filter.zoneKey ? findTaxZoneByKey(filter.zoneKey) : null,
  ]);
  // A key that names nothing was dropped from the question, so everything was answered (F-504).
  if (filter.classKey && !taxClass) {
    throw new ValidationError(
      { classKey: "tax.class_filter_unknown" },
      { messageKey: "tax.class_filter_unknown", params: { key: filter.classKey } },
    );
  }
  if (filter.zoneKey && !zone) {
    throw new ValidationError(
      { zoneKey: "tax.zone_filter_unknown" },
      { messageKey: "tax.zone_filter_unknown", params: { key: filter.zoneKey } },
    );
  }
  const dateContext = filter.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = taxRateListContract.resolve(filter, dateContext);
  const { rows, total } = await listTaxRatesPage(
    {
      ...(taxClass ? { taxClassId: taxClass.id } : {}),
      ...(zone ? { taxZoneId: zone.id } : {}),
    },
    { listFilter: where, orderBy, skip: page.skip, take: page.take },
  );
  const [classes, zones] = await Promise.all([listTaxClasses(), listTaxZones()]);
  const classKeyById = new Map(classes.map((c) => [c.id, c.key]));
  const zoneKeyById = new Map(zones.map((z) => [z.id, z.key]));

  return {
    rates: rows.map((r) =>
      toRateDTO(r, classKeyById.get(r.taxClassId) ?? "", zoneKeyById.get(r.taxZoneId) ?? ""),
    ),
    ...pageMeta(total, page),
  };
}

function toRateDTO(
  r: NonNullable<Awaited<ReturnType<typeof findTaxRateById>>>,
  taxClassKey: string,
  taxZoneKey: string,
) {
  return {
    id: r.id,
    name: r.name,
    taxClassKey,
    taxZoneKey,
    components: readComponents(r.components),
    effectivePercent: effectivePercent(readComponents(r.components)),
    validFrom: r.validFrom.toISOString(),
    validTo: r.validTo?.toISOString() ?? null,
    isActive: r.isActive,
    priority: r.priority,
  };
}

/** One rate, in the shape its list gives (#1470 D7). */
export async function getTaxRateForAdmin(id: string) {
  const found = await findTaxRateById(id);
  if (!found) throw new NotFoundError({ messageKey: "tax.rate_not_found" });
  const [taxClass, zone] = await Promise.all([
    findTaxClassById(found.taxClassId),
    findTaxZoneById(found.taxZoneId),
  ]);
  return toRateDTO(found, taxClass?.key ?? "", zone?.key ?? "");
}

export async function createTaxRateForAdmin(
  body: TaxRateBody & { taxClassKey: string; taxZoneKey: string; name: string },
) {
  const [taxClass, zone] = await Promise.all([
    findTaxClassByKey(body.taxClassKey),
    findTaxZoneByKey(body.taxZoneKey),
  ]);
  if (!taxClass) {
    throw new NotFoundError({
      messageKey: "tax.class_not_found",
      params: { key: body.taxClassKey },
    });
  }
  if (!zone) {
    throw new NotFoundError({ messageKey: "tax.zone_not_found", params: { key: body.taxZoneKey } });
  }

  const components = normalizeComponents(body.components);
  assertRateFitsClass(taxClass.kind, components);
  const validFrom = parseDate(body.validFrom, "validFrom") ?? new Date();
  const validTo = parseDate(body.validTo, "validTo");
  if (validTo && validTo <= validFrom) {
    throw new ValidationError(
      { validTo: "tax.window_inverted" },
      { messageKey: "validation.failed" },
    );
  }
  // The look-up and the write are one step under a lock on the (class, zone) pair: two creates of
  // overlapping rates both passed the look-up before either wrote (F-505).
  return withTaxRatePairLocked(taxClass.id, zone.id, async (tx) => {
    if (body.isActive !== false) {
      await assertNoOverlap(taxClass.id, zone.id, { from: validFrom, to: validTo }, undefined, tx);
    }
    return createTaxRate(
      {
        taxClassId: taxClass.id,
        taxZoneId: zone.id,
        name: body.name,
        components: components as unknown as never,
        validFrom,
        ...(validTo !== null ? { validTo } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
      },
      tx,
    );
  });
}

export async function updateTaxRateForAdmin(id: string, body: TaxRateBody) {
  const existing = await findTaxRateById(id);
  if (!existing) throw new NotFoundError({ messageKey: "tax.rate_not_found" });

  const components =
    body.components !== undefined ? normalizeComponents(body.components) : undefined;
  // A rate that is only being ended or switched off is not judged again.
  if (components || (body.isActive === true && !existing.isActive)) {
    const taxClass = await findTaxClassById(existing.taxClassId);
    if (taxClass) {
      assertRateFitsClass(taxClass.kind, components ?? readComponents(existing.components));
    }
  }
  const validFrom = parseDate(body.validFrom, "validFrom") ?? existing.validFrom;
  const validTo =
    body.validTo === undefined ? existing.validTo : parseDate(body.validTo, "validTo");
  if (validTo && validTo <= validFrom) {
    throw new ValidationError(
      { validTo: "tax.window_inverted" },
      { messageKey: "validation.failed" },
    );
  }
  const willBeActive = body.isActive ?? existing.isActive;
  return withTaxRatePairLocked(existing.taxClassId, existing.taxZoneId, async (tx) => {
    if (willBeActive) {
      await assertNoOverlap(
        existing.taxClassId,
        existing.taxZoneId,
        { from: validFrom, to: validTo },
        existing.id,
        tx,
      );
    }
    return updateTaxRate(
      id,
      {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(components ? { components: components as unknown as never } : {}),
        validFrom,
        validTo,
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
      },
      tx,
    );
  });
}

/**
 * Delete a rate (F-213). Without it a zone that ever had one could never go: the
 * zone's refusal counts its rates and nothing took them away. An order keeps the
 * rules it was taxed under (`taxSnapshot`), so nothing already sold changes.
 */
export async function deleteTaxRateForAdmin(
  id: string,
  reach: OrgReach,
): Promise<{ id: string; name: string; taxClassKey: string; taxZoneKey: string }> {
  assertSpeaksForTheInstance(reach, "tax.rates_are_the_instances");
  const { name, taxClassKey, taxZoneKey } = await getTaxRateForAdmin(id);
  await removeTaxRate(id);
  return { id, name, taxClassKey, taxZoneKey };
}

/** Guard for deleting a class/zone elsewhere: refuse while rates reference it. */
export async function assertNoDependentRates(kind: "class" | "zone", id: string): Promise<void> {
  const count = kind === "class" ? await countRatesForClass(id) : await countRatesForZone(id);
  if (count > 0) {
    throw new ConflictError({ messageKey: "tax.still_referenced", params: { count } });
  }
}

/**
 * Take back a zone a recipe created (M71 T71.8). There is no admin route to
 * delete a zone — an operator retires one by lowering its priority — so this
 * exists for removing a recipe, and refuses while any rate names the zone.
 */
export async function removeTaxZone(id: string): Promise<void> {
  await assertNoDependentRates("zone", id);
  if (!(await deleteTaxZone(id))) {
    throw new NotFoundError({ messageKey: "tax.zone_not_found", params: { key: id } });
  }
}

/**
 * Take a rate away: for removing a recipe (M71 T71.8) and for an operator (F-213). An order keeps a frozen copy
 * of the rules it was taxed under (`taxSnapshot`), so nothing already sold
 * changes; a checkout after it finds the zone's other rates, or none.
 */
export async function removeTaxRate(id: string): Promise<void> {
  if (!(await deleteTaxRate(id))) throw new NotFoundError({ messageKey: "tax.rate_not_found" });
}
