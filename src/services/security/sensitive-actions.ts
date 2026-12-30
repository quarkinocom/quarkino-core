/**
 * The actions abuse control watches, and the policy each one carries
 * (M47 T47.3a).
 *
 * ## Why a registry rather than a list of constants
 *
 * T47.3a AC1 asks that an action cannot be marked sensitive without a policy,
 * and that the process fails at BOOT if one is. That is only expressible if
 * declaring the action and declaring its policy are the same act — which is
 * what this file makes them. There is no way to add an action here without a
 * threshold, a window and an escalation schedule, because the type will not let
 * you and the guard below throws at module load if the values are nonsense.
 *
 * A sensitive action with no policy would otherwise be an action that LOOKS
 * guarded on the page that lists it and is guarded by nothing.
 *
 * ## What this is NOT
 *
 * It is not a rate limiter and it does not replace one. The existing controls —
 * `@fastify/rate-limit`, `anti-automation.service.ts`, `captcha.ts`,
 * `login-attempt.service.ts` and the per-endpoint limits like
 * `OTP_REQUEST_MAX_PER_WINDOW` — all still run, unchanged, and are what bound a
 * BURST. This bounds a CAMPAIGN: the thing those cannot do is remember. An
 * attacker who waits out every window accumulates no consequence under them,
 * and accumulates one here.
 */

/** How a repeat offender's block duration grows. */
export interface EscalationSchedule {
  /**
   * Block minutes by offence number: the first entry is the first block, the
   * last entry is used for every offence beyond the list.
   *
   * A LIST rather than a formula, so an operator can read what will happen
   * without evaluating anything — and so the longest possible automatic block
   * is a number somebody chose rather than whatever the exponent reached.
   */
  readonly minutes: readonly number[];
}

export interface SensitiveActionPolicy {
  /** Dotted key, stable — it is stored on block rows and read back by operators. */
  readonly key: string;
  /** What an operator sees, where the catalogue has no message for `labelKey`. */
  readonly label: string;
  /** The message that names it in the reader's language. */
  readonly labelKey: string;
  /** Failures within `windowMinutes` that trip a block for THIS action alone. */
  readonly threshold: number;
  /** How far back failures are counted for this action. */
  readonly windowMinutes: number;
  /** How the duration grows for a repeat offender. */
  readonly escalation: EscalationSchedule;
  /**
   * Whether this action stays fail-CLOSED when the shared limiter store is
   * unreachable (D47.2).
   *
   * True for anything authentication-adjacent: a bounded local counter on a
   * credential endpoint is a rate limit an attacker multiplies by the number of
   * instances, which is the one place the degraded mode is worse than an
   * outage.
   */
  readonly failClosedOnStoreOutage: boolean;
}

/**
 * The escalation everything shares unless it says otherwise.
 *
 * Fifteen minutes, an hour, six hours, a day, a week. It stops at a week
 * deliberately: an automatic control should not be able to impose a month on
 * an address it may have identified wrongly, and by the time a week is not
 * enough the answer is an operator looking at it rather than a longer number.
 */
const DEFAULT_ESCALATION: EscalationSchedule = {
  minutes: [15, 60, 360, 1_440, 10_080],
};

/**
 * The declared sensitive actions.
 *
 * The actions #110 named, and those added since for a failure somebody actually
 * counts — nothing speculative: an action nobody counts failures against is a row
 * in a table that makes the feature look bigger than it is. Not counted in prose
 * (#1013): this said six while the list held eight.
 */
