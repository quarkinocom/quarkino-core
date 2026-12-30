import type { FastifyBaseLogger } from "fastify";
import { recordAbuseFailure } from "./ip-block.service.js";
import { purgeJobs, runPurgeJob } from "../retention/registry.js";
import { createHash } from "node:crypto";
import {
  countSuccessfulAttemptsForDevice,
  createLoginAttempt,
  listLoginAttempts,
  NOT_A_WRONG_ANSWER,
  type CreateLoginAttemptData,
} from "../../repositories/security/login-attempt.repository.js";
import { notify } from "../notifications/notify.js";
import { loginAttemptListContract } from "../../models/security/security.schemas.js";
import { evaluateSignals } from "./sign-in-signals.js";
import { pageMeta } from "../../utils/pagination.js";
import { normalisePhoneNumber } from "../../utils/phone.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * The login-attempt log (M20) — a generic, best-effort security trail. Recording
 * is fire-and-forget (a log-write failure must never block or fail a sign-in,
 * mirroring `recordAudit`); reading is admin-only (the caller gates `audit:read`).
 */

/**
 * Every reason a sign-in attempt is recorded as not a success. Each has a label
 * in the security activity feed (F-268): a reason without one showed the
 * general "failed sign-in" sentence, so a half-finished Google sign-in read as
 * an attack.
 */
export const LOGIN_FAILURE_REASONS = [
  "bad_password",
  "unknown_account",
  "inactive",
  "twofa_failed",
  "locked",
  "rate_limited",
  "expired",
  "twofa_required",
  "risk_challenged",
  "risk_challenge_failed",
  "challenge_reused",
  "otp_failed",
] as const;

export type FailureReason = (typeof LOGIN_FAILURE_REASONS)[number];

/** Persist one attempt; never throws (logs + swallows) so login flow is untouched. */
export async function recordAttempt(
  data: CreateLoginAttemptData,
  logger?: FastifyBaseLogger,
  /** The sensitive action a failure counts against; a password is `auth.sign_in`. */
  abuseAction = "auth.sign_in",
): Promise<void> {
  try {
    // M64 T64.4 — evaluated BEFORE the row is written, for two reasons. The
    // history this reads must not contain the attempt being judged, or every
    // sign-in would find its own address already used; and the signals belong
    // ON the attempt (AC 9), which is one insert rather than an insert and an
    // update that could disagree.
    //
    // The LEVEL gate arrives in T64.5: at `OFF` nothing here is evaluated at
    // all, which is why this reads a resolved decision rather than calling the
    // evaluator directly.
    //
    // A caller that has already judged the attempt hands its signals over: the
    // challenged attempt is not a success (F-003), and the signals that caused
    // the challenge belong on it (AC 14).
    const signals =
      data.signals ??
      (data.success && data.userId
        ? await evaluateSignals({
            userId: data.userId,
            success: data.success,
            ipAddress: data.ipAddress,
            userAgent: data.userAgent,
          })
        : []);
    await createLoginAttempt({ ...data, signals });
    // New-device detection (T20.13): on a first-ever successful sign-in from a
    // given device (user-agent), alert the account owner. Best-effort — a
    // detection/notify failure must never affect the login.
    if (data.success && data.userId && data.userAgent) {
      const seen = await countSuccessfulAttemptsForDevice(data.userId, data.userAgent);
      if (seen === 1) {
        // An account with a phone alone is told by text, which costs the shop
        // money, and the caller writes the user agent: a new one on every
        // sign-in is a new device every time. So a text goes once a day and
        // account, and an email once a device, as before (#356).
        const byText = normalisePhoneNumber(data.email) === data.email;
        const once = byText
          ? `text-${Math.floor(Date.now() / 86_400_000)}`
          : createHash("sha256").update(data.userAgent).digest("hex").slice(0, 16);
        await notify(
          "auth.new_device",
          { at: new Date().toISOString(), ip: data.ipAddress ?? "unknown", device: data.userAgent },
          { user: data.email, dedupeKey: `new-device-${data.userId}-${once}` },
        );
      }
    }
    // M47 T47.3b — a FAILED sign-in also feeds the persistent counters. The
    // lockout above still does its own job unchanged (T47.3a AC4): it bounds a
    // burst against ONE account. This bounds a campaign against MANY, which is
    // the thing a per-account control cannot see at all.
    //
    // Inside the same try/catch deliberately: abuse counting must never be the
    // reason a sign-in returns a 500.
    if (!data.success && data.ipAddress && !NOT_A_WRONG_ANSWER.includes(data.failureReason ?? "")) {
      await recordAbuseFailure({ address: data.ipAddress, action: abuseAction });
    }
  } catch (err) {
    // Not the address, and not the error whole: a refused write quotes the row it was given.
    const { name, code } = err as { name?: string; code?: string };
    logger?.warn({ userId: data.userId, error: name, code }, "login-attempt log write failed");
  }
}

/**
 * Retention sweep (T20.13): prune login-attempt rows older than the configured
 * window so IP/device data doesn't accumulate forever (GDPR). Idempotent.
 *
 * Since M37 T37.5b this runs through the purge REGISTRY rather than computing
 * its own cutoff. The behaviour is the same — the same setting, the same
 * column, the same minimum of one day — and what changes is that the window now
 * comes from `retention.md`'s policy instead of from a literal here, and the
 * run records what it took. Kept as a named function because it is the sweep's
 * public name and its own tests call it directly.
 */
export async function pruneOldLoginAttempts(): Promise<number> {
  const job = purgeJobs().find((candidate) => candidate.model === "LoginAttempt");
  // Unreachable while the job is registered, and the registry's boot guard
  // refuses a job that should not be — so this is the belt to that braces.
  if (!job) throw new Error("No registered purge job for LoginAttempt");
  return (await runPurgeJob(job)).deleted;
}

export interface LoginAttemptDTO {
  email: string;
  success: boolean;
  failureReason: string | null;
  method: string;
  context: string;
  ipAddress: string | null;
  userAgent: string | null;
  /** Which suspicion signals fired (M64 T64.4 AC 9). */
  signals: string[];
  at: string;
}

export interface ListAttemptsQuery extends ListQueryInput {
  email?: string;
  userId?: string;
  success?: boolean;
  context?: string;
  page?: number;
  pageSize?: number;
}

export interface AttemptListResult {
  items: LoginAttemptDTO[];
  page: number;
  pageSize: number;
  total: number;
}

/** Paginated, filterable read of the attempt log for the admin security view. */
export async function listAttempts(query: ListAttemptsQuery): Promise<AttemptListResult> {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = loginAttemptListContract.resolve(query, dateContext);
  const { rows, total } = await listLoginAttempts({
    email: query.email,
    userId: query.userId,
    success: query.success,
    context: query.context,
    listFilter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return {
    items: rows.map((r) => ({
      email: r.email,
      success: r.success,
      failureReason: r.failureReason,
      method: r.method,
      context: r.context,
      ipAddress: r.ipAddress,
      userAgent: r.userAgent,
      signals: r.signals,
      at: r.createdAt.toISOString(),
    })),
    ...pageMeta(total, page),
  };
}
