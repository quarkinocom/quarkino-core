import {
  ACCOUNT_PROVISION,
  ADDRESS_PROVED,
  SIGN_IN_COMPLETE,
  type CompleteSignIn,
  type NewAccount,
  type ProveAddress,
  type ProvedAddress,
  type ProvisionAccount,
  type SignIn,
} from "../../modules/kernel/public/accounts.js";
import { logger } from "../../lib/logger.js";
import { decorated } from "../decoration/registry.js";

/**
 * The kernel's calls at two moments on an account's way in (M76 T76.2), which
 * the composed modules wrap: `modules/kernel/public/accounts.ts` says why each
 * is synchronous. The kernel's own part of both is nothing, so where no module
 * is composed each is a resolved promise after one map lookup.
 *
 * 🔴 Neither lets a module's failure through (#1332). Both run after the door
 * has done its work: the account's row is written and the one-time code spent,
 * or the session issued and its cookies set. A throw answered 500 over that,
 * and an operator retrying a create met a 409 for the account they had been
 * told was not made. A reaction cannot undo what the door did, so its failure
 * is logged against the account and the door answers; a module that must hold
 * a record for every account ensures it again where it is read, as commerce's
 * wallets do.
 */

const givesNothing: ProvisionAccount = async () => {};
const doesNothingMore: CompleteSignIn = async () => {};
const attachesNothing: ProveAddress = async () => {};

/** Give a new account what the composed modules keep for every account (M29 T29.17's wallets). */
export async function provisionAccount(account: NewAccount): Promise<void> {
  try {
    await decorated(ACCOUNT_PROVISION, givesNothing)(account);
  } catch (error) {
    (account.logger ?? logger).warn(
      { err: error, userId: account.userId },
      "a new account's provisioning failed; the account stands",
    );
  }
}

/** What else a sign-in that issued a session does (M44 T44.1d's visit merge). */
export async function signInCompleted(signIn: SignIn): Promise<void> {
  try {
    await decorated(SIGN_IN_COMPLETE, doesNothingMore)(signIn);
  } catch (error) {
    logger.warn(
      { err: error, userId: signIn.userId },
      "a module's reaction to a sign-in failed; the session stands",
    );
  }
}

/** What a module attaches to an account once an address is proved for it (F-262, F-263). */
export async function addressProved(proof: ProvedAddress): Promise<void> {
  try {
    await decorated(ADDRESS_PROVED, attachesNothing)(proof);
  } catch (error) {
    logger.warn(
      { err: error, userId: proof.userId },
      "a module's reaction to a proved address failed; the sign-in stands",
    );
  }
}
