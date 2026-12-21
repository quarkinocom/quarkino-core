/**
 * The asset id of one album item — `{ assetId }` or a bare id string — or null when
 * the item names none.
 *
 * One reader for the JSON the album field stores, for the download, the library and
 * the grants that are minted against an item (F-186): a second reader is how two of
 * them come to disagree about which file an item is.
 */
export function albumItemAssetId(raw: unknown): string | null {
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    const id = (raw as { assetId?: unknown }).assetId;
    if (typeof id === "string" && id.trim()) return id.trim();
  }
  return null;
}
