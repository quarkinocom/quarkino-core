import { DivisionLevel } from "../../generated/prisma/client.js";
import { resolveSettingValue } from "./setting-resolution.js";

/**
 * The setting that says how precise a place an address asks for (division
 * packs, decision 2): `PROVINCE`, `CITY` or `NEIGHBOURHOOD`.
 *
 * The settings API refuses a value outside the three options, so an unknown
 * stored value can only come from a hand-edited row; it reads as the default.
 */
export const ADDRESS_DIVISION_DEPTH_KEY = "address_division_depth";
export const DEFAULT_ADDRESS_DIVISION_DEPTH: DivisionLevel = DivisionLevel.CITY;

const ALLOWED: ReadonlySet<string> = new Set([
  DivisionLevel.PROVINCE,
  DivisionLevel.CITY,
  DivisionLevel.NEIGHBOURHOOD,
]);

export async function getAddressDivisionDepth(): Promise<DivisionLevel> {
  const stored = await resolveSettingValue(ADDRESS_DIVISION_DEPTH_KEY, null);
  return typeof stored === "string" && ALLOWED.has(stored)
    ? (stored as DivisionLevel)
    : DEFAULT_ADDRESS_DIVISION_DEPTH;
}

/**
 * Whether an address must name its place (behaviour B), or may name it (A, the
 * default). When true, an address in a country whose tree reaches the depth
 * above must carry a `divisionId`; a country whose tree stops earlier is never
 * asked for one. Text-only clients keep working while it is false.
 */
export const ADDRESS_DIVISION_REQUIRED_KEY = "address_division_required";

export async function getAddressDivisionRequired(): Promise<boolean> {
  return (await resolveSettingValue(ADDRESS_DIVISION_REQUIRED_KEY, null)) === true;
}
