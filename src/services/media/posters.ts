import type { Asset } from "../../generated/prisma/client.js";
import { findAssetsByIds } from "../../repositories/media/asset.repository.js";

/**
 * Assets with their posters loaded (#1129), for `toAssetDto`.
 *
 * One read for the whole batch, and none when no asset in it has a poster. The
 * poster is read by the id the video holds. The database keeps that id in the
 * video's organisation and privacy (the `assets_poster_matches_video`
 * trigger), so no narrowing here could exclude a row.
 */
export async function withPosters<T extends Asset>(
  assets: readonly T[],
): Promise<(T & { poster: Asset | null })[]> {
  const ids = [...new Set(assets.map((asset) => asset.posterAssetId).filter((id) => id !== null))];
  const posters = new Map((await findAssetsByIds(ids)).map((poster) => [poster.id, poster]));
  return assets.map((asset) => ({
    ...asset,
    poster: asset.posterAssetId ? (posters.get(asset.posterAssetId) ?? null) : null,
  }));
}

/** One asset, with its poster. */
export async function withPoster<T extends Asset>(asset: T): Promise<T & { poster: Asset | null }> {
  const [loaded] = await withPosters([asset]);
  return loaded!;
}
