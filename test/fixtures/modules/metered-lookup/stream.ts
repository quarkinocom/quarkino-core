import { logger } from "../../../../src/lib/logger.js";
import { limitsApi } from "../../../../src/modules/kernel/public/limits.js";
import {
  defineStreamKind,
  realtimeApi,
  SWITCHED_OFF,
} from "../../../../src/modules/kernel/public/realtime.js";
import { WALLET_HOLD_EXPIRED, walletApi } from "../../../../src/modules/wallet/public/index.js";
import { defineEventHandler } from "../../../../src/services/events/define.js";
import { lookupProvider } from "./providers.js";
import {
  beginLookupAttempt,
  completeLookup,
  findLookup,
  type LookupRow,
} from "./storage/repository.js";

/**
 * An answer that arrives in pieces (docs/building-a-project.md, step 10b).
 *
 * The request does three things and returns: it writes the row, sets aside the
 * most the answer can cost, and enqueues a job. The job produces the answer and
 * publishes it as it comes; the person's client reads the topic. So the answer
 * does not depend on the request that asked for it. A closed tab, a dropped
 * network and a deploy of the API all leave the job running, and the client
 * that comes back is handed what it missed.
 *
 * The money follows the job, not the request. The hold is captured for what
 * the answer did cost when the job ends, and given back when it fails. If the
 * job dies and nobody is left to do either, the wallet's sweep gives the hold
 * back and tells this module, which marks the row.
 */

/** The most pieces one answer may have. The price is the cost of an answer this long. */
export const STREAM_MAX_PIECES = 25;
/** How long a provider may take to produce the whole answer. */
export const STREAM_TIMEOUT_MS = 60_000;
/**
 * How long the hold may stay unresolved. Longer than every run of the job put
 * together: a capture needs the hold alive, and a sweep that gave it back
 * while the answer was still coming would make the answer free.
 */
export const STREAM_HOLD_MS = 5 * 60_000;

/**
 * One streamed answer at a time for a person: the name of their lock, and how
 * long it lasts each time it is taken or extended. One run of the job at its
 * longest, and time for the queue to hand the lookup to the next run.
 *
 * The lock keeps a second answer from starting. It is not what makes the money
 * right: that is the hold, which the wallet takes once by its idempotency key.
 * A lock that ran out while its job waited in a long queue lets a second
 * answer start, and each of the two is held for and paid for on its own.
 */
export const answeringLock = (userId: string): string => `metered_lookup:answering:${userId}`;
export const STREAM_LOCK_MS = STREAM_TIMEOUT_MS + 30_000;

/** The person may start another: this lookup has ended. Leaves a lock that is not its own. */
export async function releaseAnswering(lookup: {
  userId: string;
  lockToken: string | null;
}): Promise<void> {
  if (!lookup.lockToken) return;
  await limitsApi.resume(answeringLock(lookup.userId), lookup.lockToken).release();
}

const TEXT = { type: "string", maxLength: 4000 } as const;
const COST = {
  type: "object",
  required: ["costMinor", "currencyCode"],
  additionalProperties: false,
  properties: {
    costMinor: { type: "integer", minimum: 0 },
    currencyCode: { type: "string", maxLength: 3 },
  },
} as const;

/** The lookup a topic's id belongs to: `<lookup id>-a<attempt>`. */
const lookupIdOf = (topicId: string): string => topicId.replace(/-a\d+$/, "");

export const LOOKUP_ANSWER = defineStreamKind({
  key: "metered_lookup.answer",
  since: "2.0.0",
  contractTest: "test/fixtures/modules/metered-lookup/streamed-lookup.test.ts",
  description:
    "A streamed lookup's answer as it is produced: pieces of text, then how it ended and what it cost.",
  // The row's owner, asked per topic and asked again while the connection lasts.
  audience: {
    type: "authorize",
    authorize: async (subject, topicId) => {
      if (subject.userId === null) return false;
      const lookup = await findLookup(lookupIdOf(topicId));
      return lookup?.userId === subject.userId;
    },
  },
  events: {
    delta: {
      type: "object",
      required: ["text"],
      additionalProperties: false,
      properties: { text: TEXT },
    },
    done: COST,
    stopped: COST,
    failed: {
      type: "object",
      required: ["errorKey"],
      additionalProperties: false,
      properties: { errorKey: { type: "string", maxLength: 100 } },
    },
  },
  terminal: ["done", "stopped", "failed"],
  // An hour: long enough to come back to an answer, and the row has it after.
  retention: { maxEvents: 500, ttlSeconds: 3600 },
  slowConsumer: "disconnect",
  // Pieces that waited for a slow reader become one: the text is what matters.
  coalesce: {
    event: "delta",
    merge: (earlier, later) => ({
      text: (earlier as { text: string }).text + (later as { text: string }).text,
    }),
  },
});

/** The topic one run of the job writes. A retried job gets a topic of its own. */
export const answerTopic = (lookupId: string, attempt: number): string =>
  realtimeApi.topic(LOOKUP_ANSWER, `${lookupId}-a${attempt}`);

/** What an answer of `pieces` pieces costs: a share of the price, never more than it. */
export function costOf(priceMinor: number, pieces: number): number {
  const perPiece = Math.ceil(priceMinor / STREAM_MAX_PIECES);
  return Math.min(priceMinor, pieces * perPiece);
}

/** End a topic that may already have ended: the second to arrive changes nothing. */
async function endQuietly(topic: string, name: string, data: unknown): Promise<void> {
  await realtimeApi.publish(topic, { name, data }).catch(() => undefined);
}

