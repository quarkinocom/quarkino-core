import { defineDecorator } from "../decoration/define.js";
import { SIGN_IN_COMPLETE } from "../../modules/kernel/public/accounts.js";
import { enqueueVisitMerge } from "./visit.service.js";

/**
 * The reads this visitor made before signing in are theirs (M44 T44.1d; a
 * decorator of the kernel's `kernel.auth.signIn` since M76 T76.2).
 *
 * The sign-in controller enqueued the merge itself, once, where a session is
 * issued. It now calls the kernel's point and names no visit. Unchanged:
 * enqueued and not awaited for its result, so it can neither slow a sign-in
 * nor fail one; the worker recomputes the visitor's key from the address under
 * the current salt, and nothing stores the address.
 */
export const visitsFollowTheSignIn = defineDecorator(SIGN_IN_COMPLETE, {
  key: "content.visit-merge",
  order: 100,
  decorate: (inner) => async (signIn) => {
    await inner(signIn);
    await enqueueVisitMerge({ userId: signIn.userId, address: signIn.address });
  },
});
