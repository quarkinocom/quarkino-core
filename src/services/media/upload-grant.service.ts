import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";
import { extFromMimeSafe, stagingKey } from "../../lib/storage/keys.js";
import type { MediaStorage, UploadGrant as StorageGrant } from "../../lib/storage/media-storage.js";
import { locationForWrite, storageForTarget } from "../../lib/storage/s3-storage.js";
import {
  claimPendingGrant,
  countGrantsForActorSince,
  countGrantsForOrganizationSince,
  createUploadGrant,
  findUploadGrantById,
  updateUploadGrant,
} from "../../repositories/media/upload-grant.repository.js";
import { findUploadPolicyById } from "../../repositories/media/upload-policy.repository.js";
import { acceptUploadWithPolicy, getMedia } from "./media.service.js";
import { resolvePolicy, type ResolvedUploadPolicy } from "./upload-policy.js";
import { getUploadGrantQuota } from "../settings/media-settings.js";
import {
  ConflictError,
  GoneError,
  MediaTooLargeError,
  NotFoundError,
  UploadQuotaExceededError,
} from "../../utils/app-error.js";
import { enforceDescriptor, enforceOuterSize, streamCeilingFor } from "./policy-enforcement.js";
import { loadPolicyByKey } from "./policy-resolution.js";
import { uploadGrantConditions } from "./upload-grant-conditions.js";
import type { Asset, UploadGrant } from "../../generated/prisma/client.js";
import type { UploadGrantStatus } from "../../generated/prisma/enums.js";
import { logger } from "../../lib/logger.js";
import { UPLOAD_TOO_LARGE, byteLimitRefusal } from "../../utils/byte-size.js";

/**
 * Minting the capability to write one object (M60 T60.3).
 *
 * This is the security boundary of the milestone. Everything after it verifies
 * what happened; this is where a caller is handed the ability to put bytes in
 * our bucket, and the constraints below are the whole of the control.
 *
 * Four of them, and each answers a different way this goes wrong:
 *
 * 1. **The client never chooses the key.** It is derived here, under the
 *    policy's own prefix, from a random token. A caller-supplied key is a write
 *    primitive over the entire store — it could overwrite another asset's
 *    original, or land an object where a different policy's rules are assumed.
 * 2. **The policy is resolved server-side and its refusal runs BEFORE the
 *    mint.** Not a second enforcer: `enforceOuterSize` and `enforceDescriptor`
 *    are the same two functions the in-process upload composes, in the same
 *    order (T60.3 AC 7). A grant storage would certainly refuse is a wasted
 *    round trip dressed as a success.
 * 3. **The conditions are the policy's, translated once**, by
 *    `uploadGrantConditions`. The provider evaluates them before accepting a
 *    byte — measured, not assumed; see the live suite.
 * 4. **A quota, because issuance is cheap for the caller and the bill is
 *    ours.** The owner's metered-provider policy deliberately sets no hard
 *    spend ceiling, so a bounded and visible metered surface is the only
 *    control there is.
 *
 * ## What is NOT decided here
 *
 * Whether the bytes are what they claim to be. A declared type is a claim, and
 * the only thing that settles it is the bytes — which arrive at confirm
 * (T60.4), where the sniff runs and a disagreement is refused. The pre-mint
 * check exists to refuse the certainly-wrong early, not to bless the rest.
 */

/** Who is asking, and what reach they hold. */
export interface GrantActor {
  id: string;
  organizationId: string;
}

export interface IssueGrantInput {
  policyKey: string;
  originalName: string;
  contentType: string;
  sizeBytes: number;
}

export interface IssuedGrant {
  row: UploadGrant;
  grant: StorageGrant;
}

/** A day, as the quota's window. See `getUploadGrantQuota` for why not an hour. */
const QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * 128 bits of randomness, hex-encoded.
 *
 * Not the grant id and not the filename — see `stagingKey`. Enough that two
 * concurrent requests cannot collide on a key, which matters because
 * `storageKey` is unique and a collision would surface as a failed upload for
 * whoever lost.
 */
function keyToken(): string {
  return randomBytes(16).toString("hex");
}

