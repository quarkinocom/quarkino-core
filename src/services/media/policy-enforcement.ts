import { bytesAgreeWithDeclared, sniffMime } from "./sniff.js";
import { loadPolicyByKey, policyKeyFrom, type PolicyBearingConfig } from "./policy-resolution.js";
import { maxBytesForKind, MIME_WILDCARD, type ResolvedUploadPolicy } from "./upload-policy.js";
import {
  AppError,
  MediaTooLargeError,
  UnsupportedMediaError,
  ValidationError,
} from "../../utils/app-error.js";
import type { AssetKind } from "../../generated/prisma/enums.js";
import { UPLOAD_TOO_LARGE, byteLimitRefusal } from "../../utils/byte-size.js";

/**
 * The one place an upload is accepted or refused (M36 T36.1c).
 *
 * Four paths used to decide this for themselves — the media library, a form's
 * FILE field, a UGC attachment and a case document — with four different sets
 * of checks. Only one of them sniffed the bytes. They now all call this, and
 * `policy-enforcement.meta.test.ts` fails naming any new path that does not.
 *
 * ## It holds no reference to the request (D36.1)
 *
 * `enforcePolicy` is a pure function of the policy and the bytes: no request,
 * no multipart part, no I/O. That is what keeps the deferred presigned path
 * (T36.3) an ADDITION rather than a rewrite — a confirm step re-reads an object
 * out of storage and has no request body to hold, and it can call exactly this.
 * A test calls it directly, with no request in scope.
 *
 * ## The client never carries a constraint
 *
 * Nothing here reads a limit, a type list or a signed blob from the caller. The
 * request says which FIELD it is filling; the field names a policy; the policy
 * is read from the database. A larger limit in the request body is not
 * overridden — it is never looked at.
 */

/** What the enforcer is given about one file. Bytes, and what the caller CLAIMS. */
export interface UploadCandidate {
  /** The content type the upload declared — attacker-controlled, never trusted alone. */
  declaredMime: string;
  /** The bytes as received. */
  bytes: Buffer;
  /** The submitted filename, for the extension check. */
  originalName: string;
}

/** What the enforcer decided, for the caller to persist. */
export interface EnforcementResult {
  /** The type to store, taken from the bytes when they are recognisable. */
  mimeType: string;
  /** The asset kind the policy accepted it as. */
  kind: AssetKind;
  /** Whether the asset must be kept off the public proxy. */
  isPrivate: boolean;
  /** The policy that accepted it — recorded on the asset (AC7). */
  policyId: string;
}

/** Which kind a MIME belongs to. The one mapping, rather than four. */
export function kindForMime(mimeType: string): AssetKind {
  const mime = mimeType.toLowerCase();
  if (mime === "image/svg+xml") return "SVG";
  if (mime.startsWith("image/")) return "IMAGE";
  if (mime.startsWith("video/")) return "VIDEO";
  return "RAW";
}

/** The extension a filename claims, lower-cased and without its dot. */
function extensionOf(originalName: string): string {
  const dot = originalName.lastIndexOf(".");
  if (dot < 0 || dot === originalName.length - 1) return "";
  return originalName.slice(dot + 1).toLowerCase();
}

function mimeAllowed(policy: ResolvedUploadPolicy, mimeType: string): boolean {
  if (policy.allowedMimeTypes.length === 0) return true;
  if (policy.allowedMimeTypes.includes(MIME_WILDCARD)) return true;
  return policy.allowedMimeTypes.includes(mimeType.toLowerCase());
}

/**
 * The byte ceiling to stream against, before the kind is known (AC2).
 *
 * A size check that runs after the whole body is buffered is a
 * memory-exhaustion vector, not a validation — so the caller aborts the stream
 * at this number and the exact per-kind cap is applied afterwards. It is the
 * widest the policy could possibly allow, because which kind arrived is not
 * knowable until some bytes have.
 */
export function streamCeilingFor(policy: ResolvedUploadPolicy): number {
  return Math.max(policy.maxBytes, ...Object.values(policy.kindMaxBytes), 1);
}

/**
 * How many files a policy accepts in one selection (AC3).
 *
 * Separate from {@link enforcePolicy}, which sees one file at a time: the count
 * is a property of the SELECTION, and folding it in would make the enforcer
 * need to know how many of its siblings there were.
 */
export function enforceFileCount(policy: ResolvedUploadPolicy, count: number): void {
  if (count < policy.minFiles) {
    throw new ValidationError(
      { files: "upload.too_few_files" },
      { messageKey: "upload.too_few_files", params: { min: policy.minFiles } },
    );
  }
  if (count > policy.maxFiles) {
    throw new ValidationError(
      { files: "upload.too_many_files" },
      { messageKey: "upload.too_many_files", params: { max: policy.maxFiles } },
    );
  }
}

