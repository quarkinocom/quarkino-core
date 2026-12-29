import { isIP } from "node:net";
import type { FastifyBaseLogger } from "fastify";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import type { CapabilitySet } from "../authz/capabilities.js";
import { pageMeta } from "../../utils/pagination.js";
import { ipBlockListContract } from "../../models/security/ip-block.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { notify } from "../notifications/notify.js";
import { resolveAdminActors } from "../actor/actor.js";
import {
  addressInCidr,
  hashAddress,
  isValidCidr,
  normaliseAddress,
  parseCidr,
} from "./ip-address.js";
import { addressHashKey } from "./address-key.js";
import { rateLimitAddress } from "./rate-limit-address.js";
import {
  ALL_ACTIONS,
  blockMinutesFor,
  CROSS_ACTION_THRESHOLD,
  CROSS_ACTION_WINDOW_MINUTES,
  FAILURE_DECAY_MINUTES,
  isSensitiveAction,
  sensitiveActionPolicy,
} from "./sensitive-actions.js";
import { getReportTimeZone, listDateContext } from "../settings/report-settings.js";
import { civilDayKey } from "../reports/period.js";
import { countIpBlocksByDay } from "../../repositories/security/ip-block.repository.js";

/**
 * Persistent blocks (M47 T47.3a, T47.3b).
 *
 * ## What this adds, and what it deliberately leaves alone
 *
 * The immediate controls already work — rate limiting, `anti-automation`,
 * `captcha`, `login-attempt` lockouts, per-endpoint limits. None of them is
 * touched, and `AC4` is exactly that promise: this is ADDITIVE, and the
 * existing security suite passes unmodified.
 *
 * What none of them can do is remember. An attacker distributing attempts just
 * under each threshold waits out every window and accumulates no consequence.
 * That is the gap, and the cross-action aggregate below is what closes it: nine
 * payment attempts, twenty sign-ins and fourteen OTP requests trip nothing
 * individually and are forty-three hostile acts in an hour.
 *
 * ## Never block a session that has already proved itself
 *
 * `AC5` is the rule that prevents a self-inflicted outage. An office behind one
 * address where one person mistypes their password repeatedly must not lose the
 * building's access — so an authenticated request is never refused by an
 * ADDRESS rule. The block still exists and still applies to everyone
 * unauthenticated behind that address, which is where the attack is.
 */

export interface IpBlockActor {
  id: string;
  capabilities: CapabilitySet;
}

/** The shape a caller reports a failure with. */
export interface AbuseObservation {
  /** The client address, raw. Hashed here — never stored as given. */
  address: string;
  /** A declared sensitive action key. */
  action: string;
}

/** How the block list is read on the hot path. */
export interface ActiveBlock {
  id: string;
  addressHash: string | null;
  cidr: string | null;
  action: string;
  expiresAt: Date;
}

/**
 * The digests one client is known by (#352).
 *
 * `bucketHash` is what failures are counted under and an automatic block is
 * written for: an IPv4 address, or an IPv6 client's whole /64, since the client
 * picks the rest and may pick another for every request (`rateLimitAddress`).
 * `ipHash` is the address alone: what an operator blocks by `address`, and what
 * every block written before the counters went by bucket holds. Both are asked
 * wherever a block is looked for, so those run to their end and count as
 * offences. For IPv4 the two are one.
 */
function hashesOf(address: string, key: string): { ipHash: string; bucketHash: string } {
  return {
    ipHash: hashAddress(address, key),
    bucketHash: hashAddress(rateLimitAddress(address), key),
  };
}

function windowStartOf(when: Date): Date {
  const start = new Date(when);
  start.setUTCMinutes(0, 0, 0);
  return start;
}

function minutesAgo(minutes: number): Date {
  return new Date(Date.now() - minutes * 60_000);
}

/**
 * Record a failure where the caller has an answer to give and must not wait
 * on, or fail with, the counter (F-260). Never throws.
 */
export async function noteAbuseFailure(
  address: string,
  action: string,
  log?: Pick<FastifyBaseLogger, "warn">,
): Promise<void> {
  try {
    await recordAbuseFailure({ address, action });
  } catch (err) {
    (log ?? logger).warn({ err, action }, "abuse failure could not be counted");
  }
}

/**
 * Record one failure, and block if it crossed a threshold (T47.3b).
 *
 * Returns the block it created, or null. Callers treat it as best-effort: a
 * counter that cannot be written must never turn a failed sign-in into a 500,
 * which is why every caller wraps this rather than awaiting it on the response
 * path.
 */
