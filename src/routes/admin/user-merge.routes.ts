import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import { absorbUser } from "../../controllers/user/admin-user.controller.js";
import { userIdParamsSchema } from "../../models/admin/impersonation.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  absorbUserBodySchema,
  absorbUserResponseSchema,
} from "../../models/user/admin-user.schemas.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";

/**
 * One account from two, at the desk (M81 T81.12, D81.10).
 *
 * A file of its own beside `users.routes.ts`, as the support session's is: the
 * act is not part of administering one account, it ends one.
 */
export default function adminUserMergeRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  // M81 T81.12: one account from two. Its own permission, which `users:manage`
  // does not reach, and a FRESH step-up whatever the instance's 2FA policy
  // says: it moves a person's orders and balance, ends an account, and is not
  // undone, so an unattended session must not be able to start it.
  fastify.post<{
    Params: { id: string };
    Body: { fromUserId: string; reason: string; dryRun?: boolean };
  }>(
    "/users/:id/absorb",
    {
      onRequest: [
        fastify.requirePermission("user_merges.create", "POST /admin/users/:id/absorb"),
        instanceOnly("user_merges.create", "user.instance_only"),
        buildFreshStepUpGuard(fastify),
      ],
      schema: {
        tags: ["admin-users"],
        summary: "Absorb another account into this one (not undone)",
        operationId: "absorbUser",
        description:
          "The account in the path absorbs `fromUserId`: what is that person's moves to it (a " +
          "balance through the wallet's ledger, as a pair of entries), and the absorbed account " +
          "is closed for good and names its survivor. One transaction; audited with both ids, " +
          "the operator and the reason; there is no un-merge. Requires `users:merge` and a FRESH " +
          "step-up. 403 `account.merge_refused` for the operator's own account, an administrator " +
          "on either side, a closed account, or accounts of different organisations. 409 " +
          "`account.merge_blocked` while something stands in the way that can be cleared (a hold " +
          "on a balance, a frozen wallet): nothing was changed. Asked again for the same pair, it " +
          "answers `absorbed: false` and writes nothing. With `dryRun` the merge is run and rolled " +
          "back: the answer is what it would move, or the refusal it would meet, and nothing is " +
          "changed and nobody told.",
        security: [{ cookieAuth: [] }],
        params: userIdParamsSchema,
        body: absorbUserBodySchema,
        response: {
          200: absorbUserResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    absorbUser,
  );
}
