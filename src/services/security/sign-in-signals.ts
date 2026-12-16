import { prisma } from "../../database/prisma.js";

/**
 * What makes a sign-in look unlike this account's own past (M64 T64.4, #173).
 *
 * ## 🔴 There is no country signal, and that is decided rather than missing
 *
 * #173 asks for a challenge "when a sign-in comes from a new COUNTRY or an
 * unusual pattern". There is no country. Turning an IP into a place is #172,
 * and the owner **declined and closed it on 2026-09-05** — it means either
 * vendoring a geolocation database or sending the user's address to a third
 * party, and the second is a disclosure rather than an API call.
 *
 * So D64.4 takes the pattern half, and it is not a consolation prize: the
 * research is that risk-based authentication scores a sign-in on signals the
 * service already holds, and systems that lean on country alone produce false
 * positives for travellers and VPN users while missing the local attacker
 * entirely. If #172 is ever reopened, country becomes one more entry in the set
 * below — which is the right shape for it anyway.
 *
 * ## 🔒 Nothing here records where a person is (AC 8)
 *
 * Every signal is computed from `LoginAttempt` rows that already exist. This
 * module writes nothing, stores nothing and adds no new fact about anybody.
 *
 * ## "Never" means "not within the window", and it could not mean more (AC 7)
 *
 * The obvious reading of "an IP this account has never used" is unbounded, and
 * it is unaffordable — and, more to the point, unknowable. `LoginAttempt` is
 * declared purgeable at `security_log_retention_days`, so the evidence for
 * anything older has already been deleted by policy. A lookback longer than the
 * retention window would scan rows that cannot exist.
 *
 * That is why the bound here is not a performance compromise: the vocabulary of
 * these signals is set by a retention decision that was taken years before this
 * feature, and saying "never" when the data says "not lately" would be the
 * feature claiming to know something the instance deliberately forgot.
 */

/** Which signals exist, and what each one is called wherever it is recorded. */
export type SignalKey = "new_ip" | "new_device" | "failure_run";

/**
 * How hard a signal argues (D64.5).
 *
 * `weak` happens to ordinary people constantly — a new phone, a café, a
 * holiday — and never blocks anybody at any level. `strong` means somebody was
 * guessing this password and got it, which is rare and genuinely bad.
 */
export type SignalStrength = "weak" | "strong";

export interface SignalDefinition {
  readonly key: SignalKey;
  readonly strength: SignalStrength;
  /** What fired, in one line. */
  readonly means: string;
  /** Why that is worth acting on — and, for a weak signal, why it is only weak. */
  readonly why: string;
}

/**
 * The signal set, declared in ONE place (AC 1).
 *
 * Not scattered through a scoring function, because a signal nobody can name is
 * one nobody can tune — and the first question asked after this ships is "why
 * was I challenged", which has to be answerable from a list rather than from a
 * reading of the code.
 */
export const SIGNALS: readonly SignalDefinition[] = [
  {
    key: "new_ip",
    strength: "weak",
    means: "the first successful sign-in from this address within the security log's window.",
    why:
      "an address the account has not used is the cheapest evidence that somebody else is " +
      "holding the credential — and it is WEAK because it is also what a holiday, a café and a " +
      "mobile network's rotating pool look like. It notifies; it never blocks.",
  },
  {
    key: "new_device",
    strength: "weak",
    means: "the first sign-in from this user agent within the window.",
    why:
      "a browser the account has not used, on the same reasoning as the address and with the " +
      "same weakness: the honest cause is almost always a new phone. M20 T20.13 already sends " +
      "the account holder a new-device notice on exactly this evidence; what M64 adds is that " +
      "it is now a NAMED signal a policy can read, rather than a notification with no vocabulary.",
  },
  {
    key: "failure_run",
    strength: "strong",
    means: "five or more failures in a row, and then this success.",
    why:
      "somebody was guessing this password and got it. This is the one signal here that is not " +
      "explained by an ordinary day: an account holder who mistypes their own password does not " +
      "usually do it five times running and then succeed. It is the only STRONG signal, and the " +
      "only one that may cost a real user a second factor.",
  },
];

/**
 * How many failures in a row make a run (AC 4).
 *
 * Five, and the number is a trade rather than a convention. Two or three
 * failures then a success is an ordinary morning: a stale saved password, a
 * capitals key, an old passphrase tried first. Five is where "they knew it, then
 * they did not, then they did" stops being a plausible story about the account
 * holder — and since this is the signal that can cost a real person a second
 * factor, the cost of being wrong is paid by them.
 */
