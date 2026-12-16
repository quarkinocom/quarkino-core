import { defineDecorator } from "../decoration/define.js";
import { ACCOUNT_PROVISION } from "../../modules/kernel/public/accounts.js";
import { provisionWalletsForUser } from "./wallet.service.js";

/**
 * A new account's wallets (M29 T29.17; a decorator of the kernel's
 * `kernel.account.provision` since M76 T76.2).
 *
 * The owner's rule: while the wallet is on, a user is never left without one,
 * so an account is provisioned where it is created, and every wallet read
 * provisions again as the backstop. The three doors that create an account
 * called `provisionWalletsForUser` themselves; they now call the kernel's point
 * and name no wallet, which is what commerce being a module means.
 *
 * Unchanged: after the account's row is written, before the door answers,
 * best-effort per currency and idempotent (`ensureWallet` is insert-first on
 * the `(owner_user_id, code)` key), a no-op while the feature is off.
 */
export const walletsForNewAccounts = defineDecorator(ACCOUNT_PROVISION, {
  key: "wallet.new-accounts",
  order: 100,
  decorate: (inner) => async (account) => {
    await inner(account);
    await provisionWalletsForUser(account.userId, { logger: account.logger });
  },
});
