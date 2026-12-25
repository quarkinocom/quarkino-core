import {
  backstopDue,
  backstopUnnoticed,
  closedConversationIds,
  deleteConversationsWithFiles,
  stampBackstopNotice,
  type BackstopRow,
  type PurgeRule,
} from "../../../repositories/helpdesk/lifecycle.repository.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";
import { notify } from "../../notifications/notify.js";
import { purgeCutoff, purgeJobs, runPurgeJob, windowDaysFor } from "../../retention/registry.js";
import { organizationById } from "../../settings/setting-resolution.js";
import { removeHelpdeskFiles } from "./files.js";
import { GUEST_BACKSTOP_NOTICE_EVENT } from "./events.js";

/**
 * How long the helpdesk keeps a conversation (#182 C12, D-011 §4.8).
 *
 * - **Closed:** a conversation goes once its `closedAt` is older than
 *   `helpdesk_retention_days` (730, floor 30): the registry's purge
 *   `helpdesk_conversations`, whose predicate stays the registry's
 *   (`purgeWhere`, which the dry-run counts) and whose executor is
 *   {@link purgeClosedConversations}, so its files go with it whoever runs it:
 *   the kernel's sweep, an operator's "purge now", or the helpdesk's nightly job.
 * - **The guest backstop:** an OPEN conversation of a guest (no account) would
 *   otherwise be kept for ever, since an open conversation has no `closedAt`.
 *   It goes once its last public message is older than the same window, and
 *   only after the organisation's operators were told,
 *   {@link BACKSTOP_NOTICE_DAYS} days before, how many will go and when. Any
 *   public message, the requester's or an agent's, restarts its clock (and owes
 *   a new notice); only closing it moves it to the closed clock. An answer is
 *   not enough: a ticket answered and never closed would keep a guest's data
 *   indefinitely. A conversation that names an account is never the backstop's.
 */

/** The registry's purge of closed conversations. */
export const HELPDESK_PURGE_KEY = "helpdesk_conversations";

/** How long before the backstop purges that the operators are told. */
export const BACKSTOP_NOTICE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 200;

/** Delete what the rule still takes, batch by batch; the files after each batch's commit. */
async function purgeBatches(
  next: () => Promise<string[]>,
  rule: PurgeRule,
  reason: string,
): Promise<BackstopRow[]> {
  const deleted: BackstopRow[] = [];
  for (;;) {
    const ids = await next();
    if (ids.length === 0) break;
    const batch = await deleteConversationsWithFiles(ids, rule);
    deleted.push(...batch.deleted);
    await removeHelpdeskFiles(batch.assetIds, reason, "purge");
    // A batch the transaction spared entirely is not read again: the rule
    // that spared it is the one the next read applies.
    if (ids.length < BATCH || batch.deleted.length === 0) break;
  }
  return deleted;
}

/**
 * The executor of the registry's `helpdesk_conversations` purge: exactly the
 * conversations `closedAt < cutoff`, with their files. Answers how many went.
 */
export async function purgeClosedConversations(cutoff: Date): Promise<number> {
  const deleted = await purgeBatches(
    () => closedConversationIds(cutoff, BATCH),
    { kind: "closed", cutoff },
    "helpdesk: a closed conversation's retention window ended",
  );
  return deleted.length;
}

export interface BackstopResult {
  windowDays: number;
  /** The open guest conversations purged, by organisation. */
  purged: Record<string, number>;
  /** The conversations newly noticed, by organisation. */
  noticed: Record<string, number>;
}

const countByOrganization = (rows: readonly BackstopRow[]) =>
  rows.reduce<Record<string, number>>((counts, row) => {
    counts[row.organizationId] = (counts[row.organizationId] ?? 0) + 1;
    return counts;
  }, {});

/**
 * One run of the guest backstop: purge what was noticed long enough ago and is
 * still due, then notice what will be due within {@link BACKSTOP_NOTICE_DAYS}.
 * Both are idempotent, so a missed run only delays: a conversation is never
 * purged without a notice at least that old, given after its last message.
 */
export async function runGuestBackstop(now: Date = new Date()): Promise<BackstopResult> {
  const job = purgeJobs().find((entry) => entry.key === HELPDESK_PURGE_KEY);
  if (!job) throw new Error(`The purge job "${HELPDESK_PURGE_KEY}" is not registered.`);
  const windowDays = await windowDaysFor(job);
  const cutoff = purgeCutoff(windowDays, now);
  const noticedBefore = new Date(now.getTime() - BACKSTOP_NOTICE_DAYS * DAY_MS);

  const purgedRows = await purgeBatches(
    async () => (await backstopDue(cutoff, noticedBefore, BATCH)).map((row) => row.id),
    { kind: "backstop", cutoff, noticedBefore },
    "helpdesk: an open guest conversation's retention window ended",
  );
  const purged = countByOrganization(purgedRows);
  for (const [organizationId, deleted] of Object.entries(purged)) {
    await recordAudit({
      action: AuditAction.HelpdeskGuestBackstopPurged,
      targetType: AuditTargetType.Organization,
      targetId: organizationId,
      metadata: { deleted, windowDays, cutoff: cutoff.toISOString() },
    });
  }

  // Due by the purge's date: the window ends before then. Every candidate
  // still owed a notice is read first, so each organisation is told once, of
  // all of them; and told BEFORE its rows are stamped, so a notice that could
  // not be sent leaves them unstamped, owed again at the next run, and never
  // purged on a notice nobody received.
  const dueBefore = new Date(cutoff.getTime() + BACKSTOP_NOTICE_DAYS * DAY_MS);
  const owed = new Map<string, string[]>();
  let afterId: string | null = null;
  for (;;) {
    const rows = await backstopUnnoticed(dueBefore, BATCH, afterId);
    for (const row of rows)
      owed.set(row.organizationId, [...(owed.get(row.organizationId) ?? []), row.id]);
    afterId = rows.at(-1)?.id ?? null;
    if (rows.length < BATCH || afterId === null) break;
  }
  const purgeOn = new Date(now.getTime() + BACKSTOP_NOTICE_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10);
  const noticed: Record<string, number> = {};
  for (const [organizationId, ids] of owed) {
    await notify(
      GUEST_BACKSTOP_NOTICE_EVENT,
      { count: String(ids.length), purgeOn, windowDays: String(windowDays) },
      {
        organization: organizationById(organizationId),
        dedupeKey: `${GUEST_BACKSTOP_NOTICE_EVENT}:${organizationId}:${now.toISOString().slice(0, 10)}`,
      },
    );
    let stamped = 0;
    for (let at = 0; at < ids.length; at += BATCH) {
      stamped += (await stampBackstopNotice(ids.slice(at, at + BATCH), dueBefore, now)).length;
    }
    if (stamped > 0) noticed[organizationId] = stamped;
  }

  return { windowDays, purged, noticed };
}

/**
 * The helpdesk's nightly retention job (`helpdesk.retention`): the closed
 * purge, through the registry so it is audited as every purge is, then the
 * guest backstop.
 */
export async function runHelpdeskRetention(now: Date = new Date()) {
  const job = purgeJobs().find((entry) => entry.key === HELPDESK_PURGE_KEY);
  if (!job) throw new Error(`The purge job "${HELPDESK_PURGE_KEY}" is not registered.`);
  const closed = await runPurgeJob(job, now);
  const backstop = await runGuestBackstop(now);
  return { closed, backstop };
}
