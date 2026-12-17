import { StepUpRequiredError } from "../../utils/app-error.js";
import { userRequiresSecondFactor } from "./two-factor-login.service.js";

/**
 * A change to the factors of an account that already has one needs a fresh
 * step-up (F-006, F-009).
 *
 * Adding the FIRST factor asks nothing more than the session: the account had
 * no second door, and making it ask for proof it cannot give would leave a
 * passwordless account no way to protect itself. Once a factor exists, setting
 * up an authenticator replaces its secret and every recovery code, and adding or
 * removing a passkey changes what the second step accepts. Done from an open
 * session with no proof, that let whoever held the session swap the owner's
 * factors for their own. The step-up asks for the factor already there.
 *
 * The verdict is the controller's, read where the request is (cookie or
 * `X-Step-Up-Token`); the service is handed a boolean, never a token.
 */
export async function assertFactorChangeProven(
  user: Parameters<typeof userRequiresSecondFactor>[0],
  stepUpVerified: boolean,
): Promise<void> {
  if (stepUpVerified) return;
  if (await userRequiresSecondFactor(user)) throw new StepUpRequiredError();
}
