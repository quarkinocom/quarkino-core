import { prisma } from "../../database/prisma.js";
import { descendantPrefix } from "../../services/tree/materialized-path.js";

/** ISO 3166 reference data reads: countries and their subdivisions. */

export function listCountries() {
  return prisma.country.findMany({ orderBy: { name: "asc" } });
}

export function findCountry(code: string) {
  return prisma.country.findUnique({ where: { code: code.toUpperCase() } });
}

/**
 * A country's first-level subdivisions, read from the division tree (M54 T54.8).
 *
 * This used to be `prisma.province.findMany` over a flat table. The tree made
 * that table a SECOND place that knows what a place is, and a milestone that
 * adds without retiring produces the duplicate it was meant to remove — so the
 * table is gone and this is the reader.
 *
 * Two queries rather than one, and the reason is the schema: a `COUNTRY`-level
 * division carries the `countryCode`, and everything below it does not (D54.2's
 * split, enforced by a foreign key). So the country's node is found first and
 * its `PROVINCE`-level descendants second — `startsWith` on the path, which is
 * one indexed scan — built by `descendantPrefix`, never by hand, which is the
 * rule T54.3 AC 1 exists to hold and which the guard caught this very file
 * breaking.
 *
 * `PROVINCE` level and NOT "every descendant": the endpoint's contract is
 * first-level subdivisions, and the tree now holds cities and neighbourhoods
 * under them. A reader that forgot the level filter would answer the same
 * question with a hundred times the rows and no error anywhere.
 */
export async function listProvinces(countryCode: string) {
  const country = await prisma.division.findFirst({
    where: { level: "COUNTRY", countryCode: countryCode.toUpperCase() },
    select: { id: true, path: true },
  });
  if (!country) return [];
  // A retired province leaves the address form; the addresses that name it keep it.
  return prisma.division.findMany({
    where: { level: "PROVINCE", isActive: true, path: { startsWith: descendantPrefix(country) } },
    orderBy: { name: "asc" },
  });
}

/** Whether a country code exists — used to validate address input. */
export async function countryExists(code: string): Promise<boolean> {
  const country = await prisma.country.findUnique({
    where: { code: code.toUpperCase() },
    select: { code: true },
  });
  return country !== null;
}