/**
 * Refuse before minting when the actor or their organisation is over quota.
 *
 * Counted from the grant ROWS rather than a counter, because a counter and the
 * rows can disagree and the rows are what the bill is made of. Both ceilings are
 * checked, and the actor's first: an operator who has spent their own allowance
 * should be told that, not told their organisation is busy.
 */
async function enforceQuota(actor: GrantActor): Promise<void> {
  const quota = await getUploadGrantQuota();
  const since = new Date(Date.now() - QUOTA_WINDOW_MS);

  const [mine, ours] = await Promise.all([
    countGrantsForActorSince(actor.id, since),
    countGrantsForOrganizationSince(actor.organizationId, since),
  ]);

  const over =
    mine >= quota.perActor
      ? ({ scope: "actor", used: mine, limit: quota.perActor } as const)
      : ours >= quota.perOrganization
        ? ({ scope: "organization", used: ours, limit: quota.perOrganization } as const)
        : undefined;
  if (!over) return;

  // AC 5's second half — the refusal is visible to ops. At `warn` with the
  // actor and the organisation on it, because the interesting case is not one
  // operator hitting a ceiling: it is the same id hitting it every day, which
  // is only legible if the refusals are in the log at all.
  logger.warn(
    {
      actorId: actor.id,
      organizationId: actor.organizationId,
      scope: over.scope,
      used: over.used,
      limit: over.limit,
    },
    "upload grant refused: issuance quota exhausted",
  );
  throw new UploadQuotaExceededError({
    messageKey:
      over.scope === "actor"
        ? "upload_grant.quota_exceeded_actor"
        : "upload_grant.quota_exceeded_organization",
    params: { limit: over.limit },
  });
}

/**
 * Issue one grant, or refuse.
 *
 * `NotFoundError` for an unknown policy comes from `loadPolicyByKey` and is the
 * same answer a caller without permission gets from the route's own guard — the
 * response never discloses whether a policy exists to somebody who may not use
 * it (AC 4).
 */
export async function issueUploadGrant(
  actor: GrantActor,
  input: IssueGrantInput,
  /** Omitted in production: the grant is minted against the POLICY's target (M60 T60.9). */
  injectedStorage?: MediaStorage,
): Promise<IssuedGrant> {
  const policy = await loadPolicyByKey(input.policyKey);
  // Resolved here, from the policy, because the grant a browser posts to names
  // a bucket in its URL and its signature. A grant minted against the default
  // while the policy names another would send the client's bytes to the wrong
  // place — and the confirm, which looks in the right one, would then report an
  // upload that visibly succeeded as missing.
  // ...and recorded on the grant (#158), because the policy's target and the
  // active location can both move before the confirm or the sweep looks.
  const location = locationForWrite(policy.storageTarget, policy.isPrivate);
  const storage = injectedStorage ?? storageForTarget(location);
  await enforceQuota(actor);

  const declaredMime = input.contentType.toLowerCase();
  // The SAME two functions the real upload composes, in the same order — one
  // implementation of every rule, so a grant is never issued for a file the
  // upload path would refuse (AC 7). The declared type stands in for the
  // sniffed one, exactly as `simulateUpload` does, and for the same reason:
  // there are no bytes yet.
  enforceOuterSize(policy, input.sizeBytes);
  const enforced = enforceDescriptor(policy, {
    sizeBytes: input.sizeBytes,
    storedMime: declaredMime,
    originalName: input.originalName,
  });

  const key = stagingKey(policy.key, keyToken(), extFromMimeSafe(enforced.mimeType));
  const grant = await storage.createUploadGrant(
    uploadGrantConditions(policy, { key, kind: enforced.kind, declaredMime }),
  );

  const row = await createUploadGrant({
    organizationId: actor.organizationId,
    uploadPolicyId: policy.id,
    requestedById: actor.id,
    storageKey: key,
    storageTarget: location,
    originalName: input.originalName,
    declaredMimeType: declaredMime,
    declaredSizeBytes: input.sizeBytes,
    expiresAt: grant.expiresAt,
  });

  return { row, grant };
}