/**
 * What a file is, once the parts that need no bytes are known (M56 T56.3).
 *
 * The seam between the checks that need the FILE and the checks that need only
 * a description of it. `enforcePolicy` fills `storedMime` from the bytes;
 * `simulateUpload` fills it from what the caller declares and says so.
 */
export interface UploadDescriptor {
  /** The size in bytes — observed for a real upload, claimed for a simulation. */
  sizeBytes: number;
  /** The type the file will be stored as. */
  storedMime: string;
  /** The submitted filename, for the extension check. */
  originalName: string;
}

/**
 * The size checks that run before the kind is known.
 *
 * First, because anything past them has already cost memory — and separated
 * out because a simulation can answer them from a claimed size with no file in
 * hand.
 */
export function enforceOuterSize(policy: ResolvedUploadPolicy, sizeBytes: number): void {
  if (sizeBytes < policy.minBytes) {
    throw new ValidationError(
      { file: "upload.too_small" },
      { messageKey: "upload.too_small", params: { bytes: policy.minBytes } },
    );
  }

  const ceiling = streamCeilingFor(policy);
  if (sizeBytes > ceiling) {
    throw new MediaTooLargeError(byteLimitRefusal(UPLOAD_TOO_LARGE, ceiling));
  }
}

/**
 * What the file will be stored as, decided by its BYTES.
 *
 * The half a simulation cannot run, and the reason `simulateUpload` reports
 * `upload.content_mismatch` as not evaluated: there is no file, so there is
 * nothing to disagree with the declared type.
 */
export function resolveStoredMime(file: UploadCandidate): string {
  // The bytes decide, not the header. A PNG renamed `.pdf` is refused here,
  // whatever the multipart part claimed.
  if (!bytesAgreeWithDeclared(file.bytes, file.declaredMime)) {
    throw new UnsupportedMediaError({ messageKey: "upload.content_mismatch" });
  }
  const mimeType = (sniffMime(file.bytes) ?? file.declaredMime).toLowerCase();
  // A zip-family sniff cannot separate a `.docx` from a `.zip`, so the DECLARED
  // member of the family is what gets stored — the allow-list already agreed to
  // it by name, and storing everything as `application/zip` would make an
  // uploaded Word document undownloadable as one.
  return mimeType === "application/zip" || mimeType === "application/x-ole-storage"
    ? file.declaredMime.toLowerCase()
    : mimeType;
}

/**
 * Every rule that can be decided from a DESCRIPTION of the file.
 *
 * The allow-lists and the per-kind ceiling, in the order the real upload
 * applies them — which is load-bearing, because two rules can both refuse one
 * file and an operator asking "why not" needs the answer the upload would
 * actually give.
 */
export function enforceDescriptor(
  policy: ResolvedUploadPolicy,
  descriptor: UploadDescriptor,
): EnforcementResult {
  const { sizeBytes, storedMime, originalName } = descriptor;

  if (!mimeAllowed(policy, storedMime)) {
    throw new UnsupportedMediaError({
      messageKey: "upload.type_not_allowed",
      params: { type: storedMime },
    });
  }

  if (policy.allowedExtensions.length > 0) {
    const extension = extensionOf(originalName);
    if (!policy.allowedExtensions.includes(extension)) {
      throw new UnsupportedMediaError({
        messageKey: "upload.extension_not_allowed",
        params: { value: extension },
      });
    }
  }

  const kind = kindForMime(storedMime);
  if (policy.allowedKinds.length > 0 && !policy.allowedKinds.includes(kind)) {
    throw new UnsupportedMediaError({ messageKey: "upload.kind_not_allowed" });
  }

  const kindCeiling = maxBytesForKind(policy, kind);
  if (sizeBytes > kindCeiling) {
    throw new MediaTooLargeError(byteLimitRefusal(UPLOAD_TOO_LARGE, kindCeiling));
  }

  return { mimeType: storedMime, kind, isPrivate: policy.isPrivate, policyId: policy.id };
}

/**
 * Accept or refuse one file against one policy. Pure.
 *
 * The order is deliberate. The cheap outer size check runs first, because
 * anything past it has already cost memory. The sniff runs next, because every
 * check after it must be made against what the file IS rather than what it
 * claims. The per-kind cap runs last of the size checks, because the kind is
 * not knowable until the sniff has happened.
 *
 * Since M56 T56.3 the three steps are named functions rather than one body,
 * and the composition here IS the order. The simulation calls the first and
 * the third with the second's answer supplied by the caller, so there is one
 * implementation of every rule and no second copy to drift — a simulator that
 * says yes where the real upload says no has given the operator a written
 * promise the system breaks.
 */
