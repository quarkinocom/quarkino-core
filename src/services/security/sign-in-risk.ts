import { notify } from "../notifications/notify.js";
import {
  DEFAULT_SIGN_IN_RISK,
  signInRiskLevel,
  type SignInRiskContext,
  type SignInRiskLevel,
} from "../settings/sign-in-risk-settings.js";
import { evaluateSignals, hasStrongSignal, type SignalKey } from "./sign-in-signals.js";

/**
 * What to DO about a sign-in that does not resemble the account's own past
 * (M64 T64.5, #173, D64.5).
 *
 * ## Two levels, and they are severities rather than options
 *
 * The two responses in the issue are not competing choices. They are what
 * different STRENGTHS of evidence deserve:
 *
 * - a **weak** signal — a first address, a first browser — happens to ordinary
 *   people constantly, so it notifies and **never blocks, at any level**;
 * - a **strong** signal — a run of failures and then a success — means somebody
 *   was guessing this password and got it, so it challenges.
 *
 * That split is what keeps the feature switched on. A design where every signal
 * could block would inconvenience a large fraction of real users on their new
 * phone, and the instance would turn it off — after which the account is less
 * safe than before the feature existed.
 *
 * ## 🔒 The door that must stay open
 *
 * The standard failure of step-up-on-suspicion is locking out the legitimate
 * user who cannot satisfy the challenge. Two rules answer it, and both are
 * enforced here rather than left to the challenge screen:
 *
 * 1. **An account with no second factor gets an emailed code** (AC 5). If an
 *    attacker holds the mailbox the code is worthless — but they could already
 *    reset the password, so it makes nothing worse.
 * 2. **An account whose ordinary sign-in IS an email code degrades to NOTIFY**
 *    (AC 6). There the "second" factor is the first factor, and there is no
 *    second door to open. Pretending otherwise would be worse than admitting
 *    there is none: it would be a challenge the person passes by doing exactly
 *    what they just did.
 */

/** What the sign-in path must do about this attempt. */
export type RiskAction = "allow" | "notify" | "challenge";

export interface RiskDecision {
  level: SignInRiskLevel;
  /** Which signals fired. Empty when the level is `OFF` — nothing was evaluated. */
  signals: SignalKey[];
  action: RiskAction;
  /**
   * Why a `challenge` became a `notify`, when it did.
   *
   * Recorded rather than silent, because "the strong signal fired and we did
   * not challenge" is exactly the sentence somebody will need afterwards, and
   * a decision with no trace reads as a bug in the rule.
   */
  degradedBecause?: "no_second_door";
}

export interface RiskInput {
  userId: string;
  context: SignInRiskContext;
  success: boolean;
  ipAddress?: string | null;
  userAgent?: string | null;
  /**
   * Whether this account can be asked for anything the sign-in itself did not
   * already prove.
   *
   * False for an account that signs in BY email code: there the second factor
   * is the first factor (AC 6). Passed in rather than resolved here, because
   * the sign-in path already knows how this person got in and a second lookup
   * could disagree with it.
   */
  hasSecondDoor: boolean;
}

const ALLOW = (level: SignInRiskLevel): RiskDecision => ({ level, signals: [], action: "allow" });

/**
 * Decide, without acting.
 *
 * 🔴 At `OFF` nothing is evaluated and nothing is recorded (AC 1) — the read
 * against `LoginAttempt` does not happen at all. "Evaluated but not acted on"
 * is a cost paid for nothing, and it is the shape a feature drifts into when
 * the switch is bolted on at the end.
 */
export async function assessSignIn(input: RiskInput): Promise<RiskDecision> {
  const level = await signInRiskLevel(input.context);
  if (level === "OFF") return ALLOW("OFF");
  if (!input.success) return ALLOW(level);

  const signals = await evaluateSignals({
    userId: input.userId,
    success: input.success,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
  });
  if (signals.length === 0) return { level, signals, action: "allow" };

  // Weak signals never block, at any level (AC 2, AC 3).
  if (level === "NOTIFY" || !hasStrongSignal(signals)) {
    return { level, signals, action: "notify" };
  }

  // 🔒 AC 6 — there is no second door to open.
  if (!input.hasSecondDoor) {
    return { level, signals, action: "notify", degradedBecause: "no_second_door" };
  }

  return { level, signals, action: "challenge" };
}

/**
 * Tell the account holder, with a one-click way to end every session (AC 2).
 *
 * Never throws: `notify()` does not, and a sign-in must not fail because a mail
 * server is down. The template's job is to make "that was not me" one action —
 * a warning somebody cannot act on is a warning that teaches them to ignore
 * warnings.
 */
export async function notifySuspiciousSignIn(params: {
  /** Where the holder is written to: their email, else their phone (M80 T80.16). */
  address: string | undefined;
  userId: string;
  signals: readonly SignalKey[];
  ipAddress?: string | null;
  challenged: boolean;
}): Promise<void> {
  await notify(
    "auth.suspicious_sign_in",
    {
      at: new Date().toISOString(),
      ip: params.ipAddress ?? "unknown",
      signals: [...params.signals].join(", "),
      challenged: params.challenged ? "yes" : "no",
    },
    {
      user: params.address,
      // One notice per account per signal set per hour. A person whose laptop
      // and phone both look new should hear once, not twice — and an attacker
      // retrying must not be able to use this as a way to flood the mailbox.
      dedupeKey: `suspicious-sign-in-${params.userId}-${[...params.signals].sort().join("+")}-${Math.floor(Date.now() / 3_600_000)}`,
    },
  );
}

export { DEFAULT_SIGN_IN_RISK };
