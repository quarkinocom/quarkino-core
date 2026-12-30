import type { Prisma } from "../../generated/prisma/client.js";
import { findAssetsByIdsForOrg } from "../../repositories/media/asset.repository.js";
import { toAssetDto, type AssetDto } from "../../models/media/media-view.js";
import { withPosters } from "../media/posters.js";
import { entryPathsOf } from "../seo/entry-paths.js";
import { validateSeo } from "./seo/seo-validation.js";

/**
 * What an answer that lists entries of ANY type shows of one: its type, its
 * address and its picture. The one rule for a curated shelf and a person's
 * saved list, so one entry cannot have a picture on one and none on the other.
 */
export interface ListedEntry {
  typeKey: string;
  path: string;
  image: AssetDto | null;
}

/** The columns {@link listedEntriesOf} reads. */
export const LISTED_ENTRY_SELECT = {
  id: true,
  organizationId: true,
  slug: true,
  seo: true,
  path: true,
  data: true,
  contentTypeId: true,
  contentType: { select: { key: true, config: true } },
} as const;

export type ListedEntryRow = Prisma.EntryGetPayload<{ select: typeof LISTED_ENTRY_SELECT }>;

/** The asset an entry names as its featured image: what a product's card shows first. */
export function featuredAssetId(data: unknown): string | null {
  const featured = (data as { featured_image?: { assetId?: unknown } } | null)?.featured_image;
  return typeof featured?.assetId === "string" ? featured.assetId : null;
}

/** The pictures an entry may show, the first that exists being the one: its card's, then its social image. */
function pictureIdsOf(entry: ListedEntryRow): string[] {
  const social = validateSeo(entry.seo).value?.ogImage;
  return [featuredAssetId(entry.data), social].filter(
    (id): id is string => typeof id === "string" && id !== "",
  );
}

/**
 * Each entry's {@link ListedEntry}, by its id. The reads are per answer: one
 * for the pictures of each organisation in it, and one for the addresses where a type composes them.
 */
export async function listedEntriesOf(
  entries: readonly ListedEntryRow[],
  baseUrl: string,
): Promise<Map<string, ListedEntry>> {
  const wanted = new Map<string, Set<string>>();
  for (const entry of entries) {
    const ids = wanted.get(entry.organizationId) ?? new Set();
    for (const id of pictureIdsOf(entry)) ids.add(id);
    wanted.set(entry.organizationId, ids);
  }
  const [paths, ...found] = await Promise.all([
    entryPathsOf(entries),
    ...[...wanted].map(([organizationId, ids]) => findAssetsByIdsForOrg([...ids], organizationId)),
  ]);
  const assets = new Map((await withPosters(found.flat())).map((asset) => [asset.id, asset]));

  return new Map(
    entries.map((entry) => {
      const picture = pictureIdsOf(entry)
        .map((id) => assets.get(id))
        .find((asset) => asset?.organizationId === entry.organizationId);
      return [
        entry.id,
        {
          typeKey: entry.contentType.key,
          path: paths.get(entry.id) ?? `/${entry.slug}`,
          image: picture ? toAssetDto(picture, baseUrl) : null,
        },
      ];
    }),
  );
}