/** Never the storage key: it is how an object is fetched, and the caller posts to a signed URL. */
export function toGrantDto(issued: IssuedGrant) {
  return {
    grant: {
      id: issued.row.id,
      url: issued.grant.url,
      fields: issued.grant.fields,
      expiresAt: issued.row.expiresAt.toISOString(),
    },
  };
}

// ---------------------------------------------------------------------------
// Confirm (M60 T60.4, #203)
// ---------------------------------------------------------------------------

/**
 * Turn a rumour into a record.
 *
 * Until confirm runs, an object in the bucket is something a client says it
 * put there. Afterwards an `Asset` row asserts things about bytes this server
 * has now actually looked at — which is the whole difference between a direct
 * upload and an unvalidated dumping ground.
 *
 * ## It reuses the acceptance path rather than restating it
 *
 * The bytes are fetched and handed to `acceptUploadWithPolicy`, which is
 * `acceptUpload` with the policy passed in rather than named. The sniff, the
 * allow-lists, the SVG sanitisation, the dedupe, the rendition derivation and
 * the row are all the in-process path's, unchanged. That is AC 9 satisfied
 * structurally: there is one piece of code that fills an `Asset`, so two paths
 * cannot fill it differently.
 *
 * ## The design that was reconsidered, and why
 *
 * An earlier plan had confirm stream-copy `VIDEO` and `RAW` objects from the
 * staging key to the content key, hashing as it went, so a large file was never
 * held in memory. It was dropped, and the reason is worth recording because the
 * dropped version looks better:
 *
 * The in-process path **already** buffers. `request.file().toBuffer()` holds a
 * 200 MB video whole, bounded by the policy's own ceiling. So the stream copy
 * would not have made large uploads cheap — it would have made ONE of the two
 * paths cheap, and to do that it needed its own way of writing the object and
 * its own way of filling the row. That is precisely the second implementation
 * AC 9 exists to prevent, bought for an improvement that belongs to both paths
 * or to neither.
 *
 * What is kept from it is the part that costs nothing: the size is read from
 * `headObject` and checked against the policy BEFORE a byte is fetched, so an
 * object larger than the policy allows is refused without ever being held.
 */

/**
 * Read the object, refusing past the policy's ceiling as it goes.
 *
 * The size was already checked against `headObject`, so this should never fire
 * — which is the reason it is here. `headObject` reports what storage says the
 * object is, and the fetch is a second request: a gateway that answers the two
 * differently, or an object replaced between them, would otherwise put an
 * unbounded body in this process's memory on the strength of an earlier
 * promise. The cap is the policy's own, so the refusal is the same refusal by
 * the same rule.
 */
async function bufferWithCeiling(stream: Readable, policy: ResolvedUploadPolicy): Promise<Buffer> {
  const ceiling = streamCeilingFor(policy);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as ArrayBufferLike);
    total += piece.length;
    if (total > ceiling) {
      stream.destroy();
      throw new MediaTooLargeError(byteLimitRefusal(UPLOAD_TOO_LARGE, ceiling));
    }
    chunks.push(piece);
  }
  return Buffer.concat(chunks);
}

/** Grant states from which a confirm can still do something. */
const CONFIRMABLE: UploadGrantStatus[] = ["PENDING"];

export interface ConfirmedUpload {
  asset: Asset;
  /** False when another concurrent confirm was the one that created it. */
  created: boolean;
}

/**
 * Refuse, mark the grant, and schedule the object's removal.
 *
 * `updateUploadGrant` rather than `claimPendingGrant`, because by the time this
 * runs the row is no longer `PENDING` — this caller claimed it. The grant is
 * marked BEFORE the object is deleted and the deletion is allowed to fail: a
 * `REJECTED` row with an object still in the bucket is a sweep's problem, and
 * an object deleted with the grant left mid-flight is a confirm that can never
 * succeed and never explain why.
 */
async function abandon(grant: UploadGrant, storage: MediaStorage, error: unknown): Promise<never> {
  await updateUploadGrant(grant.id, { status: "REJECTED", confirmedAt: null });
  await storage.delete(grant.storageKey).catch((cause: unknown) => {
    logger.warn(
      { grantId: grant.id, err: cause },
      "rejected upload: the object could not be removed and is left for the sweep",
    );
  });
  throw error;
}

