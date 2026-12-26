import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { encodeUrlNonAscii } from "../../utils/http-encoding.js";
import { canonicalPathOf } from "./canonical-url.js";
import { withComposedPaths } from "./composed-address.js";
import {
  appendUtmParams,
  bucketFor,
  CAMPAIGN_NONE,
  MAX_CAMPAIGNS_PER_LINK_DAY,
  normaliseCampaign,
  readUtmParams,
} from "./short-link-campaign.js";

/**
 * Following a short link, and counting it without becoming a tracker
 * (M47 T47.2b).
 *
 * ## What is NOT recorded, and why it is a design decision rather than an
 * omission
 *
 * The precedent stores one row per click carrying `ip`, `os`, `browser` and
 * `user_agent` — and its `rates` table stores the same four fields for a
 * different feature, which makes it a habit rather than a slip. Nothing of the
 * sort happens here: this function is not given the request, so there is no
 * address or user agent in scope to store even by accident. Measurement is a
 * lifetime total and a per-DAY bucket, and `short-links.test.ts` asserts the
 * absence against a request carrying all four rather than trusting the intent.
 *
 * "We might want per-click detail later" is exactly how the PII table gets
 * built. If it is ever wanted it is a separate decision with a consent question
 * attached, and it does not arrive as a quiet column.
 *
 * ## M65 T65.3 widened this by exactly one thing, and named the bound
 *
 * The resolver is now also given the request's QUERY STRING, so a campaign can
 * be attributed (#499). That is a real widening of what is in scope, so it is
 * bounded where it can be read rather than where it is used: `readUtmParams`
 * takes the five `utm_*` keys and nothing else, and only `utm_campaign` is
 * stored. A query string carries what the person who BUILT the link wrote, not
 * a fact about the person who followed it — which is the whole difference
 * between attribution and tracking.
 *
 * The address and the user agent are still not in scope, and
 * `short-links.test.ts` still asserts their absence against a request carrying
 * all four.
 *
 * ## The count never blocks the redirect
 *
 * The visitor is waiting. Counting is buffered per day and flushed in batches,
 * the same shape as the redirect hit counter — and for the same reason: a
 * synchronous write per click puts a row lock in front of the one link that is
 * actually working.
 */

export interface ResolvedShortLink {
  target: string;
  /** 302, always — see below. */
  statusCode: 302;
}

/**
 * A short link is ALWAYS a 302.
 *
 * A 301 is cached by the browser, which would make an expiry unenforceable and
 * a disable arrive too late: the visitor never asks us again, so "this link is
 * no longer valid" could not be said. It also means the click count would stop
 * counting after the first visit from each browser, which quietly makes the
 * measurement wrong in the direction nobody checks.
 */
const SHORT_LINK_STATUS = 302 as const;

/**
 * Resolve a key to a destination, or `null` when it must not resolve.
 *
 * `query` is the request's parsed query string, and it is OPTIONAL: every
 * caller that has no campaign to attribute — a test, a future internal caller —
 * passes nothing and gets exactly the M47 behaviour.
 */
export async function resolveShortLink(
  key: string,
  query?: unknown,
): Promise<ResolvedShortLink | null> {
  if (!key) return null;

  const link = await prisma.shortLink.findUnique({
    where: { key },
    select: {
      id: true,
      enabled: true,
      expiresAt: true,
      targetType: true,
      targetUrl: true,
      targetEntry: {
        select: {
          id: true,
          slug: true,
          path: true,
          contentTypeId: true,
          seo: true,
          status: true,
          deletedAt: true,
        },
      },
    },
  });

  // Every "no" is the same "no". A disabled link, an expired one, a deleted
  // target and a key that never existed are indistinguishable to the caller,
  // because telling them apart is how a key space gets enumerated.
  if (!link || !link.enabled) return null;
  if (link.expiresAt && link.expiresAt.getTime() <= Date.now()) return null;

  const target = await destinationOf(link);
  if (!target) return null;

  // D65.6a: stored for our counting AND appended so the storefront's own
  // analytics sees it — except where the destination already carries the
  // parameter, in which case its value stands.
  const utm = readUtmParams(query);
  countClick(link.id, normaliseCampaign(utm.utm_campaign));
  // Percent-encoded where a header cannot carry the raw characters (F-411): a
  // link to a Persian slug is a 302, not an error from Node.
  return {
    target: encodeUrlNonAscii(appendUtmParams(target, utm)),
    statusCode: SHORT_LINK_STATUS,
  };
}