export async function recordAbuseFailure(observation: AbuseObservation): Promise<string | null> {
  const policy = sensitiveActionPolicy(observation.action);
  // An undeclared action is a developer mistake, and counting it under a key
  // nothing reads would hide that. Boot guards catch the declared ones; this
  // catches a typo at a call site.
  if (!policy) {
    logger.warn({ action: observation.action }, "abuse failure reported for an undeclared action");
    return null;
  }

  // Keyed with the address key, resolved here rather than passed in (#1277):
  // a caller that could name the key could name the wrong one, and a counter
  // keyed differently from the gate is a counter the gate never matches.
  const { ipHash, bucketHash: addressHash } = hashesOf(observation.address, await addressHashKey());
  const known = [...new Set([addressHash, ipHash])];
  const windowStart = windowStartOf(new Date());

  await prisma.abuseCounter.upsert({
    where: {
      addressHash_action_windowStart: { addressHash, action: observation.action, windowStart },
    },
    create: { addressHash, action: observation.action, windowStart, count: 1 },
    update: { count: { increment: 1 } },
  });

  // The check and the insert are one step per address (#84). Two failures that
  // cross the threshold together would otherwise both see no block and both
  // write one, and the duplicate would count as an extra offence: the next
  // block would then last longer than the schedule says.
  const block = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ip-block:${addressHash}`}))`;

    // Already blocked for this action: counting is enough, and re-blocking on
    // every subsequent request would inflate the offence count into a duration
    // nobody chose.
    if (await hasActiveBlockForHash(tx, known, observation.action)) return null;

    const forThisAction = await failureCount(
      tx,
      addressHash,
      observation.action,
      policy.windowMinutes,
    );
    const acrossActions = await failureCount(tx, addressHash, null, CROSS_ACTION_WINDOW_MINUTES);

    const trippedAction = forThisAction >= policy.threshold;
    // AC2, and the whole point of the task: the aggregate catches what every
    // individual threshold was designed to miss.
    const trippedAggregate = acrossActions >= CROSS_ACTION_THRESHOLD;
    if (!trippedAction && !trippedAggregate) return null;

    // A cross-action trip blocks EVERY action, because the evidence is that
    // the address is hostile rather than that one endpoint is being abused.
    if (trippedAggregate) {
      return insertAutomaticBlock(tx, {
        addressHash,
        known,
        action: ALL_ACTIONS,
        reason: "abuse.cross_action",
        policyKey: observation.action,
        observed: acrossActions,
      });
    }

    // F-264: a run against ONE action stops at that action's own block, and
    // cannot reach the aggregate, because the block refuses what would have
    // counted. An address that earns a second automatic block inside the decay
    // period has come back after the first ran out: that is the same evidence
    // as a cross-action trip, and is answered the same way.
    const returning = await tx.ipBlock.count({
      where: {
        addressHash: { in: known },
        createdByKind: "SYSTEM",
        createdAt: { gte: minutesAgo(FAILURE_DECAY_MINUTES) },
      },
    });
    return insertAutomaticBlock(tx, {
      addressHash,
      known,
      action: returning > 0 ? ALL_ACTIONS : observation.action,
      reason: returning > 0 ? "abuse.repeat_offence" : "abuse.threshold",
      policyKey: observation.action,
      observed: forThisAction,
    });
  });
  if (!block) return null;

  // Told after the commit: an alert or an audit row must never describe a
  // block that was rolled back, nor hold the lock while a notification sends.
  await announceAutomaticBlock(block);
  return block.id;
}

/**
 * Failures for an address, within a window.
 *
 * `action: null` sums across every action — the cross-action aggregate. Both
 * reads also clamp to the decay period, so an old failure cannot contribute
 * even if a policy's window were somehow longer (AC4).
 */
async function failureCount(
  tx: Prisma.TransactionClient,
  addressHash: string,
  action: string | null,
  windowMinutes: number,
): Promise<number> {
  const since = minutesAgo(Math.min(windowMinutes, FAILURE_DECAY_MINUTES));
  const result = await tx.abuseCounter.aggregate({
    _sum: { count: true },
    where: {
      addressHash,
      ...(action ? { action } : {}),
      windowStart: { gte: windowStartOf(since) },
    },
  });
  return result._sum.count ?? 0;
}

