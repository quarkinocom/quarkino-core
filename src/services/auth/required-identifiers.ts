/**
 * What an account must have, and who checks it (M80 T80.16).
 *
 * "In different scenarios the email may be required, or the mobile number, or
 * both. A project may not need to collect an email at all." So which identifier
 * an account must carry is the instance's configuration
 * (`auth_required_identifiers`), and the default is what the schema used to
 * say: an email.
 *
 * Two kinds of door make an account, and they are held to the rule differently
 * because they know different things:
 *
 * - **An operator's door** (the panel's create and edit, the order desk, an
 *   import, a recipe) is handed the whole account at once, so it is refused
 *   unless every required identifier is there.
 * - **A self-service door** (a sign-in code, Google) proves ONE identifier, and
 *   that is all it can vouch for. It makes the account when the identifier it
 *   proved is one the instance requires, and the account says what it still
 *   lacks (`missingIdentifiers` on the profile) so the client asks for it. A
 *   door proving something the instance does not require makes no account:
 *   an instance that wants phone numbers does not grow email-only accounts
 *   through the Google button.
 *
 * Whatever is configured, an account keeps at least one of an email address, a
 * phone number and an outside identity (M81 T81.11). One with none of the
 * three can be neither written to nor signed in to by anything it remembers.
 * An account that started from an identity has no email and no phone on its
 * first day: it reports what the instance requires as `missingIdentifiers`,
 * and the door that made it (a module, through `identityApi`) is held to the
 * operator's own list and not to `assertDoorMayCreateBy`.
 *
 * Nothing here refuses a READ. Tightening the setting leaves existing accounts
 * working and reports what they lack.
 */

import { ValidationError } from "../../utils/app-error.js";
import { countIdentitiesOfUser } from "../../repositories/identity/external-identity.repository.js";
import { requiredIdentifiers, type RequiredIdentifier } from "../settings/auth-settings.js";

interface Held {
  email: string | null | undefined;
  phone: string | null | undefined;
}

/** Which of the required identifiers this account does not have. */
export function missingIdentifiers(
  required: readonly RequiredIdentifier[],
  account: Held,
): RequiredIdentifier[] {
  return required.filter((key) => !account[key]);
}

/** The same, read against the instance's setting. */
export async function missingIdentifiersOf(account: Held): Promise<RequiredIdentifier[]> {
  return missingIdentifiers(await requiredIdentifiers(), account);
}

/**
 * Refuse an account an operator's door would leave short.
 *
 * Called with the account AS IT WOULD BE after the write, by a create and by
 * any edit that removes an identifier. An edit names the account and what it
 * removes, so that an outside identity the account holds counts as what is
 * left of it (M81 T81.11); a create has none yet.
 *
 * An account that started from an identity may lack an identifier the instance
 * requires from its first day. Removing its OTHER one is then not what leaves
 * it short: it is refused only where the identifier being removed is itself
 * required, which is changed and never removed, as for every account.
 */
export async function assertHoldsRequiredIdentifiers(
  account: Held & { edit?: { userId: string; removing: RequiredIdentifier } },
): Promise<void> {
  const { edit } = account;
  if (edit && !account.email && !account.phone) {
    if ((await countIdentitiesOfUser(edit.userId)) > 0) {
      if (!(await requiredIdentifiers()).includes(edit.removing)) return;
      if (edit.removing === "email") {
        throw new ValidationError(
          { email: "account.email_required" },
          { messageKey: "account.email_required" },
        );
      }
      throw new ValidationError(
        { phone: "account.phone_required" },
        { messageKey: "account.phone_required" },
      );
    }
  }
  const missing = await missingIdentifiersOf(account);
  if (missing.includes("email")) {
    throw new ValidationError(
      { email: "account.email_required" },
      { messageKey: "account.email_required" },
    );
  }
  if (missing.includes("phone")) {
    throw new ValidationError(
      { phone: "account.phone_required" },
      { messageKey: "account.phone_required" },
    );
  }
  if (!account.email && !account.phone) {
    throw new ValidationError(
      { email: "account.identifier_required" },
      { messageKey: "account.identifier_required" },
    );
  }
}

/**
 * Refuse a self-service door that would make an account out of an identifier
 * this instance does not require. An EXISTING account is never refused here:
 * the caller asks only when it is about to create one.
 */
export async function assertDoorMayCreateBy(proved: RequiredIdentifier): Promise<void> {
  const required = await requiredIdentifiers();
  if (required.includes(proved)) return;
  if (proved === "email") {
    throw new ValidationError(
      { phone: "account.phone_required" },
      { messageKey: "account.phone_required" },
    );
  }
  throw new ValidationError(
    { email: "account.email_required" },
    { messageKey: "account.email_required" },
  );
}