export const SENSITIVE_ACTIONS: readonly SensitiveActionPolicy[] = [
  {
    key: "auth.sign_in",
    label: "Sign in",
    labelKey: "ip_block.sensitive_action.auth.sign_in",
    // Deliberately well ABOVE the per-account lockout, which already stops five
    // wrong passwords for one account. What reaches this threshold is one
    // address failing against MANY accounts — credential stuffing, which the
    // per-account control cannot see at all.
    threshold: 25,
    windowMinutes: 60,
    escalation: DEFAULT_ESCALATION,
    failClosedOnStoreOutage: true,
  },
  {
    key: "auth.otp_request",
    label: "Request a one-time code",
    labelKey: "ip_block.sensitive_action.auth.otp_request",
    // OTP mining costs real money per message, so the threshold is the
    // tightest here and the window is long.
    threshold: 15,
    windowMinutes: 120,
    escalation: DEFAULT_ESCALATION,
    failClosedOnStoreOutage: true,
  },
  {
    key: "auth.otp_verify",
    label: "Verify a one-time code",
    labelKey: "ip_block.sensitive_action.auth.otp_verify",
    threshold: 20,
    windowMinutes: 60,
    escalation: DEFAULT_ESCALATION,
    failClosedOnStoreOutage: true,
  },
  {
    key: "auth.password_reset",
    label: "Reset a password",
    labelKey: "ip_block.sensitive_action.auth.password_reset",
    threshold: 15,
    windowMinutes: 120,
    escalation: DEFAULT_ESCALATION,
    failClosedOnStoreOutage: true,
  },
  {
    key: "commerce.payment_attempt",
    label: "Attempt a payment",
    labelKey: "ip_block.sensitive_action.commerce.payment_attempt",
    // Card testing: a low threshold, because a failed payment attempt is
    // expensive in fees and in the processor's opinion of us, and because a
    // real customer does not fail ten times.
    threshold: 10,
    windowMinutes: 60,
    escalation: DEFAULT_ESCALATION,
    // NOT fail-closed: a Redis outage must not stop people paying. The bounded
    // local counter is the right trade here — the endpoint is not a credential
    // endpoint, and taking checkout down is a worse outcome than an imprecise
    // limit for the duration of the outage.
    failClosedOnStoreOutage: false,
  },
  {
    key: "media.public_upload",
    label: "Upload a file publicly",
    labelKey: "ip_block.sensitive_action.media.public_upload",
    threshold: 30,
    windowMinutes: 60,
    escalation: DEFAULT_ESCALATION,
    failClosedOnStoreOutage: false,
  },
  {
    key: "engagement.form_submission",
    label: "Submit a form",
    labelKey: "ip_block.sensitive_action.engagement.form_submission",
    threshold: 40,
    windowMinutes: 60,
    escalation: DEFAULT_ESCALATION,
    failClosedOnStoreOutage: false,
  },
  {
    key: "engagement.reaction",
    label: "React to content",
    labelKey: "ip_block.sensitive_action.engagement.reaction",
    // Counts REFUSED reactions, not accepted ones. A person clicking through a
    // listing is not abuse; a client hammering a surface that keeps saying no
    // is either broken or probing, and both are worth a rising cost. The
    // threshold is high because the per-account rate limit already bounds the
    // burst — this bounds the campaign, which is the gap a limiter cannot see
    // because it does not remember (M44 T44.2b).
    threshold: 50,
    windowMinutes: 60,
    escalation: DEFAULT_ESCALATION,
    // NOT fail-closed: this is not a credential endpoint, and a Redis outage
    // must not stop people rating things.
    failClosedOnStoreOutage: false,
  },
];

/** The wildcard `action` value a block uses when it covers everything. */
export const ALL_ACTIONS = "*";

/**
 * The threshold for the CROSS-ACTION aggregate (T47.3b AC2).
 *
 * This is the gap the whole task exists to close. An attacker who stays under
 * every individual threshold — nine payment attempts, twenty sign-ins, fourteen
 * OTP requests — has done forty-three hostile things in an hour and tripped
 * nothing. So the sum across all actions has its own threshold, and it is
 * deliberately NOT the sum of the individual ones: it is set above the
 * largest single threshold and below their total, which is the only band that
 * catches a distributed attempt without catching a busy office.
 */
export const CROSS_ACTION_THRESHOLD = 60;

/** How far back the cross-action aggregate counts. */
export const CROSS_ACTION_WINDOW_MINUTES = 60;

