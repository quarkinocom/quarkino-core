import { logger } from "../../../../src/lib/logger.js";
import { walletApi } from "../../../../src/modules/wallet/public/index.js";
import { notify } from "../../../../src/services/notifications/notify.js";
import { findUserById } from "../../../../src/repositories/user/user.repository.js";
import {
  AppError,
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
} from "../../../../src/utils/app-error.js";
import { limitsApi, tooManyRequests } from "../../../../src/modules/kernel/public/limits.js";
import { realtimeApi } from "../../../../src/modules/kernel/public/realtime.js";
import { enqueueStreamedLookup, PURGE_JOB } from "./queue.js";
import { STREAM_HOLD_MS, STREAM_LOCK_MS, answerTopic, answeringLock } from "./stream.js";
import {
  cursorPage,
  resolveCursor,
  type CursorPage,
  type CursorRequest,
} from "../../../../src/utils/cursor.js";
import { recordAudit } from "../../../../src/services/audit/audit.service.js";
import { LOOKUPS_PURGED, LOOKUP_AUDIT_TARGET } from "./audit.js";
import { LOOKUP_COMPLETED } from "./events.js";
import { LOOKUP_FEE_KIND } from "./kinds.js";
import { lookupProvider } from "./providers.js";
import { readLookupPricing } from "./settings.js";
import {
  attachLookupHold,
  completeLookup,
  findLookup,
  insertLookup,
  listLookups,
  purgeLookupsBefore,
  type LookupRow,
} from "./storage/repository.js";

/**
 * A lookup that costs something.
 *
 * The order of things is the whole design. The lookup's own row is written
 * first, so there is a record to charge for. Then `withCharge` sets the price
 * aside, the provider is asked, and the money is taken only if it answered. A
 * provider that fails, or takes too long, costs the caller nothing: the hold
 * is given back and the row says FAILED.
 */

/** How long a provider may take. After it the hold is released and the caller is told. */
export const LOOKUP_TIMEOUT_MS = 15_000;

/** The name of the two lists, in a cursor: a cursor cut for one is refused by the other. */
const MY_LIST = "metered_lookup.mine";
const ADMIN_LIST = "metered_lookup.all";