/**
 * How often ops hears about automatic blocks (T47.3b AC6).
 *
 * A campaign produces one alert, not one per block. A thousand alerts about a
 * thousand blocks is not a thousand times as useful — it is an inbox nobody
 * reads during the incident it was meant to warn about, and the alert that
 * actually mattered is buried in it.
 *
 * The count of blocks suppressed since the last alert travels IN the next
 * alert, so the bound loses the noise without losing the magnitude.
 */
const OPS_ALERT_WINDOW_MS = 15 * 60_000;

let lastOpsAlertAt = 0;
let suppressedSinceLastAlert = 0;

/** Tell ops, at most once per window. */
async function alertOps(payload: Record<string, string | number>): Promise<boolean> {
  const now = Date.now();
  if (now - lastOpsAlertAt < OPS_ALERT_WINDOW_MS) {
    suppressedSinceLastAlert += 1;
    return false;
  }
  lastOpsAlertAt = now;
  const alsoBlocked = suppressedSinceLastAlert;
  suppressedSinceLastAlert = 0;
  try {
    await notify("security.ip_block.created", {
      // Everything stringified: the template layer interpolates strings, and a
      // number arriving as a number is a renderer's problem rather than a
      // sender's.
      ...Object.fromEntries(Object.entries(payload).map(([k, v]) => [k, String(v)])),
      at: new Date().toISOString(),
      alsoBlockedSinceLastAlert: String(alsoBlocked),
    });
  } catch (error) {
    // An alert that cannot be sent must never stop the block being written.
    logger.warn({ err: error }, "could not send the abuse-control ops alert");
  }
  return true;
}

/** Test seam: forget when ops was last told. */
export function resetOpsAlertWindowForTests(): void {
  lastOpsAlertAt = 0;
  suppressedSinceLastAlert = 0;
}

/** Test seam: how many alerts have been suppressed since the last one sent. */
export function suppressedOpsAlerts(): number {
  return suppressedSinceLastAlert;
}

interface AutomaticBlock {
  id: string;
  addressHash: string;
  action: string;
  reason: string;
  offence: number;
  minutes: number;
}

/** Write the block, at the escalated duration for this address's history. */
async function insertAutomaticBlock(
  tx: Prisma.TransactionClient,
  input: {
    addressHash: string;
    /** Every digest the client's earlier blocks may be under (`hashesOf`). */
    known: string[];
    action: string;
    reason: string;
    policyKey: string;
    observed: number;
  },
): Promise<AutomaticBlock> {
  const policy = sensitiveActionPolicy(input.policyKey)!;

  // The offence count is carried forward from PREVIOUS blocks, expired ones
  // included — that is what makes the escalation mean anything. An attacker who
  // waits out a block and comes back is on their second offence, not their
  // first (AC3).
  const previous = await tx.ipBlock.count({ where: { addressHash: { in: input.known } } });
  const offence = previous + 1;
  const minutes = blockMinutesFor(policy, offence);

  // The failures that earned this block are spent with it (F-265): left in
  // place, the first failure after the block ends would find the threshold
  // still crossed and block again, for the next and longer time.
  await resetCounters(tx, input.addressHash, input.action);

  const block = await tx.ipBlock.create({
    data: {
      addressHash: input.addressHash,
      action: input.action,
      reason: input.reason,
      createdByKind: "SYSTEM",
      offenceCount: offence,
      expiresAt: new Date(Date.now() + minutes * 60_000),
      note: `${input.observed} failures against ${input.policyKey}`,
    },
  });

  return {
    id: block.id,
    addressHash: input.addressHash,
    action: input.action,
    reason: input.reason,
    offence,
    minutes,
  };
}

/** Forget the failures a block of this scope was earned from: all of them for `*`. */
async function resetCounters(
  tx: Prisma.TransactionClient,
  addressHash: string,
  action: string,
): Promise<void> {
  await tx.abuseCounter.deleteMany({
    where: { addressHash, ...(action === ALL_ACTIONS ? {} : { action }) },
  });
}

/** Log, alert ops and audit a block that has been committed. */
async function announceAutomaticBlock(block: AutomaticBlock): Promise<void> {
  const { id, addressHash, action, reason, offence, minutes } = block;
  logger.warn(
    { action, reason, offence, minutes, blockId: id },
    "abuse control blocked an address",
  );
  await alertOps({ action, reason, offence, minutes, addressHash });
  await recordAudit({
    actorId: null,
    action: AuditAction.IpBlockCreate,
    targetType: AuditTargetType.IpBlock,
    targetId: id,
    // The HASH is recorded, never the address. An auditor can correlate rows
    // without the log becoming the address book the table refuses to be.
    metadata: { action, reason, offence, minutes },
  });
}

