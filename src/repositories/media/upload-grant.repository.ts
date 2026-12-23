import { prisma } from "../../database/prisma.js";
import type { Prisma, UploadGrant } from "../../generated/prisma/client.js";
import type { UploadGrantStatus } from "../../generated/prisma/enums.js";
import { whereForOrg, type OrgScope } from "../../services/authz/scope.js";

/**
 * Reads and writes for {@link UploadGrant} (M60 T60.2).
 *
 * Every read here is by ID or by the sweep's own predicate. There is no "list
 * grants" — a grant is machinery, not a resource an operator browses, and a
 * listing would be a way to enumerate `storageKey`s, which are how objects are
 * fetched.
 */

export interface CreateUploadGrantInput {
  organizationId: string;
  uploadPolicyId: string;
  requestedById?: string | null;
  storageKey: string;
  /** The location the object is posted to (#158). */
  storageTarget: string;
  originalName: string;
  declaredMimeType: string;
  declaredSizeBytes: number;
  expiresAt: Date;
}

export function createUploadGrant(input: CreateUploadGrantInput): Promise<UploadGrant> {
  return prisma.uploadGrant.create({ data: input });
}

/**
 * One grant, narrowed to the caller's organisation.
 *
 * The narrowing is NOT optional and is not a defence in depth: confirm reads a
 * grant by an id the caller supplied, and an unnarrowed read would let an
 * operator in one tenant confirm another tenant's upload — creating an asset in
 * their own organisation from bytes somebody else paid to store (T60.4 AC 5).
 * `findFirst` rather than `findUnique` because a unique lookup cannot carry a
 * second predicate, and a lookup that ignored the predicate is exactly the bug.
 */
export function findUploadGrantById(
  id: string,
  orgScope: OrgScope,
  organizationId: string,
): Promise<
  (UploadGrant & { uploadPolicy: { storageTarget: string | null; isPrivate: boolean } }) | null
> {
  return prisma.uploadGrant.findFirst({
    // The target the grant's objects were written to (M60 T60.9). Included at
    // the lookup rather than fetched later because confirm needs a driver
    // BEFORE it needs the policy: its first act is a `headObject`, and a head
    // against the default bucket would report a perfectly good upload missing.
    include: { uploadPolicy: { select: { storageTarget: true, isPrivate: true } } },
    where: { id, ...whereForOrg(orgScope, organizationId) },
  });
}

/**
 * How many grants an actor has been issued since a moment (T60.3 AC 5).
 *
 * Counted from the GRANT ROWS rather than from a counter in Redis, because a
 * counter and the rows can disagree and the rows are what the bill is made of.
 * `requestedById` is null for a grant whose requester has since been erased,
 * and such a row is deliberately not counted against anybody.
 */
export function countGrantsForActorSince(actorId: string, since: Date): Promise<number> {
  return prisma.uploadGrant.count({
    where: { requestedById: actorId, createdAt: { gte: since } },
  });
}

/** The same question for a whole organisation — the ceiling a tenant shares. */
export function countGrantsForOrganizationSince(
  organizationId: string,
  since: Date,
): Promise<number> {
  return prisma.uploadGrant.count({
    // Through the helper rather than a bare `{ organizationId }`, so the one
    // narrowing every other read uses is the one this uses too — and so the
    // scope guard can see it.
    where: { ...whereForOrg("own_org", organizationId), createdAt: { gte: since } },
  });
}

export interface UpdateUploadGrantInput {
  status?: UploadGrantStatus;
  confirmedAt?: Date | null;
  assetId?: string | null;
}

export function updateUploadGrant(id: string, data: UpdateUploadGrantInput): Promise<UploadGrant> {
  return prisma.uploadGrant.update({ where: { id }, data });
}

/**
 * Move a grant out of `PENDING`, and say whether this call is the one that did.
 *
 * The `status: "PENDING"` in the predicate is what makes confirm idempotent
 * under concurrency: two confirms race, one row matches, and the loser gets
 * `count: 0` and knows to read the winner's answer rather than to write a
 * second asset. A read-then-write would let both pass the read.
 */