/** Where the link points, resolved fresh so a renamed entry still works. */
async function destinationOf(link: {
  targetType: string;
  targetUrl: string | null;
  targetEntry: {
    id: string;
    slug: string;
    path: string;
    contentTypeId: string;
    seo: Prisma.JsonValue;
    status: string;
    deletedAt: Date | null;
  } | null;
}): Promise<string | null> {
  if (link.targetType === "URL") return link.targetUrl;
  // The entry was deleted (the foreign key is SET NULL), or is no longer
  // published. Either way the link stops resolving rather than 500ing on a
  // missing row — T47.2a AC6.
  //
  // 🔒 This check is also what keeps #1102 a bound rather than a leak.
  // Unpublishing an entry does not touch the short links in front of it, so a
  // short key can outlive its entry's publication; the `null` here is the same
  // `null` as an unknown key, so the key tells a guesser nothing while the
  // entry is a draft. Letting a non-PUBLISHED entry through turns that into a
  // short, enumerable key on unpublished content — `short-links.test.ts` pins it.
  //
  // …and not in the trash (F-424): trashing keeps the status, so a trashed page
  // went on resolving.
  if (!link.targetEntry || link.targetEntry.status !== "PUBLISHED" || link.targetEntry.deletedAt) {
    return null;
  }
  // The address the canonical and the sitemap state (F-419, #264): a page below
  // another is at `/hub/piece`, and its short path is only a redirect to that.
  const [entry] = await withComposedPaths([link.targetEntry]);
  return canonicalPathOf(entry!);
}

// --- Counting, off the request path ----------------------------------------

/**
 * `linkId` → `day\u0000campaign` → count, pending a flush.
 *
 * The bucket key joins the two dimensions with a NUL, which no campaign can
 * contain — `normaliseCampaign` reduces a campaign to a slug charset — so the
 * split back into a day and a campaign cannot be ambiguous.
 */
const pending = new Map<string, Map<string, number>>();

/** The separator, and the reason it is this character rather than a `:`. */
const BUCKET_SEPARATOR = "\u0000";

/** Force a flush once this many links are waiting. */
const FLUSH_AT_ENTRIES = 100;

/** How often the buffer is written out. */
export const CLICK_FLUSH_INTERVAL_MS = 30_000;

/** Midnight UTC of today, as the `YYYY-MM-DD` the day column stores. */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function countClick(linkId: string, campaign: string): void {
  const bucket = `${todayUtc()}${BUCKET_SEPARATOR}${campaign}`;
  const byBucket = pending.get(linkId) ?? new Map<string, number>();
  byBucket.set(bucket, (byBucket.get(bucket) ?? 0) + 1);
  pending.set(linkId, byBucket);
  if (pending.size >= FLUSH_AT_ENTRIES) {
    void flushShortLinkClicks().catch(() => {
      // A counter that cannot be written must never break a link.
    });
  }
}

/**
 * Write the buffered counts.
 *
 * The per-day row is an UPSERT on `(shortLinkId, day, campaign)`, so two
 * instances flushing at the same moment add to the same row rather than racing
 * to create two — which is what the unique index in the migration is for.
 *
 * 🔴 The cardinality cap is applied HERE, against what the database already
 * holds, and not in the buffer above. The buffer is one process's memory: a cap
 * enforced there resets on every deploy and is per-instance, so a campaign
 * parameter varied per click would still grow the table without limit. The
 * stored dimension is the thing being bounded, so the stored dimension is what
 * the cap is measured against.
 */
