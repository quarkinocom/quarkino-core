import type { AssetScanStatus } from "../../../generated/prisma/enums.js";

/**
 * 🔒 Whether an asset's bytes may be served — the ONE place that decides (M60
 * T60.6 AC 3, AC 6).
 *
 * ## Why this is a function and not four `if`s
 *
 * Four places in this codebase read an asset's bytes out of storage: the public
 * `/media` proxy, an album's cover, a case document's signed download and the
 * admin's view of the same document. Before this milestone each of them decided
 * for itself what "may be served" meant — and each of them decided the same
 * thing, so nothing went wrong and nobody noticed that the answer was written
 * four times.
 *
 * A scan verdict is the first rule where they would have diverged. Whoever adds
 * a fifth reader, or a signed-URL redirect that skips the proxy entirely, is not
 * going to remember a verdict introduced in a milestone about direct uploads.
 * So `test/unit/asset-serving-rule.test.ts` DERIVES the readers from the source
 * and fails naming any that does not come through here.
 *
 * ## SKIPPED is servable and CLEAN is servable, and they are not the same
 *
 * `SKIPPED` means no scanner was configured when the bytes arrived. The asset
 * is served, because an instance that has not turned scanning on is in exactly
 * the state every instance was in before this milestone, and refusing its whole
 * library would be a feature that breaks the product by existing.
 *
 * `FAILED` is NOT servable, and that asymmetry is the point. A scanner that
 * could not answer is not the same as no scanner: something was supposed to
 * look and could not, and serving on that basis is failing open — which turns
 * the control off precisely when it is malfunctioning.
 */
const SERVABLE: ReadonlySet<AssetScanStatus> = new Set<AssetScanStatus>(["CLEAN", "SKIPPED"]);

/** The shape this rule needs. Deliberately narrow, so a caller cannot pass "the id". */
export interface ServableAsset {
  isPrivate: boolean;
  scanStatus: AssetScanStatus;
}

/**
 * May these bytes leave the building on a PUBLIC path?
 *
 * Two questions, answered together because every caller asks both and one of
 * them used to be answered four times. `isPrivate` is unchanged M3 behaviour;
 * the verdict is the new half.
 */
export function isPubliclyServable(asset: ServableAsset): boolean {
  return !asset.isPrivate && SERVABLE.has(asset.scanStatus);
}

/**
 * May these bytes leave the building on an ALREADY-AUTHORISED path?
 *
 * A case document's signed download has established that this person may see
 * this file. That does not make an infected file safe to hand them — the
 * verdict is about the bytes, not about the audience — so the scan half still
 * applies and only the privacy half is waived.
 */
export function isServableToAuthorised(asset: ServableAsset): boolean {
  return SERVABLE.has(asset.scanStatus);
}

/** Statuses that mean "a scanner is expected to answer and has not yet". */
export function isAwaitingVerdict(status: AssetScanStatus): boolean {
  return status === "PENDING";
}
