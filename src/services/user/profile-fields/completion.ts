import { effectiveProfileFields } from "./values.js";
import { findUserById } from "../../../repositories/user/user.repository.js";

/**
 * How complete is this person's profile (M58 T58.6, #174).
 *
 * It used to be four hardcoded booleans — `firstName`, `lastName`, `email` and
 * **whether the user has a case** — which could not follow a white-label
 * instance that defines its own profile fields, and which capped a complete
 * profile at 75% for anybody who had not opened a case.
 *
 * ## The denominator is what this task is about
 *
 * Completeness is computed from the fields this person is actually ASKED and
 * actually OBLIGED to answer, which is what `effectiveProfileFields` already
 * resolves: presence by role and surface, obligation by `isRequired` or a role
 * that requires it. Both of the task's subtler acceptance criteria fall out of
 * that one choice rather than needing rules of their own:
 *
 *   - AC 4 — a field the person cannot fill must not make 100% unreachable. On
 *     this surface "cannot fill" means "was not asked", and a field they were
 *     not asked is not in the effective set, so it never reaches the
 *     denominator. (Profile fields carry no T58.2 condition today; when they
 *     do, it is excluded at this same line for the same reason.)
 *
 *   - 🔒 AC 3 — a field the actor may not read must not count against them,
 *     because a percentage that moved with it would be an ORACLE for the
 *     field's existence and its emptiness. Same answer, same line: presence is
 *     resolved before anything is counted, and nothing here can see a field the
 *     person was not asked.
 *
 * ## AC 6 — the "has a case" signal is REMOVED, and the account basics are kept
 *
 * A case is not a profile field. Counting one meant a person who had filled in
 * every question they were asked was shown 75%, with no way to reach 100 except
 * to start a legal matter — which is a nudge disguised as a measurement.
 *
 * The three account columns stay, as a NAMED component rather than as three
 * booleans in a list: every instance has them, they are on `users` rather than
 * in `metadata`, and without them a fresh instance with no profile fields would
 * score everybody 100 and the widget would mean nothing.
 */

/** The account columns every instance has. Named, so removing one is a decision. */
export const ACCOUNT_COMPONENTS = ["firstName", "lastName", "email"] as const;

export interface ProfileCompletion {
  percent: number;
}

function isAnswered(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

export async function computeProfileCompletion(userId: string): Promise<ProfileCompletion> {
  const [user, effective] = await Promise.all([
    findUserById(userId),
    // The person's own profile surface — an operator's extra questions are not
    // this person's to answer, and counting them would make somebody else's
    // form the reason their bar is short.
    effectiveProfileFields(userId, "profile"),
  ]);

  const metadata = (user?.metadata ?? {}) as Record<string, unknown>;
  const signals: boolean[] = ACCOUNT_COMPONENTS.map((column) => isAnswered(user?.[column]));

  for (const { definition, required } of effective) {
    // Only the OBLIGED ones. An optional question left blank is a complete
    // profile — that is what optional means — and counting it would make the
    // number go down when an instance adds a field nobody has to answer.
    if (!required) continue;
    signals.push(isAnswered(metadata[definition.key]));
  }

  // AC 5. `signals` always holds the three account components, so this is
  // unreachable today and is written anyway: the day somebody makes the account
  // components configurable, an empty list must answer 100 rather than NaN.
  if (signals.length === 0) return { percent: 100 };

  const filled = signals.filter(Boolean).length;
  return { percent: Math.round((filled / signals.length) * 100) };
}
