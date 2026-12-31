import type { Asset, Prisma } from "../../generated/prisma/client.js";
import { ASSET_CHANGED, type AssetChangedPayload } from "../../modules/kernel/public/events.js";
import { emit } from "../events/emit.js";

/**
 * `kernel.asset.changed`, in the transaction of the write: a storefront that
 * keeps rendered pages shows the picture's present crop, words and address.
 *
 * 🔒 Only for a public file, and never its name or its words: a private file is
 * on no page, and that one changed is nobody's business.
 */
export async function stateAssetChanged(
  tx: Prisma.TransactionClient,
  asset: Pick<Asset, "id" | "organizationId" | "kind" | "isPrivate">,
  change: AssetChangedPayload["change"],
): Promise<void> {
  if (asset.isPrivate) return;
  await emit(tx, ASSET_CHANGED, {
    assetId: asset.id,
    organizationId: asset.organizationId,
    kind: asset.kind,
    change,
  });
}
