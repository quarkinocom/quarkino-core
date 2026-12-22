import { defineDecorator } from "../decoration/define.js";
import { ADDRESS_PROVED } from "../../modules/kernel/public/accounts.js";
import { claimGuestOrdersByAddress } from "../../repositories/order/order.repository.js";

/**
 * The orders a guest placed with an address are theirs once they prove it
 * (F-262, F-263; a decorator of the kernel's `kernel.account.addressProved`).
 *
 * Reached from the one function every door that proves an address calls: the
 * confirm link, a sign-in code sent to the address, Google vouching for it. Only
 * orders nobody owns are taken, so it is idempotent and never moves an order from
 * another account.
 */
export const guestOrdersFollowTheAddress = defineDecorator(ADDRESS_PROVED, {
  key: "commerce.guest-orders",
  order: 100,
  decorate: (inner) => async (proof) => {
    await inner(proof);
    await claimGuestOrdersByAddress(proof.address, proof.userId);
  },
});
