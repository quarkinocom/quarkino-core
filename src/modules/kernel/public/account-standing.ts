import { defineDecoratable } from "../../../services/decoration/define.js";

/** An account whose standing is about to change, and how. */
export interface AccountStandingChange {
  readonly userId: string;
  readonly change: "deactivated" | "reactivated" | "erased";
}

/** What runs once the change has committed. */
export type AfterStandingChange = () => Promise<void>;

export type PrepareStandingChange = (change: AccountStandingChange) => Promise<AfterStandingChange>;

/**
 * An account is about to be deactivated, reactivated or erased (#251). Called
 * BEFORE the write, so a module can read what the account holds while it still
 * does (an erasure deletes the posts); the function it answers runs AFTER the
 * commit, so what it refreshes is read in the new state. The kernel does
 * nothing at either moment; engagement collects the entries carrying the
 * account's public posts and refreshes their pages. A decorator calls what it
 * wraps and answers a function that calls what that answered. Neither moment
 * fails the change: the kernel logs a throw and the change stands.
 */
export const ACCOUNT_STANDING_CHANGE = defineDecoratable<PrepareStandingChange>({
  id: "kernel.account.standingChange",
  since: "1.0.0",
  contractTest: "test/contract/account-points.test.ts",
  description:
    "An account is about to be deactivated, reactivated or erased: before the write a module reads what the account holds, and the function it answers runs after the commit. The kernel does nothing; engagement refreshes the pages that showed the account's posts.",
});
