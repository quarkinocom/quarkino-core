import type { Prisma, TaxRate as TaxRateRow } from "../../../generated/prisma/client.js";
import {
  findDefaultTaxClass,
  findEffectiveRates,
  findTaxClassByKey,
  findTaxClassById,
  findTaxZoneById,
  holdTaxClass,
  listTaxZones,
} from "../../../repositories/commerce/tax.repository.js";
import { NotFoundError } from "../../../utils/app-error.js";
import { resolveZone, type ZoneMatch } from "./zone-resolver.js";
import type { ResolvedTaxRate, TaxAddress, TaxComponent } from "./types.js";

/**
 * Resolving WHICH rate applies (M29 T29.6). The computation itself lands in
 * T29.7; this layer answers the three questions in front of it: which class,
 * which zone, and which rate was in force at a given moment.
 *
 * Time is always injected. A tax answer must be reproducible a year later —
 * `new Date()` inside a resolver would quietly make an old order's invoice
 * recompute at today's rate.
 */

/** Parse a stored `components` JSON blob, dropping anything malformed. */
export function readComponents(raw: unknown): TaxComponent[] {
  if (!Array.isArray(raw)) return [];
  const out: TaxComponent[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const value = item as Record<string, unknown>;
    if (typeof value.key !== "string" || value.key.length === 0) continue;
    if (typeof value.percent !== "number" || !Number.isFinite(value.percent)) continue;
    out.push({
      key: value.key,
      percent: value.percent,
      ...(typeof value.label === "string" ? { label: value.label } : {}),
      ...(value.compound === true ? { compound: true } : {}),
      ...(value.kind === "WITHHOLDING" ? { kind: "WITHHOLDING" as const } : {}),
      ...(typeof value.priority === "number" ? { priority: value.priority } : {}),
    });
  }
  return out;
}

/** The tax class a product falls into: its own key, else the instance default. */
export async function resolveTaxClass(classKey?: string | null) {
  if (classKey) {
    const byKey = await findTaxClassByKey(classKey);
    if (!byKey) {
      throw new NotFoundError({ messageKey: "tax.class_not_found", params: { key: classKey } });
    }
    return byKey;
  }
  const fallback = await findDefaultTaxClass();
  if (!fallback) throw new NotFoundError({ messageKey: "tax.no_default_class" });
  return fallback;
}

/** Whether a class key names a real class — the entry-write guard's input. */
export async function taxClassExists(classKey: string): Promise<boolean> {
  return (await findTaxClassByKey(classKey)) !== null;
}

/**
 * Whether a class key may be CHOSEN for a product: the class exists and is not retired
 * (#20). A product that already names a retired class keeps it; only choosing it is refused.
 */
export async function taxClassIsChoosable(classKey: string): Promise<boolean> {
  const found = await findTaxClassByKey(classKey);
  return found !== null && found.isActive;
}

/**
 * Refuse a write whose class has gone since it was checked, and keep the class
 * until the write commits (#356). Runs inside the write's own transaction;
 * `refusal` is the caller's, which names its own field.
 */
export async function holdTaxClassFor(
  tx: Prisma.TransactionClient,
  classKey: unknown,
  refusal: (key: string) => Error,
): Promise<void> {
  if (typeof classKey !== "string" || classKey.trim() === "") return;
  if (!(await holdTaxClass(tx, classKey))) throw refusal(classKey);
}

/**
 * Why a class may not be chosen, as a message key, or null; a class that may be
 * is kept until the caller's transaction ends, as {@link holdTaxClassFor} keeps it.
 */
export async function taxClassProblem(
  tx: Prisma.TransactionClient,
  classKey: string,
): Promise<"tax.class_not_found" | "tax.class_inactive" | null> {
  if (!(await holdTaxClass(tx, classKey))) return "tax.class_not_found";
  return (await taxClassIsChoosable(classKey)) ? null : "tax.class_inactive";
}

/** The zone an address falls into (null when nothing matches and there is no default). */
export async function resolveTaxZone(address: TaxAddress): Promise<ZoneMatch | null> {
  const zones = await listTaxZones();
  return resolveZone(zones, address);
}

export interface RateResolution {
  rate: ResolvedTaxRate | null;
  classKey: string;
  zoneKey: string | null;
  /** How specifically the zone matched — surfaced for auditability. */
  zoneLevel: ZoneMatch["level"] | null;
}

/**
 * The rate in force for (class, address) at a moment. A missing rate is a valid
 * answer — "nothing is configured for this destination" means no tax, not an
 * error on a public read — and the caller can see exactly why via `zoneKey`.
 *
 * That extends to the CLASS: an instance that has never configured tax at all
 * has no default class, and a cart read must not fail for it. Only a line that
 * names a class which does not exist is an error, because that one is a real
 * misconfiguration rather than an absence.
 */
export async function resolveTaxRate(options: {
  classKey?: string | null;
  address: TaxAddress;
  at?: Date;
}): Promise<RateResolution> {
  const at = options.at ?? new Date();
  const taxClass = options.classKey
    ? await resolveTaxClass(options.classKey)
    : await findDefaultTaxClass();
  if (!taxClass) return { rate: null, classKey: "default", zoneKey: null, zoneLevel: null };
  const match = await resolveTaxZone(options.address);
  if (!match) return { rate: null, classKey: taxClass.key, zoneKey: null, zoneLevel: null };

  const rows = await findEffectiveRates(taxClass.id, match.zone.id, at);
  const chosen = pickRate(rows);
  return {
    rate: chosen
      ? {
          id: chosen.id,
          name: chosen.name,
          taxClassKey: taxClass.key,
          taxZoneKey: match.zone.key,
          components: readComponents(chosen.components),
          validFrom: chosen.validFrom,
          validTo: chosen.validTo,
        }
      : null,
    classKey: taxClass.key,
    zoneKey: match.zone.key,
    zoneLevel: match.level,
  };
}

/**
 * The winner among rates valid at the same moment: highest priority, then the
 * one that started most recently, then the lowest id — deterministic, so the
 * same order never resolves differently on a retry.
 */
function pickRate(rows: TaxRateRow[]): TaxRateRow | undefined {
  return [...rows].sort(
    (a, b) =>
      b.priority - a.priority ||
      b.validFrom.getTime() - a.validFrom.getTime() ||
      a.id.localeCompare(b.id),
  )[0];
}

/** A rate by id with its class/zone keys resolved — used by the snapshot path. */
export async function describeTaxRate(row: TaxRateRow): Promise<ResolvedTaxRate> {
  const [taxClass, zone] = await Promise.all([
    findTaxClassById(row.taxClassId),
    findTaxZoneById(row.taxZoneId),
  ]);
  return {
    id: row.id,
    name: row.name,
    taxClassKey: taxClass?.key ?? "",
    taxZoneKey: zone?.key ?? "",
    components: readComponents(row.components),
    validFrom: row.validFrom,
    validTo: row.validTo,
  };
}
