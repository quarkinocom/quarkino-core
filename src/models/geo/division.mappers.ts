import type { Division } from "../../generated/prisma/client.js";
import { ancestorIdsFromPath } from "../../services/tree/materialized-path.js";

/**
 * Division → the shape the panel reads (M54 T54.4).
 *
 * Two conversions worth naming. Coordinates are `Decimal` in Prisma and would
 * serialise as an object; they leave here as numbers or null. And `path` is
 * carried on the DTO while appearing in no request body — readable so a
 * breadcrumb can be drawn, writable nowhere, which is AC 6 expressed as two
 * different shapes rather than as a comment.
 */

export interface DivisionDTO {
  id: string;
  name: string;
  level: string;
  parentId: string | null;
  path: string;
  depth: number;
  latitude: number | null;
  longitude: number | null;
  isoCode: string | null;
  countryCode: string | null;
  sortOrder: number;
  sourceKey: string | null;
  packKey: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** One ancestor as a breadcrumb shows it. */
export interface AncestorDTO {
  id: string;
  name: string;
  level: string;
}

export interface DivisionWithAncestorsDTO extends DivisionDTO {
  ancestors: AncestorDTO[];
}

function toNumber(value: Division["latitude"]): number | null {
  return value === null ? null : Number(value);
}

export function toDivisionDTO(row: Division): DivisionDTO {
  return {
    id: row.id,
    name: row.name,
    level: row.level,
    parentId: row.parentId,
    path: row.path,
    depth: row.depth,
    latitude: toNumber(row.latitude),
    longitude: toNumber(row.longitude),
    isoCode: row.isoCode,
    countryCode: row.countryCode,
    sortOrder: row.sortOrder,
    sourceKey: row.sourceKey,
    packKey: row.packKey,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Attach a division's ancestors, root first (AC 4).
 *
 * The order comes from the PATH, not from the lookup: `byId` is a map built from
 * one batched read of every ancestor of every hit, and the path already states
 * the sequence. An ancestor missing from the map is skipped rather than thrown
 * on — a breadcrumb with a gap is still an answer, and a search that 500s
 * because one row was curated away mid-request is not.
 */
export function withAncestors(
  row: Division,
  byId: ReadonlyMap<string, Division>,
): DivisionWithAncestorsDTO {
  const ancestors: AncestorDTO[] = [];
  for (const id of ancestorIdsFromPath(row.path)) {
    const ancestor = byId.get(id);
    if (ancestor) ancestors.push({ id: ancestor.id, name: ancestor.name, level: ancestor.level });
  }
  return { ...toDivisionDTO(row), ancestors };
}
