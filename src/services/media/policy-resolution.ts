import {
  findPolicyReferences,
  findUploadPolicyByKey,
  listUploadPolicies,
  type PolicyReference,
} from "../../repositories/media/upload-policy.repository.js";
import { POLICY_KEY } from "./policy-defaults.js";
import { resolvePolicy, type ResolvedUploadPolicy } from "./upload-policy.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";

/**
 * Which policy governs an upload, looked up by key (M36 T36.1b).
 *
 * The one place a `uploadPolicyKey` in somebody's configuration becomes a rule
 * the enforcer can read. Two properties matter and both are here rather than at
 * each call site:
 *
 * 1. **The key is resolved server-side, from stored configuration.** A client
 *    never carries a policy, a limit, or a signed blob describing one — the
 *    request says which FIELD it is filling, and the field says which policy
 *    governs it.
 * 2. **A missing policy is a refusal, never a fallback.** A field naming a
 *    policy that has gone would otherwise quietly revert to something looser,
 *    which is precisely the failure T36.1b AC3 exists to prevent.
 */

/**
 * The documented default where a field names no policy (AC2).
 *
 * `default` for everything, because it IS today's behaviour: before this
 * milestone every context read the same two global settings, so one fallback
 * reproduces what an unconfigured field already did. A per-field-type table of
 * fallbacks would be a second set of rules nobody declared.
 */
export const FALLBACK_POLICY_KEY = POLICY_KEY.Default;

/** The config shape any media-bearing field shares — content, form or UGC. */
export interface PolicyBearingConfig {
  uploadPolicyKey?: string | null;
}

/**
 * The key a configuration names, or the documented fallback.
 *
 * The fallback is a PARAMETER because one context's "no policy named" is not
 * `default` (#821). A form FILE field that names none has always been judged by
 * `form_file` — images and PDFs at 10 MB — and `default` is looser in every
 * dimension that matters on an unauthenticated endpoint: it admits SVG and
 * video, and caps an image at 15 MB. Reading the key through one mechanism must
 * not quietly re-point every unconfigured form field at a wider policy, so the
 * caller that knows the context supplies the answer for its own.
 *
 * It is the FALLBACK that varies, never the reading: a key that IS named is
 * resolved the same way everywhere, and an unknown one is still a refusal.
 */
export function policyKeyFrom(
  config: PolicyBearingConfig | null | undefined,
  fallback: string = FALLBACK_POLICY_KEY,
): string {
  const key = config?.uploadPolicyKey;
  return typeof key === "string" && key.trim() ? key.trim() : fallback;
}

/**
 * Load the policy a configuration names.
 *
 * Throws rather than returning null: every caller is about to accept bytes, and
 * "no policy" is not a state in which that may happen.
 */
export async function loadPolicyByKey(key: string): Promise<ResolvedUploadPolicy> {
  const row = await findUploadPolicyByKey(key);
  if (!row) throw new NotFoundError({ messageKey: "upload_policy.unknown_key", params: { key } });
  return resolvePolicy(row);
}

/** The policy governing a configured field, falling back to the documented default. */
export function loadPolicyForConfig(
  config: PolicyBearingConfig | null | undefined,
): Promise<ResolvedUploadPolicy> {
  return loadPolicyByKey(policyKeyFrom(config));
}

/**
 * A definition-write-time existence check (AC1).
 *
 * Refused HERE, where the operator who typed the key is still present, rather
 * than at upload time — by then the definition is stored and the refusal lands
 * on whoever happened to be uploading a file.
 *
 * The precedent is `assertAlbumLeadForm`: structural shape is checked by the
 * pure config validator, and existence is checked by the admin service that has
 * the database.
 */
export async function assertUploadPolicyExists(
  key: string | null | undefined,
  field = "uploadPolicyKey",
): Promise<void> {
  if (key === undefined || key === null || key === "") return;
  const row = await findUploadPolicyByKey(key);
  if (!row) {
    throw new ValidationError(
      { [field]: "upload_policy.unknown_key" },
      { messageKey: "upload_policy.unknown_key", params: { key } },
    );
  }
}

/** Every policy key that exists, for a caller validating a batch of definitions. */
export async function knownPolicyKeys(): Promise<Set<string>> {
  const rows = await listUploadPolicies();
  return new Set(rows.map((row) => row.key));
}

/**
 * Refuse to delete a policy anything still names, and say what (AC3).
 *
 * The failure this prevents is quiet: a field naming a policy that has gone
 * would fall back to the documented default, which is LOOSER than most policies
 * anybody bothers to create. A passport-scan field would silently start
 * accepting whatever the media library accepts, and nothing would say so.
 */
export async function assertPolicyUnreferenced(key: string): Promise<void> {
  const references = await findPolicyReferences(key);
  if (references.length === 0) return;
  throw new ConflictError({
    messageKey: "upload_policy.in_use_by_fields",
    params: {
      count: references.length,
      fields: references.map((r: PolicyReference) => `${r.kind}:${r.key}`).join(", "),
    },
  });
}