export function enforcePolicy(
  policy: ResolvedUploadPolicy,
  file: UploadCandidate,
): EnforcementResult {
  const sizeBytes = file.bytes.length;
  enforceOuterSize(policy, sizeBytes);
  const storedMime = resolveStoredMime(file);
  return enforceDescriptor(policy, { sizeBytes, storedMime, originalName: file.originalName });
}

/**
 * Load the policy a configuration names and enforce it.
 *
 * The I/O half, kept apart from the pure half above so a caller with no
 * database — or no request — can still use the rules.
 */
export async function enforceConfiguredPolicy(
  config: PolicyBearingConfig | null | undefined,
  file: UploadCandidate,
): Promise<EnforcementResult> {
  const policy = await loadPolicyByKey(policyKeyFrom(config));
  return enforcePolicy(policy, file);
}

/**
 * What a caller can tell us about a file it has not uploaded (M56 T56.3, #213).
 *
 * The three things a browser knows about a selected file before sending it —
 * which is what makes the simulation useful to a panel that wants to refuse
 * early rather than after a slow upload.
 */
export interface UploadSimulationInput {
  /** The type the caller claims. Never trusted for a real upload; all there is for a simulation. */
  declaredMime: string;
  originalName: string;
  sizeBytes: number;
}

/** One rule the simulation could not decide, and the caller is told which. */
export interface UploadSimulationResult {
  accepted: boolean;
  /** The refusal the real upload would give: its message key and its params. */
  refusal: { messageKey: string; params: Record<string, string | number> } | null;
  /**
   * Checks the real upload runs and this did not, as message keys.
   *
   * ⚠️ Always non-empty. See {@link simulateUpload}.
   */
  checksNotEvaluated: string[];
}

/**
 * The rules that need the file itself, and which a description cannot answer.
 *
 * One entry today, and it is the important one: `bytesAgreeWithDeclared` and
 * the sniff decide what a file IS, and a caller who has not sent the file has
 * told us only what it CLAIMS.
 */
const CHECKS_NEEDING_BYTES = ["upload.content_mismatch"] as const;

/**
 * Would this file be accepted, and if not, why not (M56 T56.3, #213)?
 *
 * ## It reuses the acceptance path — it does not restate it
 *
 * Every rule here is `enforceOuterSize` and `enforceDescriptor`, the same two
 * functions {@link enforcePolicy} composes, in the same order. There is no
 * second copy of a limit, an allow-list or an ordering. A simulator that says
 * yes where the real upload says no is worse than none, because the operator
 * now has a written promise the system breaks.
 *
 * ## And it says what it could not evaluate
 *
 * A simulation runs on a DESCRIPTION, so the byte checks cannot run: a
 * descriptor declaring `image/png` for what is really a PDF is accepted here
 * and refused on upload. That is not a defect to be papered over, it is the
 * boundary of what the question can mean — and the honest thing is to name it
 * rather than to let `accepted: true` be read as a guarantee.
 *
 * AWS's IAM policy simulator is the reference implementation of this shape and
 * documents the same limit in its own documentation: it follows the real
 * engine's evaluation order and cannot evaluate every policy type or every
 * real-world request context. The failure mode of a simulator is not being
 * wrong, it is being trusted about a question it never answered.
 */
export function simulateUpload(
  policy: ResolvedUploadPolicy,
  input: UploadSimulationInput,
): UploadSimulationResult {
  const checksNotEvaluated = [...CHECKS_NEEDING_BYTES];
  try {
    enforceOuterSize(policy, input.sizeBytes);
    // The DECLARED type stands in for the sniffed one — the one substitution
    // this function makes, and the reason for `checksNotEvaluated`.
    enforceDescriptor(policy, {
      sizeBytes: input.sizeBytes,
      storedMime: input.declaredMime.toLowerCase(),
      originalName: input.originalName,
    });
    return { accepted: true, refusal: null, checksNotEvaluated };
  } catch (error) {
    if (!(error instanceof AppError) || !error.messageKey) throw error;
    // The key and the params the REAL refusal carries, so a caller renders one
    // sentence for both paths rather than maintaining a second vocabulary.
    return {
      accepted: false,
      refusal: { messageKey: error.messageKey, params: error.messageParams ?? {} },
      checksNotEvaluated,
    };
  }
}
