import type { UploadGrantInput } from "../../lib/storage/media-storage.js";
import { maxBytesForKind, MIME_WILDCARD, type ResolvedUploadPolicy } from "./upload-policy.js";

/**
 * A policy, translated into the conditions storage will enforce (M60 T60.1).
 *
 * The ONE place this translation happens. `src/lib/storage/*` is the layer
 * callers depend on instead of the S3 SDK, so a driver may not import a media
 * type; and two drivers each deriving conditions from a policy would be two
 * answers to "what does this policy allow", which is precisely the drift
 * `policy-enforcement.ts` exists to prevent one layer up.
 *
 * Nothing here reads a limit from a caller. The request says which POLICY it is
 * filling and what it claims about the file; the numbers come from the stored
 * row.
 */

/**
 * How long a grant is good for.
 *
 * Fifteen minutes: long enough for a large file on a poor connection, short
 * enough that a leaked grant is a narrow window rather than a standing right to
 * write to the bucket. The hardening advice for presigned URLs is unanimous on
 * short expiry and one purpose per URL, and this is both.
 */
export const GRANT_TTL_SECONDS = 15 * 60;

export interface GrantConditionInput {
  /** The key the server derived. Never the client's. */
  key: string;
  /** The asset kind the declared type resolves to — decides which cap applies. */
  kind: string;
  /**
   * The content type the caller declared, already ACCEPTED by
   * `enforceDescriptor` before this is called.
   */
  declaredMime: string;
  ttlSeconds?: number;
}

/**
 * Whether the policy constrains the content type at all.
 *
 * Mirrors `mimeAllowed` in `policy-enforcement.ts` exactly, and must keep
 * mirroring it: an empty allow-list documents itself as "no constraint of this
 * sort" (`UploadPolicy.allowedMimeTypes`), and a list containing the wildcard
 * says the same thing in the other spelling. A grant that invented a constraint
 * in either case would refuse an upload the in-process path accepts, and the
 * two paths agreeing is M60's exit criterion 3.
 */
function constrainsMime(policy: ResolvedUploadPolicy): boolean {
  return policy.allowedMimeTypes.length > 0 && !policy.allowedMimeTypes.includes(MIME_WILDCARD);
}

/**
 * The conditions a grant for this policy and this file must carry.
 *
 * The content-type condition is a `starts-with` on the DECLARED type rather
 * than on a prefix computed from the allow-list, and the reason is that a
 * common prefix is the wrong instrument: a policy allowing `image/png` and
 * `application/pdf` has no common prefix at all, so the computed condition
 * would be the empty string — a condition that constrains nothing while looking
 * like one. One grant is for one file, the declared type has already been
 * accepted against the allow-list before this runs, and pinning it is both
 * tighter and honest about what it means.
 */
export function uploadGrantConditions(
  policy: ResolvedUploadPolicy,
  input: GrantConditionInput,
): UploadGrantInput {
  return {
    key: input.key,
    minBytes: policy.minBytes,
    // The per-kind cap OVERRIDES `maxBytes` for the kinds it names, which is
    // what makes a 15 MB image and a 200 MB video expressible in one policy.
    maxBytes: maxBytesForKind(policy, input.kind),
    ...(constrainsMime(policy) ? { contentTypePrefix: input.declaredMime.toLowerCase() } : {}),
    expiresInSeconds: input.ttlSeconds ?? GRANT_TTL_SECONDS,
  };
}
