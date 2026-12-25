import { balancesOfOwner } from "../../repositories/wallet/wallet.repository.js";
import { definePersonSummary } from "../user/person-summary.js";

/**
 * What a person's wallets hold, beside their account (#222): one balance per
 * currency, added up over their wallets of it. Behind the permission their
 * wallet page asks for. A wallet belongs to a person and to no organisation.
 */
export const balancesOfPerson = definePersonSummary({
  key: "wallet.balances",
  permission: "users.view",
  // A wallet is the instance's money, whichever organisation it is spent in.
  instanceWide: true,
  forPerson: async (userId) => ({ balances: await balancesOfOwner(userId) }),
});