export function flushShortLinkClicks(): Promise<number> {
  // One flush at a time. The timer's flush empties the buffer before it has
  // written a row, so a second caller that found the buffer empty used to
  // return while those rows were still on their way: the flush at shutdown
  // could finish before the counts it was waiting for were stored.
  const run = flushing.then(writeShortLinkClicks, writeShortLinkClicks);
  flushing = run.catch(() => 0);
  return run;
}

let flushing: Promise<number> = Promise.resolve(0);

async function writeShortLinkClicks(): Promise<number> {
  if (pending.size === 0) return 0;
  const batch = [...pending.entries()];
  pending.clear();

  let written = 0;
  for (const [linkId, byBucket] of batch) {
    // One read per (link, day) rather than per bucket, and only for the days
    // this flush actually touches.
    const known = new Map<string, Set<string>>();

    for (const [bucket, count] of byBucket) {
      const separator = bucket.indexOf(BUCKET_SEPARATOR);
      const day = bucket.slice(0, separator);
      const wanted = bucket.slice(separator + 1);

      try {
        if (!known.has(day)) known.set(day, await campaignsOn(linkId, new Date(day)));
        const campaign = bucketFor(wanted, known.get(day)!);
        // A campaign that has just been accepted counts towards the cap for the
        // rest of THIS flush too, or a burst of new values in one batch would
        // all be measured against the same stale set and every one of them
        // would fit.
        known.get(day)!.add(campaign);

        await prisma.$transaction([
          prisma.shortLink.update({
            where: { id: linkId },
            data: { clickCount: { increment: count } },
          }),
          prisma.shortLinkClickDay.upsert({
            where: {
              shortLinkId_day_campaign: { shortLinkId: linkId, day: new Date(day), campaign },
            },
            create: { shortLinkId: linkId, day: new Date(day), campaign, count },
            update: { count: { increment: count } },
          }),
        ]);
        written += 1;
      } catch {
        // The link was deleted between the click and the flush. Its count has
        // nowhere to go, which is the correct outcome.
      }
    }
  }
  return written;
}

/**
 * Which campaigns this link already has for a day.
 *
 * Bounded by the cap plus two, because that is all the decision needs: the two
 * declared buckets do not consume a slot, and beyond the cap the answer is the
 * same however many there are. An unbounded read here would be the same defect
 * the cap exists to prevent, one layer up.
 */
async function campaignsOn(linkId: string, day: Date): Promise<Set<string>> {
  const rows = await prisma.shortLinkClickDay.findMany({
    where: { shortLinkId: linkId, day },
    select: { campaign: true },
    take: MAX_CAMPAIGNS_PER_LINK_DAY + 2,
  });
  return new Set(rows.map((row) => row.campaign));
}

/**
 * Start the periodic flush, and return the way to stop it.
 *
 * In the API process for the reason the redirect flusher is: the buffer is this
 * process's own memory. Unref'd so it can never hold a shutdown open.
 */
export function startShortLinkClickFlusher(): () => Promise<void> {
  const timer = setInterval(() => {
    void flushShortLinkClicks().catch(() => {});
  }, CLICK_FLUSH_INTERVAL_MS);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await flushShortLinkClicks().catch(() => 0);
  };
}

/** Test seam: how many clicks are waiting to be written. */
export function pendingShortLinkClicks(): number {
  let total = 0;
  for (const byDay of pending.values()) for (const n of byDay.values()) total += n;
  return total;
}

/** Test seam: drop what is buffered without writing it. */
export function clearPendingShortLinkClicks(): void {
  pending.clear();
}

/** Log once at startup what this deliberately does not collect. */
export function logShortLinkPrivacyPosture(): void {
  logger.debug(
    {
      collects: ["total", "per-day count", "per-campaign count"],
      neverCollects: ["ip", "user agent", "browser", "os"],
      campaignCap: MAX_CAMPAIGNS_PER_LINK_DAY,
      noCampaignBucket: CAMPAIGN_NONE,
    },
    "short-link measurement is aggregate only",
  );
}