/** Whether one of a client's hashes has a live block covering this action. */
async function hasActiveBlockForHash(
  tx: Prisma.TransactionClient,
  hashes: string[],
  action: string,
): Promise<boolean> {
  const found = await tx.ipBlock.findFirst({
    where: {
      addressHash: { in: hashes },
      liftedAt: null,
      expiresAt: { gt: new Date() },
      action: { in: [action, ALL_ACTIONS] },
    },
    select: { id: true },
  });
  return found !== null;
}

/**
 * Every block that is live right now.
 *
 * Read as a SET and cached by the early gate (T47.3c) rather than queried per
 * request — a blocked request must cost almost nothing, or the block becomes
 * the attack's amplifier.
 */
export async function activeBlocks(): Promise<ActiveBlock[]> {
  return prisma.ipBlock.findMany({
    where: { liftedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, addressHash: true, cidr: true, action: true, expiresAt: true },
  });
}

/**
 * Whether this address is blocked, against an already-loaded set.
 *
 * Pure and synchronous: the caller holds the set, so this costs no query and
 * can sit in the earliest hook without becoming a per-request round trip.
 *
 * `key` is the address key (`addressHashKey()`), which the caller has already
 * resolved. Null when it could not be read: ranges are stored in the clear and
 * still match, an address block cannot be matched without its key.
 */
export function isBlocked(
  blocks: readonly ActiveBlock[],
  address: string,
  /** An IP-block scope (`ALL_ACTIONS` or a sensitive-action key), not an audit action. */
  action: string,
  key: string | null,
): boolean {
  const hashes = key === null ? null : hashesOf(address, key);
  const normalised = normaliseAddress(address);
  return blocks.some((block) => {
    if (block.action !== ALL_ACTIONS && block.action !== action) return false;
    if (block.addressHash) {
      return block.addressHash === hashes?.bucketHash || block.addressHash === hashes?.ipHash;
    }
    if (block.cidr) return addressInCidr(normalised, block.cidr);
    return false;
  });
}

// --- The operator surface (T47.3d) -----------------------------------------

/**
 * Attach who blocked and who lifted (#545).
 *
 * One query for the whole page. Both are null for an automatic block, which
 * is the common case and the honest answer: the system acted, and naming a
 * person for it would be wrong in exactly the record somebody's complaint is
 * answered from.
 */
async function withBlockActors<T extends { createdById: string | null; liftedById: string | null }>(
  rows: T[],
) {
  const actors = await resolveAdminActors(rows.flatMap((r) => [r.createdById, r.liftedById]));
  return rows.map((row) => ({
    ...row,
    actor: row.createdById ? (actors.get(row.createdById) ?? null) : null,
    liftedBy: row.liftedById ? (actors.get(row.liftedById) ?? null) : null,
  }));
}

/** The single-row form. */
async function withBlockActor<T extends { createdById: string | null; liftedById: string | null }>(
  row: T,
) {
  return (await withBlockActors([row]))[0]!;
}

export interface ManualBlockInput {
  /** Exactly one of these two. */
  address?: string;
  cidr?: string;
  action?: string;
  reason: string;
  /** REQUIRED. A manual block with no expiry is refused (T47.3d AC3). */
  expiresAt: string | Date;
  note?: string | null;
  /** The second answer, to a block that needs one ({@link reasonsToAskAgain}). */
  confirm?: boolean;
}

/** Why a block is asked about once more before it is made. */
type AskAgain = "own_address" | "very_wide";

/**
 * A block that is asked about twice (#349): one that holds the address its
 * operator is speaking from, and one of a range so wide that it is a mistyped
 * prefix more often than a decision. The widest range Cloudflare's IP Access
 * rules document is a /16 of IPv4 and a /32 of IPv6
 * (https://developers.cloudflare.com/waf/tools/ip-access-rules/parameters/):
 * wider is not refused here, it is confirmed.
 */
const WIDEST_UNASKED = { 4: 16, 6: 32 } as const;

function reasonsToAskAgain(input: ManualBlockInput, ownAddress: string | undefined): AskAgain[] {
  const reasons: AskAgain[] = [];
  const cidr = input.cidr?.trim();
  const holdsOwn =
    ownAddress !== undefined &&
    (cidr
      ? addressInCidr(ownAddress, cidr)
      : normaliseAddress(input.address!.trim()) === normaliseAddress(ownAddress));
  if (holdsOwn) reasons.push("own_address");
  if (cidr && Number(cidr.split("/")[1]) < WIDEST_UNASKED[parseCidr(cidr)!.version]) {
    reasons.push("very_wide");
  }
  return reasons;
}

