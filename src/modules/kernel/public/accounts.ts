import type { FastifyBaseLogger } from "fastify";
import { defineDecoratable } from "../../../services/decoration/define.js";
import {
  absorbAccounts,
  type AbsorbInput,
  type AbsorbResult,
  type MergeActor,
} from "../../../services/account/merge/absorb.js";

/**
 * Two moments on an account's way in, as a module reacts to them (M76 T76.2).
 * Part of the kernel's public entry: a module wraps `ProvisionAccount` or
 * `CompleteSignIn` from these types alone, as commerce does to give a new
 * account its wallets and content does to attribute a visitor's reads.
 *
 * Both are reactions, rung 1 of the override ladder, placed on rung 4 because
 * rung 1 is T76.3's events, which are after commit and not built. Each stays
 * synchronous for its own reason, which T76.3 has to answer before it takes
 * either (D76.10):
 *
 * - **a new account's provisioning** runs before the door that created the
 *   account answers, because the owner's rule is that a user is never left
 *   without a wallet while the module is on (M29 T29.17). The wallet reads
 *   provision lazily as well, but the liability widget's count and the
 *   personal-data export read the rows as they are, so an event's delivery
 *   delay would be a window those two can see;
 * - **a completed sign-in** hands over the request's address, from which
 *   content recomputes the visitor's key (M44 T44.1d). The address is never
 *   stored (`EntryVisit`'s declaration), so an event written to an outbox table
 *   could not carry it.
 *
 * A decorator calls what it wraps (`assertDecoratorCallsInner`); the kernel's
 * own part of both calls is nothing, so a decorator adds and cannot take away.
 * Neither answers a value, so no decorator can change what the door answers,
 * and neither fails the door: the kernel logs a decorator's throw and the door
 * answers (#1332), since the account or the session already stands.
 */

/** An account whose row has just been written, by whichever door wrote it. */
export interface NewAccount {
  readonly userId: string;
  /** The door's logger, where it has one, which a provisioning failure is logged to. */
  readonly logger?: FastifyBaseLogger;
}

export type ProvisionAccount = (account: NewAccount) => Promise<void>;

/**
 * What a new account is given once its row is written, before the door that
 * wrote it answers: the OTP and Google sign-ups, and an operator's
 * `POST /admin/users/`, alike (AC4 of M29 T29.17 holds the three agreeing).
 */
export const ACCOUNT_PROVISION = defineDecoratable<ProvisionAccount>({
  id: "kernel.account.provision",
  since: "1.0.0",
  contractTest: "test/contract/account-points.test.ts",
  description:
    "What a new account is given once its row is written, before the door that created it answers. The kernel gives it nothing; a module that must never leave an account without its own record adds it here.",
});

/** A sign-in that issued a session: not a refresh, and not a second-factor challenge. */
export interface SignIn {
  readonly userId: string;
  /** The request's address, held in memory for the call and never stored by the kernel. */
  readonly address: string | null;
}

export type CompleteSignIn = (signIn: SignIn) => Promise<void>;

/**
 * What else happens when a sign-in issues a session, after the step-up window
 * opens and before the endpoint answers. A decorator must be as unable to slow
 * a sign-in as to fail one: it enqueues its work rather than doing it.
 */
export const SIGN_IN_COMPLETE = defineDecoratable<CompleteSignIn>({
  id: "kernel.auth.signIn",
  since: "1.0.0",
  contractTest: "test/contract/account-points.test.ts",
  description:
    "What else a sign-in that issued a session does, before the endpoint answers: the kernel does nothing more; a module that attributes what the visitor did before signing in enqueues it here.",
});

/** An address that somebody has just PROVED they receive mail at, and the account it was proved for. */
export interface ProvedAddress {
  readonly userId: string;
  /** Lower-cased, taken from the record that proved it and never from a request body. */
  readonly address: string;
}

export type ProveAddress = (proof: ProvedAddress) => Promise<void>;

/**
 * What else follows from an address being proved (F-262, F-263): the moment a
 * confirm link is followed, a sign-in code sent to it is spent, or Google vouches
 * for it. The kernel attaches the guest's notification history and consent;
 * a module that holds a guest's records by that address (commerce's orders)
 * attaches them here. Reached from one function, from every door that proves an
 * address, so no door can forget it. Idempotent by construction: it only takes
 * what nobody owns yet. A decorator must be unable to fail a sign-in.
 */
export const ADDRESS_PROVED = defineDecoratable<ProveAddress>({
  id: "kernel.account.addressProved",
  since: "1.0.0",
  contractTest: "test/contract/account-points.test.ts",
  description:
    "What else follows when an address is proved for an account: the kernel attaches the guest's deliveries and consent; a module that keeps a guest's records by address (orders) attaches them here, taking only what nobody owns.",
});

// An account about to be deactivated, reactivated or erased (#251).
export {
  ACCOUNT_STANDING_CHANGE,
  type AccountStandingChange,
  type AfterStandingChange,
  type PrepareStandingChange,
} from "./account-standing.js";

// ---------------------------------------------------------------------
// One account from two (M81 T81.12, D81.10)
// ---------------------------------------------------------------------

export {
  defineAccountMergeStep,
  mergeBlocked,
  type AccountMergeStep,
  type MergeContext,
  type MergeDecision,
  type MergeStepNote,
} from "../../../services/account/merge/define.js";
export { moveRowsWhereFree, type MoveWhereFree } from "../../../services/account/merge/move.js";

// ---------------------------------------------------------------------
// A module's section of a person's copy of their data (#182)
// ---------------------------------------------------------------------

export {
  defineExportSectionBuilder,
  type ExportSectionBuilder,
  type ExportSubject,
} from "../../../services/privacy/export-section-builders.js";
export type { AbsorbInput, AbsorbResult, MergeActor };

export interface AccountApi {
  /**
   * Absorb `fromUserId` into `intoUserId`: one account, one balance, one
   * history, in one transaction. Not undone.
   *
   * 🔒 The caller vouches that both accounts are one person's, and says who
   * decided (`actor`) and why (`reason`); both are on the audit entry. A
   * module calls this only for accounts a person PROVED to it, both of them.
   * `docs/identities.md` says what that takes.
   */
  absorb(input: AbsorbInput): Promise<AbsorbResult>;
}

export const accountApi: AccountApi = Object.freeze({
  absorb: (input: AbsorbInput) => absorbAccounts(input),
});