/**
 * Refuse before anything was claimed — the pre-claim failures.
 *
 * Separate from {@link abandon} because the row is still `PENDING` here and
 * `claimPendingGrant` is the right instrument: a concurrent confirm that DID
 * claim it must not have its state overwritten by this one's refusal.
 */
async function refuseUnclaimed(
  grant: UploadGrant,
  storage: MediaStorage,
  error: unknown,
): Promise<never> {
  await claimPendingGrant(grant.id, { status: "REJECTED" });
  await storage.delete(grant.storageKey).catch(() => undefined);
  throw error;
}

/** How long a losing confirm waits for the winner to record its asset. */
const WINNER_WAIT_MS = 3_000;
const WINNER_POLL_MS = 25;

/**
 * The losing side of a concurrent confirm: return what the winner produced.
 *
 * A short bounded wait rather than an immediate answer, because the winner
 * claims the grant BEFORE it writes the asset — so for a few milliseconds the
 * row says `CONFIRMED` with no `assetId` on it yet. Answering "not found" in
 * that window would make a retry-safe endpoint fail exactly when two clients
 * retried, which is the case idempotency exists for.
 *
 * A timeout is a `ConflictError` and not a silent second write: if the winner
 * really is stuck, the honest answer is "try again", not a duplicate asset.
 */
async function followTheWinner(
  actor: GrantActor,
  grant: UploadGrant,
  storage: MediaStorage,
): Promise<ConfirmedUpload> {
  void storage;
  const deadline = Date.now() + WINNER_WAIT_MS;
  for (;;) {
    const current = await findUploadGrantById(grant.id, "own_org", actor.organizationId);
    if (current?.assetId) return { asset: await getMedia(current.assetId), created: false };
    // The winner refused it. The loser gets the same refusal rather than a
    // different one: two callers confirming one grant saw one outcome.
    if (current?.status === "REJECTED") {
      throw new ConflictError({ messageKey: "upload_grant.content_rejected" });
    }
    if (Date.now() >= deadline) {
      throw new ConflictError({ messageKey: "upload_grant.confirm_in_flight" });
    }
    await new Promise((resolve) => setTimeout(resolve, WINNER_POLL_MS));
  }
}

