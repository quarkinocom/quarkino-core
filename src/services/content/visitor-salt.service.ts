import { createHmac, randomBytes } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";

/**
 * The rotating key an anonymous read is counted under (M44 T44.1a).
 *
 * ## Why this is not `hashAddress` from `security/ip-address.ts`
 *
 * That one is keyed with the instance's long-lived address key (#1277) and is meant to
 * be STABLE: an abuse block has to match the same address next week. This one
 * exists to stop being matchable. Sharing a key between "recognise this address
 * again" and "never recognise this reader again" would give the second the
 * first's lifetime, which is the whole property it is supposed to have.
 *
 * ## What the rotation buys, and what it costs
 *
 * Buys: yesterday's hashes cannot be correlated with today's, by us or by
 * anyone holding a dump. A salted SHA of an IPv4 address is otherwise
 * enumerable in seconds — four billion candidates is a few minutes of one CPU —
 * so a fixed salt would make the "anonymous" half reversible the moment it
 * leaked.
 *
 * Costs: deduplication cannot span a rotation, and neither can the
 * guest-to-account merge (T44.1d). Both are stated in
 * `docs/content-engagement.md` rather than left for an editor to discover when
 * a Monday's number looks odd.
 *
 * ## Why the salt is sealed
 *
 * A database dump alone must not hand over the key. It is stored through the
 * same secret box that seals provider credentials, and it is never returned by
 * any endpoint.
 */

/** Domain separation, so this HMAC can never be confused with the abuse-control one. */
const HASH_CONTEXT = "m44:visitor:v1";

/**
 * The advisory-lock key the mint serialises on.
 *
 * Without it, the FIRST read of a fresh instance is a race: several concurrent
 * readers all find no salt, all mint one, and the dedupe key space splits — the
 * same visitor is counted once per salt that happened to win a row. It looked
 * like a test artefact and it is not: it is exactly what a cold cache under
 * real traffic does. An advisory lock costs one round trip on the one call in
 * a month that actually mints.
 */
const SALT_MINT_LOCK = 4_400_101;

/**
 * How many salts are kept behind the active one.
 *
 * They answer one question — WHEN did rotation happen — and twelve is a year at
 * the default monthly cadence. Bounded by COUNT rather than by a clock, because
 * a scheduled delete-by-date would remove the ACTIVE salt on any instance whose
 * rotation window is longer than the purge window, silently resetting every
 * dedupe key mid-day.
 */
export const VISITOR_SALT_HISTORY = 12;

/** The active salt, and when it started. */
export interface ActiveSalt {
  readonly id: string;
  readonly secret: string;
  readonly createdAt: Date;
}

/**
 * Newest first, with the id as tiebreaker.
 *
 * Two rows can share a millisecond, and "whichever the database felt like" is
 * not an acceptable answer to "which salt are we hashing under" — two readers
 * disagreeing about that count the same visitor twice.
 */
const NEWEST_FIRST = [{ createdAt: "desc" as const }, { id: "desc" as const }];

/**
 * The salt in force, minting one if the instance has none.
 *
 * Generate-if-absent, following `ensureDbSecret`: a fresh white-label instance
 * provisions its own without a human step, and two instances never share one.
 */
export async function activeVisitorSalt(): Promise<ActiveSalt> {
  const latest = await prisma.visitorSalt.findFirst({ orderBy: NEWEST_FIRST });
  if (latest) {
    return { id: latest.id, secret: decryptSecret(latest.secret), createdAt: latest.createdAt };
  }
  return withMintLock(async (tx) => {
    // Re-read INSIDE the lock. Whoever waited here has probably just been
    // handed the salt the winner minted, and minting a second would be the
    // bug the lock exists to prevent.
    const existing = await tx.visitorSalt.findFirst({ orderBy: NEWEST_FIRST });
    if (existing) {
      return {
        id: existing.id,
        secret: decryptSecret(existing.secret),
        createdAt: existing.createdAt,
      };
    }
    return insertSalt(tx);
  });
}

/**
 * Put a new salt in force, unconditionally.
 *
 * Everything hashed from now on is unlinkable to what came before. Callers that
 * want "rotate only if due" want {@link rotateVisitorSaltIfDue}.
 */
export async function mintVisitorSalt(): Promise<ActiveSalt> {
  return withMintLock(insertSalt);
}

/**
 * Rotate if the active salt has outlived `rotationDays`; otherwise leave it.
 *
 * The age check happens INSIDE the lock as well as outside it. Outside is the
 * cheap path that does nothing on the overwhelming majority of sweeps; inside
 * is what makes two sweeps that both decided to rotate produce one rotation
 * rather than two.
 */
export async function rotateVisitorSaltIfDue(
  rotationDays: number,
  now: Date = new Date(),
): Promise<{ rotated: boolean; salt: ActiveSalt }> {
  const ttlMs = rotationDays * 24 * 60 * 60 * 1000;
  const salt = await activeVisitorSalt();
  if (now.getTime() - salt.createdAt.getTime() < ttlMs) return { rotated: false, salt };

  return withMintLock(async (tx) => {
    const current = await tx.visitorSalt.findFirstOrThrow({ orderBy: NEWEST_FIRST });
    if (now.getTime() - current.createdAt.getTime() < ttlMs) {
      return {
        rotated: false,
        salt: {
          id: current.id,
          secret: decryptSecret(current.secret),
          createdAt: current.createdAt,
        },
      };
    }
    return { rotated: true, salt: await insertSalt(tx) };
  });
}

/**
 * The anonymous dedupe key for one address under one salt.
 *
 * The address is passed in already normalised by the caller's transport layer;
 * it is hashed here and NOWHERE stored. The salt is an argument rather than
 * read inside, so a caller counting a page of visits takes it once and so every
 * call site is visibly keyed.
 */
export function visitorHash(address: string, salt: string): string {
  return createHmac("sha256", salt).update(`${HASH_CONTEXT}:${address}`).digest("hex");
}

/** The Prisma surface the mint needs — satisfied by the client and by a transaction. */
type SaltClient = Pick<Prisma.TransactionClient, "visitorSalt">;

async function insertSalt(client: SaltClient): Promise<ActiveSalt> {
  const plain = randomBytes(32).toString("base64url");
  const row = await client.visitorSalt.create({ data: { secret: encryptSecret(plain) } });
  await pruneOldVisitorSalts(client);
  return { id: row.id, secret: plain, createdAt: row.createdAt };
}

/** Drop everything past {@link VISITOR_SALT_HISTORY}. Runs inside the mint's lock. */
export async function pruneOldVisitorSalts(client: SaltClient = prisma): Promise<number> {
  const keep = await client.visitorSalt.findMany({
    orderBy: NEWEST_FIRST,
    take: VISITOR_SALT_HISTORY,
    select: { id: true },
  });
  const { count } = await client.visitorSalt.deleteMany({
    where: { id: { notIn: keep.map((row) => row.id) } },
  });
  return count;
}

/** Run `work` holding the transaction-scoped advisory lock, which releases on commit. */
async function withMintLock<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SALT_MINT_LOCK})`;
    return work(tx);
  });
}
