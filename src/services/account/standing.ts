import {
  ACCOUNT_STANDING_CHANGE,
  type AccountStandingChange,
  type AfterStandingChange,
  type PrepareStandingChange,
} from "../../modules/kernel/public/account-standing.js";
import { logger } from "../../lib/logger.js";
import { decorated } from "../decoration/registry.js";

/**
 * The kernel's call around a change of an account's standing (#251): every
 * door that deactivates, reactivates or erases an account asks before
 * its write and runs the answer after its commit. Where no module wraps the
 * point, both are a resolved promise.
 */
const nothingAfter: AfterStandingChange = async () => {};
const preparesNothing: PrepareStandingChange = () => Promise.resolve(nothingAfter);

/**
 * Ask the composed modules what to do about an account whose standing is
 * about to change (#251), before the write. The answer is run after the commit
 * with {@link standingChanged}. A module's failure at either moment is logged
 * and the change stands.
 */
export async function standingChanging(
  change: AccountStandingChange,
): Promise<AfterStandingChange> {
  try {
    return await decorated(ACCOUNT_STANDING_CHANGE, preparesNothing)(change);
  } catch (error) {
    logger.warn(
      { err: error, userId: change.userId, change: change.change },
      "a module could not prepare for an account's change of standing; the change stands",
    );
    return nothingAfter;
  }
}

/** Run, after the commit, what {@link standingChanging} answered. */
export async function standingChanged(
  after: AfterStandingChange,
  change: AccountStandingChange,
): Promise<void> {
  try {
    await after();
  } catch (error) {
    logger.warn(
      { err: error, userId: change.userId, change: change.change },
      "a module's reaction to an account's change of standing failed; the change stands",
    );
  }
}