export async function claimPendingGrant(
  id: string,
  data: UpdateUploadGrantInput,
): Promise<boolean> {
  const { count } = await prisma.uploadGrant.updateMany({
    where: { id, status: "PENDING" },
    data,
  });
  return count === 1;
}

/**
 * The sweep's corpus: grants past their expiry that were never confirmed
 * (T60.5).
 *
 * ⚠️ **Derived from GRANTS, never from a bucket listing.** M42's transfer engine
 * writes export files under `exports/` that are deliberately not assets
 * (D42.5), so anything built on "objects with no asset row" would call those
 * orphans and delete them. `src/services/media/orphans.ts` is a different
 * instrument answering a different question — read D60.5 before widening
 * either.
 */
export function findSweepableGrants(
  cutoff: Date,
  take: number,
): Promise<
  (UploadGrant & { uploadPolicy: { storageTarget: string | null; isPrivate: boolean } })[]
> {
  return prisma.uploadGrant.findMany({
    // The policy's target, because the sweep must delete from the bucket the
    // object was written to (M60 T60.9). There is no asset to ask — the whole
    // definition of a sweepable grant is that one was never created.
    include: { uploadPolicy: { select: { storageTarget: true, isPrivate: true } } },
    where: { status: "PENDING", expiresAt: { lt: cutoff } },
    // Oldest first, so a run that is cut short always deals with the ones that
    // have been abandoned longest.
    orderBy: { expiresAt: "asc" },
    take,
  });
}

/**
 * Grants that were claimed and never finished (F-429): `CONFIRMED` with no
 * asset, claimed before the cutoff. A confirm that dies between claiming the
 * grant and writing the file leaves exactly this, and every later confirm
 * answers 410 while the bytes stay in the bucket.
 */
export function findStalledConfirmedGrants(
  cutoff: Date,
  take: number,
): Promise<
  (UploadGrant & { uploadPolicy: { storageTarget: string | null; isPrivate: boolean } })[]
> {
  return prisma.uploadGrant.findMany({
    include: { uploadPolicy: { select: { storageTarget: true, isPrivate: true } } },
    where: { status: "CONFIRMED", assetId: null, confirmedAt: { lt: cutoff } },
    orderBy: { confirmedAt: "asc" },
    take,
  });
}

/** Does any asset hold this storage key? (Not counting grants.) */
export async function assetHoldsStorageKey(storageKey: string): Promise<boolean> {
  return (await prisma.asset.findFirst({ where: { storageKey }, select: { id: true } })) !== null;
}

/**
 * Whether any live asset holds this exact storage key (T60.5 AC 3).
 *
 * The dangerous case, and the reason the sweep cannot delete bytes on the
 * strength of the grant alone: keys are content-addressed, so an abandoned
 * grant's key is the SAME key as a confirmed upload of identical bytes.
 * Deleting it would strip a live asset of its original for a record that did
 * nothing wrong.
 */
export async function storageKeyIsLive(storageKey: string): Promise<boolean> {
  const [asset, confirmed] = await Promise.all([
    // `findFirst`, not `findUnique`: since #739 a key may back several assets,
    // one per upload policy. The question here is only whether ANY of them is
    // alive, so the first is the whole answer.
    prisma.asset.findFirst({ where: { storageKey }, select: { id: true } }),
    // A CONFIRMED grant on the same key counts too: its asset may already have
    // been deleted, and the object then belongs to whatever the delete decided,
    // not to this sweep.
    prisma.uploadGrant.findFirst({
      where: { storageKey, status: "CONFIRMED" },
      select: { id: true },
    }),
  ]);
  return asset !== null || confirmed !== null;
}

/** A grant already confirmed for this key, so a re-confirm returns the same asset. */
export function findConfirmedGrantForKey(storageKey: string): Promise<UploadGrant | null> {
  return prisma.uploadGrant.findFirst({
    where: { storageKey, status: "CONFIRMED" },
  });
}

export type { UploadGrant, Prisma };