/**
 * How long a failure can contribute at all (T47.3b AC4).
 *
 * Beyond this, counters are ignored by every read and purged by retention. An
 * old failure contributing forever would mean a legitimate user who mistyped a
 * password last month is one mistake away from a block.
 */
export const FAILURE_DECAY_MINUTES = 24 * 60;

/**
 * Refuse a malformed policy at MODULE LOAD (AC1).
 *
 * Every check here is a developer mistake, and a developer mistake should stop
 * the process starting rather than reach a user as a block that never fires —
 * which is the failure mode that looks like security and is not.
 */
function assertPoliciesAreSound(policies: readonly SensitiveActionPolicy[]): void {
  const seen = new Set<string>();
  for (const policy of policies) {
    // Checked BEFORE the pattern, or it would be unreachable: "*" never
    // matches dotted snake_case, and the pattern's message would name the
    // wrong mistake.
    if (policy.key === ALL_ACTIONS) {
      throw new Error(`"${ALL_ACTIONS}" is reserved for a block covering every action.`);
    }
    if (!/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(policy.key)) {
      throw new Error(`Sensitive action key must be dotted snake_case: "${policy.key}"`);
    }
    if (seen.has(policy.key)) {
      throw new Error(`Duplicate sensitive action declared: "${policy.key}"`);
    }
    seen.add(policy.key);
    if (!policy.label.trim()) {
      throw new Error(`Sensitive action "${policy.key}" needs a label an operator can read.`);
    }
    if (!Number.isInteger(policy.threshold) || policy.threshold <= 0) {
      throw new Error(`Sensitive action "${policy.key}" needs a positive whole threshold.`);
    }
    if (!Number.isInteger(policy.windowMinutes) || policy.windowMinutes <= 0) {
      throw new Error(`Sensitive action "${policy.key}" needs a positive whole windowMinutes.`);
    }
    if (policy.windowMinutes > FAILURE_DECAY_MINUTES) {
      throw new Error(
        `Sensitive action "${policy.key}" has a window longer than the decay period, so its ` +
          `oldest failures would be discarded before the window closed.`,
      );
    }
    if (policy.escalation.minutes.length === 0) {
      throw new Error(`Sensitive action "${policy.key}" needs at least one escalation step.`);
    }
    let previous = 0;
    for (const step of policy.escalation.minutes) {
      if (!Number.isInteger(step) || step <= 0) {
        throw new Error(`Sensitive action "${policy.key}" has a non-positive escalation step.`);
      }
      // Ascending, or it is not an escalation. A schedule that went down would
      // reward persistence, which is the opposite of the intent.
      if (step < previous) {
        throw new Error(
          `Sensitive action "${policy.key}" has an escalation that decreases: ` +
            `${policy.escalation.minutes.join(", ")}`,
        );
      }
      previous = step;
    }
  }
}

// Thrown at import, never on the request that would have been wrongly allowed.
assertPoliciesAreSound(SENSITIVE_ACTIONS);

/** Test seam — run the guard over arbitrary policies to prove it refuses them. */
export { assertPoliciesAreSound as assertSensitiveActionsSoundForTests };

const BY_KEY = new Map(SENSITIVE_ACTIONS.map((policy) => [policy.key, policy]));

export function sensitiveActionPolicy(key: string): SensitiveActionPolicy | undefined {
  return BY_KEY.get(key);
}

export function isSensitiveAction(key: string): boolean {
  return BY_KEY.has(key);
}

export const SENSITIVE_ACTION_KEYS: readonly string[] = SENSITIVE_ACTIONS.map((p) => p.key);

/**
 * How long the block for this offence lasts.
 *
 * `offence` is 1-based. Beyond the schedule the last step repeats — see the
 * note on `EscalationSchedule` about why that is a list rather than a curve.
 */
export function blockMinutesFor(policy: SensitiveActionPolicy, offence: number): number {
  const steps = policy.escalation.minutes;
  const index = Math.min(Math.max(offence, 1), steps.length) - 1;
  return steps[index]!;
}