export interface ProduceInput {
  lookupId: string;
  /** 1 for the first run, 2 for the queue's first retry. */
  attempt: number;
  /** No run follows this one: a failure here is the lookup's. */
  lastAttempt: boolean;
}

/**
 * Produce one lookup's answer. What the worker runs, and what a test calls.
 *
 * A run that throws before the last attempt leaves the row PENDING and the
 * hold in place, and the queue runs it again. The next run does **not** go on
 * where this one stopped. A reader may already hold the first half, and a
 * provider asked twice gives two different answers; so the run that failed
 * ends its topic, and the next writes the whole answer to a topic of its own.
 */
/**
 * The person's stop, out of the writer's signal. The writer's is also aborted
 * when real-time is switched off, and nobody asked then: the answer is paid for
 * and kept in the row, so it is produced to its end, and only its pieces go
 * unpublished.
 */
function stopByThePerson(writerStop: AbortSignal): AbortSignal {
  const stop = new AbortController();
  const follow = () => {
    if (writerStop.reason !== SWITCHED_OFF) stop.abort(writerStop.reason);
  };
  if (writerStop.aborted) follow();
  else writerStop.addEventListener("abort", follow, { once: true });
  return stop.signal;
}

export async function produceLookupAnswer(input: ProduceInput): Promise<void> {
  const lookup = await beginLookupAttempt(input.lookupId, input.attempt);
  // Ended already: stopped before it began, failed by the hold's expiry, or
  // finished by a run the queue did not hear from.
  if (!lookup) {
    const ended = await findLookup(input.lookupId);
    if (ended) await releaseAnswering(ended);
    return;
  }
  // The request took the person's lock; this run takes it over by its token
  // and makes it last for as long as a run may. `false` means it ran out while
  // the job waited, and may be another lookup's by now: this answer was started
  // and is held for, so it is produced all the same, and the lock is left alone.
  if (lookup.lockToken) {
    const kept = await limitsApi
      .resume(answeringLock(lookup.userId), lookup.lockToken)
      .extend(STREAM_LOCK_MS);
    if (!kept) logger.warn({ lookupId: lookup.id }, "a streamed lookup's lock had run out");
  }
  if (input.attempt > 1) {
    await endQuietly(answerTopic(lookup.id, input.attempt - 1), "failed", {
      errorKey: "metered_lookup.retrying",
    });
  }

  const topic = answerTopic(lookup.id, input.attempt);
  const writer = realtimeApi.writer(topic);
  const timedOut = AbortSignal.timeout(STREAM_TIMEOUT_MS);
  const personStop = stopByThePerson(writer.stopRequested);
  let answer = "";
  let pieces = 0;
  try {
    const provider = lookupProvider(lookup.providerKey);
    if (!provider?.stream) throw new Error(`provider "${lookup.providerKey}" cannot stream`);
    const signal = AbortSignal.any([personStop, timedOut]);
    for await (const piece of provider.stream(lookup.query, signal)) {
      if (signal.aborted) break;
      pieces += 1;
      answer += piece;
      // Awaited: a job that runs ahead of the log has nothing to resume from.
      await writer.write("delta", { text: piece });
      if (pieces >= STREAM_MAX_PIECES) break;
    }
    if (timedOut.aborted) throw new Error("the provider took too long");
  } catch (error) {
    logger.warn(
      { err: error, lookupId: lookup.id, attempt: input.attempt },
      "lookup stream failed",
    );
    if (!input.lastAttempt) {
      writer.dispose();
      throw error;
    }
    // Nobody will try again. The person pays nothing for an answer that failed.
    if (lookup.holdId) await walletApi.release(lookup.holdId);
    await completeLookup(lookup.id, { status: "FAILED", answer });
    await releaseAnswering(lookup);
    await writer
      .end("failed", { errorKey: "metered_lookup.provider_failed" })
      .catch(() => undefined);
    return;
  }

  // Stopped by the person, or run to its end: either way it is paid for as far
  // as it got. The money first, then the row, then the reader is told, so that
  // a client that reads the row on `done` finds it final.
  const stopped = personStop.aborted;
  const costMinor = costOf(lookup.priceMinor, pieces);
  if (lookup.holdId) {
    if (costMinor > 0) {
      await walletApi.capture(lookup.holdId, { amountMinor: costMinor });
    } else {
      await walletApi.release(lookup.holdId);
    }
  }
  await completeLookup(lookup.id, { status: stopped ? "STOPPED" : "DONE", answer, costMinor });
  // Before the reader is told: a client that starts the next on `done` is not refused.
  await releaseAnswering(lookup);
  await writer.end(stopped ? "stopped" : "done", {
    costMinor,
    currencyCode: lookup.currencyCode,
  });
}

/**
 * The backstop. A job that was killed and never retried leaves a hold nobody
 * resolves; the wallet's sweep gives it back and states the fact, and this
 * marks the row and ends the topic so that no reader waits for an answer that
 * is not coming.
 */
export const lookupHoldExpired = defineEventHandler(WALLET_HOLD_EXPIRED, {
  key: "metered_lookup.holdExpired",
  description: "Marks a streamed lookup failed when the hold it was paid from was given back.",
  handle: async (payload) => {
    if (payload.referenceType !== "metered_lookup" || !payload.referenceId) return;
    const lookup: LookupRow | null = await completeLookup(payload.referenceId, {
      status: "FAILED",
    });
    if (!lookup?.streamed) return;
    await releaseAnswering(lookup);
    await endQuietly(answerTopic(lookup.id, lookup.attempt), "failed", {
      errorKey: "metered_lookup.hold_expired",
    });
  },
});
