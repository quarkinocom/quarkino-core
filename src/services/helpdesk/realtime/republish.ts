import { logger } from "../../../lib/logger.js";
import {
  findUnpublishedMessages,
  markMessagePublished,
  type HelpdeskMessageRow,
} from "../../../repositories/helpdesk/message.repository.js";
import { publishMessage, type PublishOutcome } from "./publisher.js";

/**
 * Delivery of a message to the realtime layer, at least once (D-011 §5.6,
 * #182 C3): the append publishes after it commits, and what that publish did
 * not take is published again by the `helpdesk.republish` sweep.
 */

/** A row younger than this is the append's own to publish; the sweep leaves it. */
export const REPUBLISH_GRACE_MS = 5_000;
/** A row older than this is past the kinds' retention: marked, never published. */
export const REPUBLISH_GIVE_UP_MS = 24 * 60 * 60 * 1000;
/** Rows read per page of one sweep. */
const PAGE = 200;

/**
 * Publish one message and, unless the publish failed, stamp `publishedAt`.
 * A publisher that throws is a failed publish, never the caller's error: the
 * message is already committed, and the sweep takes it again.
 */
export async function publishAndMark(
  message: HelpdeskMessageRow,
  now: () => Date = () => new Date(),
): Promise<HelpdeskMessageRow> {
  let outcome: PublishOutcome;
  try {
    outcome = await publishMessage(message);
  } catch (error) {
    logger.warn(
      { messageId: message.id, error: (error as Error).message },
      "helpdesk publish threw; the republish sweep will take it again",
    );
    outcome = "failed";
  }
  if (outcome === "failed") return message;
  const at = await markMessagePublished(message.id, now());
  return at ? { ...message, publishedAt: at } : message;
}

export interface RepublishResult {
  /** Rows read. */
  seen: number;
  /** Rows published or skipped by the publisher, and stamped. */
  marked: number;
  /** Rows past {@link REPUBLISH_GIVE_UP_MS}, stamped without a publish. */
  abandoned: number;
  /** Rows the publisher failed again: left for the next run. */
  failed: number;
}

/**
 * One run of `helpdesk.republish`: every row with `published_at IS NULL` and
 * older than {@link REPUBLISH_GRACE_MS}, oldest first. Idempotent: a row is
 * stamped once (`markMessagePublished` writes only a null), and a client
 * de-duplicates what it is told twice by the message's id and `rev`.
 */
export async function runHelpdeskRepublish(now: Date = new Date()): Promise<RepublishResult> {
  const result: RepublishResult = { seen: 0, marked: 0, abandoned: 0, failed: 0 };
  const before = new Date(now.getTime() - REPUBLISH_GRACE_MS);
  const giveUpBefore = now.getTime() - REPUBLISH_GIVE_UP_MS;
  let after: { createdAt: Date; id: string } | undefined;
  for (;;) {
    const page = await findUnpublishedMessages(before, PAGE, after);
    for (const message of page) {
      result.seen += 1;
      if (message.createdAt.getTime() < giveUpBefore) {
        await markMessagePublished(message.id, now);
        result.abandoned += 1;
        continue;
      }
      const done = await publishAndMark(message, () => now);
      if (done.publishedAt) result.marked += 1;
      else result.failed += 1;
    }
    if (page.length < PAGE) break;
    const last = page[page.length - 1]!;
    after = { createdAt: last.createdAt, id: last.id };
  }
  if (result.seen > 0) logger.info({ ...result }, "helpdesk republish sweep");
  return result;
}