export async function confirmUploadGrant(
  actor: GrantActor,
  grantId: string,
  /** Omitted in production: resolved from the grant's own policy (M60 T60.9). */
  injectedStorage?: MediaStorage,
): Promise<ConfirmedUpload> {
  // Narrowed to the caller's organisation, and the refusal for somebody else's
  // grant is the SAME 404 a made-up id gives (AC 5). A distinct answer would
  // tell one tenant that another tenant's grant exists.
  const grant = await findUploadGrantById(grantId, "own_org", actor.organizationId);
  if (!grant) throw new NotFoundError({ messageKey: "upload_grant.not_found" });
  // Before the head, the fetch and every refusal path below, all of which take
  // a driver: the object is in the bucket this grant's policy names.
  const storage = injectedStorage ?? storageForTarget(grantLocation(grant));

  // Already done. Returning the existing asset rather than an error is what
  // makes confirm safe to retry — a client that lost the response to a network
  // blip must not be told its upload failed (AC 2).
  if (grant.status === "CONFIRMED" && grant.assetId) {
    return { asset: await getMedia(grant.assetId), created: false };
  }
  if (!CONFIRMABLE.includes(grant.status)) {
    // A grant that was refused says so (F-430). "Expired" sent the caller to
    // ask for a new window and upload the same file again, to be refused again.
    if (grant.status === "REJECTED") {
      throw new GoneError({ messageKey: "upload_grant.content_rejected" });
    }
    throw new GoneError({ messageKey: "upload_grant.expired" });
  }

  // `headObject` first, and it is not an optimisation: a grant nobody uploaded
  // to must fail here rather than in a fetch, because a fetch of a missing key
  // is an error whose shape depends on the driver (AC 4).
  const head = await storage.headObject(grant.storageKey);
  if (!head) {
    throw new ConflictError({ messageKey: "upload_grant.object_missing" });
  }

  const policyRow = await findUploadPolicyById(grant.uploadPolicyId);
  if (!policyRow) {
    // The policy was deleted between mint and confirm. A refusal, never a
    // fallback: the alternative is judging the file by whatever rule happens to
    // be nearest, which is the failure T36.1b AC3 exists to prevent.
    return refuseUnclaimed(
      grant,
      storage,
      new NotFoundError({
        messageKey: "upload_policy.unknown_key",
        params: { key: grant.uploadPolicyId },
      }),
    );
  }
  const policy = resolvePolicy(policyRow);

  // The ACTUAL size, from storage, not the number the caller declared (AC 7).
  // Before the fetch, so an object over the ceiling is never held in memory.
  try {
    enforceOuterSize(policy, head.contentLength);
  } catch (error) {
    return refuseUnclaimed(grant, storage, error);
  }

  // 🔴 The claim happens HERE, before the asset is written, and the ordering is
  // the whole of the concurrency answer.
  //
  // The obvious arrangement — create the asset, then claim the grant — was
  // written first and fails: two confirms both miss the checksum dedupe, both
  // call `createAsset`, and the loser dies on the `storage_key` unique
  // constraint with a raw Prisma error. (That race exists on the in-process
  // path too, for two concurrent uploads of identical bytes; it is filed rather
  // than fixed here, because `storeAccepted` is shared by five upload paths and
  // is not this task's to change alone.)
  //
  // Claiming first makes the grant itself the lock: exactly one call moves the
  // row out of `PENDING`, and only that call writes.
  const won = await claimPendingGrant(grant.id, { status: "CONFIRMED", confirmedAt: new Date() });
  if (!won) return followTheWinner(actor, grant, storage);

  let bytes: Buffer;
  try {
    bytes = await bufferWithCeiling((await storage.getObject(grant.storageKey)).body, policy);
  } catch (error) {
    return abandon(grant, storage, error);
  }

  let asset: Asset;
  try {
    asset = await acceptUploadWithPolicy(
      {
        // The GRANT's organisation — the fifth upload door, and the one the
        // count of four missed until the required field found it. A grant
        // carries its own column (it cannot reach one through its policy, which
        // is instance-wide), so the asset a confirm writes belongs exactly
        // where the capability to write it did (#755).
        organizationId: grant.organizationId,
        body: bytes,
        // The DECLARED type, exactly as the multipart path passes the part's
        // header — and `enforcePolicy` sniffs the bytes and refuses a
        // disagreement. The declaration is an input to the check, never the
        // answer (AC 1).
        contentType: grant.declaredMimeType,
        // The name recorded at mint. Not one supplied now: a name given twice
        // can differ, and the second would be judged by a rule the first passed.
        originalName: grant.originalName,
        createdById: grant.requestedById,
      },
      policy,
      storage,
      // Where the staging object is, so the asset lands beside it (#158).
      grantLocation(grant),
    );
  } catch (error) {
    return abandon(grant, storage, error);
  }

  await updateUploadGrant(grant.id, { assetId: asset.id });

  // The staging object has served its purpose — the asset lives at its
  // content-addressed key now. Best-effort: a failure here leaves an object the
  // sweep will collect, which is strictly better than failing a confirm that has
  // already produced a valid asset.
  await storage.delete(grant.storageKey).catch((cause: unknown) => {
    logger.warn(
      { grantId: grant.id, err: cause },
      "confirmed upload: the staging object could not be removed and is left for the sweep",
    );
  });

  return { asset, created: true };
}

/**
 * The location a grant's object is posted to (#158): recorded at mint. A grant
 * minted before locations were recorded falls back to what the mint resolved
 * then — its policy's target, or the active location.
 */
export function grantLocation(grant: {
  storageTarget: string | null;
  uploadPolicy: { storageTarget: string | null; isPrivate: boolean };
}): string {
  return (
    grant.storageTarget ??
    locationForWrite(grant.uploadPolicy.storageTarget, grant.uploadPolicy.isPrivate)
  );
}