export function toLookupDto(row: LookupRow) {
  return {
    id: row.id,
    query: row.query,
    status: row.status,
    priceMinor: row.priceMinor,
    currencyCode: row.currencyCode,
    answer: row.answer,
    // What it did cost, once it ended: the price for a lookup answered at once,
    // and no more than the price for one that was streamed.
    costMinor: row.costMinor,
    // Where a streamed answer is read while it is being produced. Null once it
    // ended: the answer is here, and the stream's log does not outlive the hour.
    stream:
      row.streamed && row.status === "PENDING" ? { topic: answerTopic(row.id, row.attempt) } : null,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

export type LookupDto = ReturnType<typeof toLookupDto>;

export async function runLookup(userId: string, query: string): Promise<LookupDto> {
  const pricing = await readLookupPricing();
  const provider = lookupProvider(pricing.providerKey);
  if (!provider) {
    // Nothing was written and nothing was held: there is nobody to ask.
    throw new ServiceUnavailableError({ messageKey: "metered_lookup.provider_missing" });
  }

  const lookup = await insertLookup({ userId, query, ...pricing });
  const ask = () => provider.find(query);

  let answer: string;
  try {
    answer =
      pricing.priceMinor === 0
        ? await ask()
        : await walletApi.withCharge(
            {
              owner: { userId },
              currencyCode: pricing.currencyCode,
              amountMinor: pricing.priceMinor,
              kind: LOOKUP_FEE_KIND.key,
              // The module's own record, so its entries can be found from it.
              reference: { type: "metered_lookup", id: lookup.id },
              // Begins with the module's name: keys are unique across the ledger.
              idempotencyKey: `metered_lookup:${lookup.id}`,
            },
            ask,
            { timeoutMs: LOOKUP_TIMEOUT_MS },
          );
  } catch (error) {
    await completeLookup(lookup.id, { status: "FAILED" });
    // The wallet's own refusals (no funds, a frozen wallet, no wallet) are the
    // caller's to read as they are. Anything else is the provider's, and the
    // caller is told what matters to them: it failed, and they were not charged.
    if (error instanceof AppError) throw error;
    logger.warn({ err: error, lookupId: lookup.id }, "lookup provider failed");
    throw new ServiceUnavailableError({ messageKey: "metered_lookup.provider_failed" });
  }

  const done = (await completeLookup(lookup.id, { status: "DONE", answer })) ?? lookup;
  await tellThePerson(done);
  return toLookupDto(done);
}

/**
 * Start a lookup whose answer arrives in pieces (step 10b).
 *
 * The row first, so there is a record to pay for; then the most the answer can
 * cost is set aside; then the job is enqueued, and the request is over. What
 * the answer did cost is taken by the job when it ends.
 *
 * Two limits come before the row is written, both the kernel's (step 4,
 * `limitsApi`). A count: no more than `STARTS_PER_MINUTE` starts a minute for
 * one person, refused or not. And a lock: one answer at a time, so a person
 * with one balance does not start ten answers that each hold the price. The
 * request takes the lock and the job gives it up, by the token kept on the row.
 */
export const STARTS_PER_MINUTE = 15;

export async function startStreamedLookup(userId: string, query: string) {
  const pricing = await readLookupPricing();
  const provider = lookupProvider(pricing.providerKey);
  if (!provider) {
    throw new ServiceUnavailableError({ messageKey: "metered_lookup.provider_missing" });
  }
  if (!provider.stream) {
    // The operator chose a provider that answers at once. Nothing was written.
    throw new ServiceUnavailableError({ messageKey: "metered_lookup.provider_cannot_stream" });
  }

  const starts = await limitsApi.hit(`metered_lookup:starts:${userId}`, {
    limit: STARTS_PER_MINUTE,
    windowSeconds: 60,
  });
  if (!starts.allowed) throw tooManyRequests(starts, "metered_lookup.too_many");

  // `acquire`, not `withLock`: the answer is produced after this request is
  // over. Null is somebody holding it, which here is this person's own answer.
  const lock = await limitsApi.acquire(answeringLock(userId), { ttlMs: STREAM_LOCK_MS });
  if (!lock) throw new ConflictError({ messageKey: "metered_lookup.already_answering" });

  let lookup: LookupRow;
  try {
    lookup = await insertLookup({
      userId,
      query,
      ...pricing,
      streamed: true,
      lockToken: lock.token,
    });
  } catch (error) {
    await lock.release();
    throw error;
  }
  let holdId: string | null = null;
  try {
    if (pricing.priceMinor > 0) {
      const { hold } = await walletApi.hold(
        {
          owner: { userId },
          currencyCode: pricing.currencyCode,
          amountMinor: pricing.priceMinor,
          kind: LOOKUP_FEE_KIND.key,
          reference: { type: "metered_lookup", id: lookup.id },
          idempotencyKey: `metered_lookup:${lookup.id}`,
        },
        // Outlives the job: a capture needs the hold alive.
        { expiresInMs: STREAM_HOLD_MS },
      );
      holdId = hold.id;
      await attachLookupHold(lookup.id, hold.id);
    }
    await enqueueStreamedLookup(lookup.id);
  } catch (error) {
    // No job will ever run for it: give back what was set aside, and say so.
    if (holdId) await walletApi.release(holdId).catch(() => undefined);
    await completeLookup(lookup.id, { status: "FAILED" });
    await lock.release();
    if (error instanceof AppError) throw error;
    logger.warn({ err: error, lookupId: lookup.id }, "a streamed lookup could not be started");
    throw new ServiceUnavailableError({ messageKey: "metered_lookup.provider_failed" });
  }
  const started = { ...lookup, holdId };
  return {
    lookup: toLookupDto(started),
    // Read from the start: nothing was published before the row existed.
    stream: { topic: answerTopic(lookup.id, lookup.attempt), cursor: ":0" },
  };
}

/** One of the person's own lookups. Another person's is not found, as one that never was. */
export async function getMyLookup(userId: string, id: string): Promise<LookupDto> {
  const lookup = await findLookup(id);
  if (!lookup || lookup.userId !== userId) {
    throw new NotFoundError({ messageKey: "metered_lookup.not_found" });
  }
  return toLookupDto(lookup);
}

/**
 * Ask the job producing an answer to stop. A request, not an interruption: the
 * job reads it between two pieces, takes the cost of what it produced, and ends
 * the topic with `stopped`. The answer here is the lookup as it is now, which
 * is usually still PENDING.
 */
export async function stopMyLookup(userId: string, id: string): Promise<LookupDto> {
  const lookup = await findLookup(id);
  if (!lookup || lookup.userId !== userId) {
    throw new NotFoundError({ messageKey: "metered_lookup.not_found" });
  }
  if (!lookup.streamed || lookup.status !== "PENDING") {
    throw new ConflictError({ messageKey: "metered_lookup.not_running" });
  }
  await realtimeApi.requestStop(answerTopic(lookup.id, lookup.attempt), "the person asked");
  return toLookupDto(lookup);
}

/** `notify` never throws into its caller, so a slow channel cannot fail a paid lookup. */
async function tellThePerson(lookup: LookupRow): Promise<void> {
  const user = await findUserById(lookup.userId);
  if (!user?.email) return;
  await notify(
    LOOKUP_COMPLETED.key,
    { query: lookup.query, answer: lookup.answer ?? "" },
    // One lookup tells once, however often this is reached for it.
    { user: user.email, dedupeKey: `metered-lookup:${lookup.id}` },
  );
}

export async function listMyLookups(
  userId: string,
  request: CursorRequest,
): Promise<CursorPage<LookupDto>> {
  const resolved = resolveCursor(MY_LIST, request);
  const rows = await listLookups({ userId, after: resolved.after, take: resolved.take });
  const page = cursorPage(MY_LIST, rows, resolved, (row) => ({ key: row.createdAt, id: row.id }));
  return { ...page, items: page.items.map(toLookupDto) };
}

export async function listAllLookups(request: CursorRequest) {
  const resolved = resolveCursor(ADMIN_LIST, request);
  const rows = await listLookups({ after: resolved.after, take: resolved.take });
  const page = cursorPage(ADMIN_LIST, rows, resolved, (row) => ({
    key: row.createdAt,
    id: row.id,
  }));
  return {
    ...page,
    items: page.items.map((row) => ({ ...toLookupDto(row), userId: row.userId })),
  };
}

/** How long a lookup is kept. A record of a paid call, not an archive. */
export const LOOKUP_RETENTION_DAYS = 90;

export async function purgeOldLookups(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - LOOKUP_RETENTION_DAYS * 86_400_000);
  const purged = await purgeLookupsBefore(cutoff);
  // Recorded under the action the module declared (`audit.ts`). No actor: a
  // schedule did it. Counts and a date only, never what anybody asked. The
  // subject is the job, as the core's retention purges name theirs: an audit
  // row names what it is about (#947), and a project's copy is held to it.
  if (purged > 0) {
    await recordAudit(
      {
        action: LOOKUPS_PURGED.key,
        targetType: LOOKUP_AUDIT_TARGET,
        targetId: PURGE_JOB,
        metadata: { purged, before: cutoff.toISOString() },
      },
      logger,
    );
  }
  return purged;
}