export const FAILURE_RUN_LENGTH = 5;

/**
 * How far back the signals look.
 *
 * Ninety days, and it is capped by something outside this module: the log is
 * purged on `security_log_retention_days`, which defaults to 180. A window
 * longer than that would scan for rows the retention policy has already
 * deleted.
 */
export const LOOKBACK_DAYS = 90;

/**
 * The most rows one evaluation reads (AC 7).
 *
 * A cap as well as a window, because the window alone is unbounded for a busy
 * account: a shared support login that signs in forty times a day has 3,600
 * rows inside ninety days, and every sign-in would read all of them. Two
 * hundred is far more history than any of these signals needs — `new_ip` and
 * `new_device` are answered by the first match, and `failure_run` by the first
 * five rows.
 */
export const LOOKBACK_ROWS = 200;

/** What an evaluation needs to know about the attempt being made. */
export interface AttemptFacts {
  userId: string;
  success: boolean;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** The definition behind a key, for whoever has to explain a decision. */
export function signalDefinition(key: SignalKey): SignalDefinition | undefined {
  return SIGNALS.find((signal) => signal.key === key);
}

/** Does this set contain anything that may block? (D64.5's severity split.) */
export function hasStrongSignal(keys: readonly SignalKey[]): boolean {
  return keys.some((key) => signalDefinition(key)?.strength === "strong");
}

/**
 * Which signals fire for this sign-in.
 *
 * ONE bounded read answers all three (AC 7). The rows come back newest first,
 * which is what `failure_run` needs, and the other two are `some()` over the
 * same array.
 *
 * 🔴 **An account with no past is not suspicious — it is new** (AC 5). Every
 * signal here is "unlike this account's history", so an account with no history
 * has nothing to be unlike. Without this the feature challenges every
 * first-ever sign-in, which is every user, once — and a security feature that
 * greets people by doubting them is one an instance turns off in week one.
 */
export async function evaluateSignals(attempt: AttemptFacts): Promise<SignalKey[]> {
  // Only a SUCCESS is evaluated. A failure that fired signals would be noise:
  // the interesting question is whether the person who got in looks like the
  // account's owner, and a failed attempt did not get in.
  if (!attempt.success) return [];

  const since = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  // 🔴 `id` is the tiebreaker, and it is what makes this signal reproducible
  // (#759). `created_at` is `TIMESTAMP(3)` defaulting to `CURRENT_TIMESTAMP`, so
  // attempts written inside one millisecond TIE — and a single non-unique sort
  // key leaves the order of tied rows entirely to the query plan. Demonstrated:
  // over 301 tied rows the same `ORDER BY created_at DESC` returns a failure at
  // the head under a sequential scan and a SUCCESS at the head under an index
  // scan.
  //
  // `failure_run` counts a run at the HEAD of this list, so a tied success
  // sorting to the front breaks a run that really happened and the signal does
  // not fire. That is a security control failing open on a loaded machine, and
  // leaving an attempt recorded with no signals — which reads exactly like a
  // sign-in that looked ordinary.
  //
  // A cuid carries its creation time in its prefix and a counter after it, so
  // within the millisecond that ties two rows it still orders them as they were
  // written — and being unique, it makes the sort TOTAL, which is the property
  // that matters. `new_ip` and `new_device` are `some()` over the whole window
  // and never depended on the order.
  const history = await prisma.loginAttempt.findMany({
    where: { userId: attempt.userId, createdAt: { gte: since } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: LOOKBACK_ROWS,
    select: { success: true, ipAddress: true, userAgent: true },
  });

  // AC 5, and it is first because everything below it would fire on an empty
  // history: an address nobody has used, a browser nobody has used, and a run
  // of zero failures are all trivially true of an account that has never signed
  // in.
  if (history.length === 0) return [];

  const fired: SignalKey[] = [];

  if (
    attempt.ipAddress &&
    !history.some((row) => row.success && row.ipAddress === attempt.ipAddress)
  ) {
    fired.push("new_ip");
  }
  if (attempt.userAgent && !history.some((row) => row.userAgent === attempt.userAgent)) {
    fired.push("new_device");
  }

  // The run immediately BEFORE this success, which is what "a run of failures
  // followed by a success" means. A count of failures anywhere in the window
  // would fire for an account that fumbled its password last Tuesday and signed
  // in cleanly today.
  let run = 0;
  for (const row of history) {
    if (row.success) break;
    run += 1;
  }
  if (run >= FAILURE_RUN_LENGTH) fired.push("failure_run");

  return fired;
}