export async function createManualBlock(
  actor: IpBlockActor,
  input: ManualBlockInput,
  /** Where the operator is speaking from, as the gate sees them. */
  ownAddress?: string,
) {
  const hasAddress = Boolean(input.address?.trim());
  const hasCidr = Boolean(input.cidr?.trim());
  if (hasAddress === hasCidr) {
    throw new ValidationError({ address: "ip_block.target_exactly_one" });
  }
  if (hasAddress && isIP(input.address!.trim()) === 0) {
    // Refused rather than stored: any text is hashed without complaint, and a
    // hash of "999.1.1.1" or of a host name matches nobody (F-266).
    throw new ValidationError({ address: "ip_block.address_invalid" });
  }
  if (hasCidr && !isValidCidr(input.cidr!)) {
    // Refused rather than stored: a malformed range is a block an operator
    // believes is in place and which matches nothing, and nobody goes looking
    // for it.
    throw new ValidationError({ cidr: "ip_block.cidr_invalid" });
  }
  const action = input.action ?? ALL_ACTIONS;
  if (action !== ALL_ACTIONS && !isSensitiveAction(action)) {
    throw new ValidationError({ action: "ip_block.action_unknown" });
  }
  if (!input.reason?.trim()) {
    throw new ValidationError({ reason: "ip_block.reason_required" });
  }

  const expiresAt = input.expiresAt instanceof Date ? input.expiresAt : new Date(input.expiresAt);
  if (Number.isNaN(expiresAt.getTime())) {
    throw new ValidationError({ expiresAt: "ip_block.expiry_invalid" });
  }
  if (expiresAt.getTime() <= Date.now()) {
    throw new ValidationError({ expiresAt: "ip_block.expiry_in_past" });
  }

  // Last of the checks, so what is confirmed is a block that would be made.
  const reasons = input.confirm === true ? [] : reasonsToAskAgain(input, ownAddress);
  if (reasons.length > 0) {
    throw new ConflictError({ messageKey: "ip_block.must_confirm", details: { reasons } });
  }

  const addressHash = hasAddress ? hashAddress(input.address!, await addressHashKey()) : null;
  const previous = addressHash
    ? await prisma.ipBlock.count({ where: { addressHash } })
    : await prisma.ipBlock.count({ where: { cidr: input.cidr!.trim() } });

  const block = await prisma.ipBlock.create({
    data: {
      addressHash,
      cidr: hasCidr ? input.cidr!.trim() : null,
      action,
      reason: input.reason.trim(),
      createdByKind: "OPERATOR",
      createdById: actor.id,
      offenceCount: previous + 1,
      expiresAt,
      note: input.note ?? null,
    },
  });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.IpBlockCreate,
    targetType: AuditTargetType.IpBlock,
    targetId: block.id,
    metadata: {
      action,
      reason: block.reason,
      cidr: block.cidr,
      expiresAt: expiresAt.toISOString(),
    },
  });
  return withBlockActor(block);
}

/** Lift a block. The row survives, so the escalation history is not rewritten. */
export async function liftBlock(actor: IpBlockActor, id: string, note?: string) {
  const row = await prisma.ipBlock.findUnique({ where: { id } });
  if (!row) throw new NotFoundError({ messageKey: "ip_block.not_found" });
  if (row.liftedAt) throw new ConflictError({ messageKey: "ip_block.already_lifted" });

  // Conditional on the block still being live, so two lifts at once give one
  // success and one refusal, and the second cannot write over the first (F-265).
  // The note is added beside the earlier one, never over it.
  const nextNote = [row.note, note?.trim()].filter(Boolean).join("\n") || null;
  const lifted = await prisma.$transaction(async (tx) => {
    const { count } = await tx.ipBlock.updateMany({
      where: { id: row.id, liftedAt: null },
      data: { liftedAt: new Date(), liftedById: actor.id, note: nextNote },
    });
    if (count === 0) throw new ConflictError({ messageKey: "ip_block.already_lifted" });
    // The failures the block was earned from go with it.
    if (row.addressHash) await resetCounters(tx, row.addressHash, row.action);
    return tx.ipBlock.findUniqueOrThrow({ where: { id: row.id } });
  });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.IpBlockLift,
    targetType: AuditTargetType.IpBlock,
    targetId: row.id,
    metadata: { action: row.action, reason: row.reason, wasCreatedBy: row.createdByKind },
  });
  return withBlockActor(lifted);
}

