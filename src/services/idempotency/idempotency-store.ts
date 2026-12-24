import { createHash, randomUUID } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";

/**
 * The store behind `Idempotency-Key` (M80 T80.8): one row per person and key,
 * holding what the request was and what it was answered.
 *
 * The plugin decides what a request is owed; this file is the three things it
 * asks the database: claim a key, finish it, give it back.
 */

/** The header a client names its attempt with. */
export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";
/** The header a stored answer is marked with. */
export const IDEMPOTENT_REPLAYED_HEADER = "idempotent-replayed";

export const IDEMPOTENCY_KEY_MIN_LENGTH = 16;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;

/**
 * How long a first attempt may run before its key can be taken over.
 *
 * A row with no answer is a handler still running, or a process that died
 * while one was. Nothing in the row tells the two apart, so time does: no
 * handler behind this plugin runs for a minute.
 */
export const IDEMPOTENCY_STALE_AFTER_MS = 60_000;

/** A stored answer, as the first attempt sent it. */
export interface StoredAnswer {
  readonly statusCode: number;
  readonly body: string | null;
}

/** What claiming a key found. */
export type Claim =
  /** Nobody held the key: this request runs the handler, and finishes the row. */
  | { readonly outcome: "claimed"; readonly recordId: string }
  /** The key was used for this same request, and answered. */
  | { readonly outcome: "answered"; readonly answer: StoredAnswer }
  /** The key was used for this same request, which is still running. */
  | { readonly outcome: "running" }
  /** The key was used for another request. */
  | { readonly outcome: "reused" };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((name) => [name, canonical(record[name])]),
    );
  }
  return value;
}

/** What makes two requests the same request. The order of a body's fields is not part of it. */
export interface RequestIdentity {
  readonly method: string;
  /** The registered pattern, not the URL as typed. */
  readonly route: string;
  readonly params: unknown;
  readonly body: unknown;
  /** The organisation the request acts in, when it names one. */
  readonly organizationId: string | null;
}

export function fingerprintOf(identity: RequestIdentity): string {
  const parts = [
    identity.method,
    identity.route,
    canonical(identity.params ?? null),
    canonical(identity.body ?? null),
    identity.organizationId,
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function answerOf(row: {
  statusCode: number | null;
  responseBody: string | null;
  sensitive: boolean;
}): StoredAnswer {
  const body =
    row.responseBody !== null && row.sensitive ? decryptSecret(row.responseBody) : row.responseBody;
  return { statusCode: row.statusCode ?? 200, body };
}

/**
 * Whose a record is: a person's, or a service client's (M81 T81.13). Exactly
 * one, which the type says here and a CHECK constraint holds in the table.
 */
export type IdempotencyOwner =
  | { readonly userId: string }
  | { readonly clientId: string }
  /** A guest, on a route that names one: a hash of what identifies them, never the thing. */
  | { readonly guestKeyHash: string };

/** The one row an owner's key names. A person, a client and a guest never share one. */
function ownedKey(owner: IdempotencyOwner, key: string) {
  if ("userId" in owner) return { userId_key: { userId: owner.userId, key } };
  if ("clientId" in owner) return { clientId_key: { clientId: owner.clientId, key } };
  return { guestKeyHash_key: { guestKeyHash: owner.guestKeyHash, key } };
}

/** The owner a guest's opaque identifier stands for: its SHA-256, so the row holds no credential. */
export function guestOwnerOf(identifier: string): IdempotencyOwner {
  return { guestKeyHash: createHash("sha256").update(identifier).digest("hex") };
}

/**
 * Claim `key` for this owner, or say what already holds it.
 *
 * The insert is the lock: of two requests arriving together, the unique index
 * lets one in. `skipDuplicates` rather than a caught violation, so the loser
 * is told by a count and no statement fails.
 */
export async function claimKey(input: {
  owner: IdempotencyOwner;
  key: string;
  requestHash: string;
  sensitive: boolean;
  now?: Date;
}): Promise<Claim> {
  const now = input.now ?? new Date();
  // Twice at most: the second pass is for a row that was there and went (its
  // first attempt ended in a 5xx between our insert and our read).
  for (let pass = 0; pass < 2; pass += 1) {
    const id = randomUUID();
    const created = await prisma.idempotencyRecord.createMany({
      data: [
        {
          id,
          ...input.owner,
          key: input.key,
          requestHash: input.requestHash,
          sensitive: input.sensitive,
          createdAt: now,
        },
      ],
      skipDuplicates: true,
    });
    if (created.count === 1) return { outcome: "claimed", recordId: id };

    const existing = await prisma.idempotencyRecord.findUnique({
      where: ownedKey(input.owner, input.key),
    });
    if (!existing) continue;
    if (existing.requestHash !== input.requestHash) return { outcome: "reused" };
    if (existing.completedAt) return { outcome: "answered", answer: answerOf(existing) };

    if (now.getTime() - existing.createdAt.getTime() < IDEMPOTENCY_STALE_AFTER_MS) {
      return { outcome: "running" };
    }
    // Abandoned. Take it over, conditionally on it being exactly the row that
    // was read: of two requests that both find it abandoned, one moves its clock.
    const taken = await prisma.idempotencyRecord.updateMany({
      where: { id: existing.id, completedAt: null, createdAt: existing.createdAt },
      data: { createdAt: now },
    });
    if (taken.count === 1) return { outcome: "claimed", recordId: existing.id };
    return { outcome: "running" };
  }
  return { outcome: "running" };
}

/** Read the answer of a key that was running, if it has one by now. */
export async function answerFor(
  owner: IdempotencyOwner,
  key: string,
): Promise<StoredAnswer | "gone" | null> {
  const row = await prisma.idempotencyRecord.findUnique({
    where: ownedKey(owner, key),
  });
  if (!row) return "gone";
  return row.completedAt ? answerOf(row) : null;
}

/** Store what the first attempt answered. From here on, a repeat is served this. */
export async function completeKey(input: {
  recordId: string;
  statusCode: number;
  body: string | null;
  sensitive: boolean;
}): Promise<void> {
  const stored = input.body !== null && input.sensitive ? encryptSecret(input.body) : input.body;
  await prisma.idempotencyRecord.updateMany({
    where: { id: input.recordId },
    data: { statusCode: input.statusCode, responseBody: stored, completedAt: new Date() },
  });
}

/** Give the key back: the attempt failed in a way the client may retry. */
export async function releaseKey(recordId: string): Promise<void> {
  await prisma.idempotencyRecord.deleteMany({ where: { id: recordId } });
}
