import type { Division } from "../../generated/prisma/client.js";
import { DivisionLevel } from "../../generated/prisma/client.js";
import { findDivision } from "../../repositories/geo/division.repository.js";
import {
  countryHasActivePlaceAt,
  findCountryDivision,
  findDivisionsById,
  findVisibleDivision,
  idsWithActiveChildren,
} from "../../repositories/geo/division-public.repository.js";
import { ValidationError } from "../../utils/app-error.js";
import {
  getAddressDivisionDepth,
  getAddressDivisionRequired,
} from "../settings/address-division-depth.js";
import { ancestorIdsFromPath, descendantPrefix } from "../tree/materialized-path.js";
import { DIVISION_LEVELS, levelRank } from "./division-validation.js";

/**
 * Whether an address may name this place, and what it says about the address.
 *
 * The rules, each refused as a 422 on `divisionId`:
 *
 * - the place exists (`geo.not_found`);
 * - it is active, under active ancestors (`geo.retired`), unless the address
 *   already named it: retiring a place never breaks an address that has it;
 * - it is inside the address's country (`geo.outside_country`);
 * - it is as precise as `address_division_depth` asks (`geo.too_shallow`),
 *   unless nothing active lies below it, so a country whose tree stops early
 *   is never a dead end.
 *
 * It also reads the province and city the place lies in, so an address that
 * names a place need not type them again.
 */
export interface AddressPlace {
  division: Division;
  /** The PROVINCE at or above the place: its ISO code, else its name. */
  province: string | null;
  /** The CITY at or above the place, else the TOWN, by its base name. */
  city: string | null;
}

export async function checkAddressDivision(input: {
  divisionId: string;
  countryCode: string;
  /** The place the address names today, which may stay even if retired since. */
  current?: string | null;
}): Promise<AddressPlace> {
  const division = await findDivision(input.divisionId);
  if (!division)
    throw new ValidationError({ divisionId: "geo.not_found" }, { messageKey: "geo.not_found" });

  const kept = input.current === division.id;
  if (!kept && !(await findVisibleDivision(division.id)))
    throw new ValidationError({ divisionId: "geo.retired" }, { messageKey: "geo.retired" });

  const country = await findCountryDivision(input.countryCode);
  if (!country || !division.path.startsWith(descendantPrefix(country))) {
    throw new ValidationError(
      { divisionId: "geo.outside_country" },
      { messageKey: "geo.outside_country" },
    );
  }

  if (!kept) {
    const required = await getAddressDivisionDepth();
    if (levelRank(division.level) < levelRank(required)) {
      const withChildren = await idsWithActiveChildren([division.id]);
      if (withChildren.has(division.id))
        throw new ValidationError(
          { divisionId: "geo.too_shallow" },
          { messageKey: "geo.too_shallow" },
        );
    }
  }

  return { division, ...(await namesAbove(division)) };
}

/**
 * An address that names no place, when the shop says it must (behaviour B,
 * `address_division_required`).
 *
 * Refused as a 422 on `divisionId` (`geo.division_required`) only when the
 * address's country has a visible place at the depth the shop asks for, or
 * below it. A country whose tree stops above that depth, or has no node at
 * all, is never asked for one: the form could not end on a place there. While
 * the setting is false (A, the default) this never refuses, so a client that
 * sends only text keeps working.
 */
export async function assertPlaceNamed(countryCode: string): Promise<void> {
  if (!(await getAddressDivisionRequired())) return;
  const country = await findCountryDivision(countryCode);
  if (!country) return;
  const depth = await getAddressDivisionDepth();
  const levels = DIVISION_LEVELS.filter((level) => levelRank(level) >= levelRank(depth));
  if (await countryHasActivePlaceAt(country, [...levels]))
    throw new ValidationError(
      { divisionId: "geo.division_required" },
      { messageKey: "geo.division_required" },
    );
}

/** The province (its ISO code, else its name) and the city (else the town) at or above a place. */
async function namesAbove(
  division: Division,
): Promise<{ province: string | null; city: string | null }> {
  const line = [...(await findDivisionsById(ancestorIdsFromPath(division.path))), division];
  const at = (level: DivisionLevel) => line.find((row) => row.level === level) ?? null;
  const province = at(DivisionLevel.PROVINCE);
  const city = at(DivisionLevel.CITY) ?? at(DivisionLevel.TOWN);
  return {
    province: province ? (province.isoCode ?? province.name) : null,
    city: city?.name ?? null,
  };
}

/**
 * A checkout address that names its place without typing its city.
 *
 * Checkout never refuses an order for its place: a saved address may name a
 * place retired since, and a stale id must not stop a checkout (the address
 * schema's note). So this only FILLS: when the address leaves `city` or
 * `province` empty and its place is in its country, they are read from the
 * place. An address with neither a city nor a usable place is then refused by
 * the composition's own check, `checkout.shipping_address_required`.
 */
export async function fillFromPlace<
  T extends {
    city?: string | null;
    province?: string | null;
    countryCode: string;
    divisionId?: string | null;
  },
>(address: T): Promise<T> {
  if (!address.divisionId || (address.city && address.province)) return address;
  const division = await findDivision(address.divisionId);
  if (!division) return address;
  const country = await findCountryDivision(address.countryCode);
  if (!country || !division.path.startsWith(descendantPrefix(country))) return address;
  const names = await namesAbove(division);
  return {
    ...address,
    city: address.city || names.city || address.city,
    province: address.province || names.province || address.province,
  };
}