export interface IpBlockListQuery extends ListQueryInput {
  /** `true` (the default) shows live blocks; `false` shows expired and lifted. */
  active?: boolean;
  action?: string;
  createdByKind?: "SYSTEM" | "OPERATOR";
}

export async function listIpBlocks(query: IpBlockListQuery = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = ipBlockListContract.resolve(query, dateContext);
  const active = query.active ?? true;
  // AND, not a spread (#694), and this one collides for real: the contract
  // declares `expiresAt` as a date range, so an operator filtering by expiry on
  // the ACTIVE list would have silenced `expiresAt: { gt: now }` — and been
  // shown expired blocks under a heading that says live.
  const predicate: Prisma.IpBlockWhereInput = {
    AND: [
      where,
      active
        ? { liftedAt: null, expiresAt: { gt: new Date() } }
        : { OR: [{ liftedAt: { not: null } }, { expiresAt: { lte: new Date() } }] },
      ...(query.action ? [{ action: query.action }] : []),
      ...(query.createdByKind ? [{ createdByKind: query.createdByKind }] : []),
    ],
  };
  const [rows, total] = await prisma.$transaction([
    prisma.ipBlock.findMany({ where: predicate, orderBy, skip: page.skip, take: page.take }),
    prisma.ipBlock.count({ where: predicate }),
  ]);
  return { ipBlocks: await withBlockActors(rows), ...pageMeta(total, page) };
}

/** How far back the daily series goes: the shortest an instance may keep a block that is over. */
const DAILY_SERIES_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Blocks made on each of the last thirty days, today included and oldest first
 * (#222). Days are the instance's own, as a report's are; a day with none is a
 * row of zeros, so a chart needs no gaps filled.
 */
async function blocksPerDay(now: Date) {
  const timeZone = await getReportTimeZone();
  // Noon of today's civil date, counted back in whole UTC days: no change of
  // clocks can skip or repeat a day.
  const today = Date.parse(`${civilDayKey(now, timeZone)}T12:00:00Z`);
  const days = new Map(
    Array.from({ length: DAILY_SERIES_DAYS }, (_, index) => {
      const at = new Date(today - (DAILY_SERIES_DAYS - 1 - index) * DAY_MS);
      const date = at.toISOString().slice(0, 10);
      return [date, { date, automatic: 0, manual: 0 }];
    }),
  );
  // One day more than is shown, so the first day is whole in any zone.
  const since = new Date(now.getTime() - (DAILY_SERIES_DAYS + 1) * DAY_MS);
  for (const row of await countIpBlocksByDay(since, timeZone)) {
    const day = days.get(row.date);
    if (day) day[row.createdByKind === "OPERATOR" ? "manual" : "automatic"] += row.count;
  }
  return { timeZone, daily: [...days.values()] };
}

/**
 * How many blocks are live, and how that is trending (T47.3d AC6).
 *
 * The trend is the number an operator actually acts on: a steady handful is
 * normal, and a step change means either a campaign or a policy that has just
 * started catching innocent people. Both need somebody to look.
 */
export async function ipBlockOverview() {
  const now = new Date();
  const dayAgo = minutesAgo(24 * 60);
  const weekAgo = minutesAgo(7 * 24 * 60);

  const [active, createdToday, createdThisWeek, automatic, manual] = await prisma.$transaction([
    prisma.ipBlock.count({ where: { liftedAt: null, expiresAt: { gt: now } } }),
    prisma.ipBlock.count({ where: { createdAt: { gte: dayAgo } } }),
    prisma.ipBlock.count({ where: { createdAt: { gte: weekAgo } } }),
    prisma.ipBlock.count({ where: { createdByKind: "SYSTEM", createdAt: { gte: weekAgo } } }),
    prisma.ipBlock.count({ where: { createdByKind: "OPERATOR", createdAt: { gte: weekAgo } } }),
  ]);

  return {
    active,
    createdToday,
    createdThisWeek,
    automaticThisWeek: automatic,
    manualThisWeek: manual,
    /** The week's daily average, so "today" has something to be compared with. */
    weeklyDailyAverage: Math.round((createdThisWeek / 7) * 10) / 10,
    ...(await blocksPerDay(now)),
  };
}
