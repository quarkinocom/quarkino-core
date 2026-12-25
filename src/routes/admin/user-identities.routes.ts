import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import { deleteUserIdentity } from "../../controllers/account/identity.controller.js";
import {
  myIdentitiesResponseSchema,
  userIdentityParamsSchema,
} from "../../models/account/identity.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/** A customer's outside identities, as an operator may act on them (D13 of #1470). */
export default function adminUserIdentityRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.delete<{ Params: { id: string; provider: string } }>(
    "/users/:id/identities/:provider",
    {
      onRequest: [
        fastify.requirePermission("users.edit", "DELETE /admin/users/:id/identities/:provider"),
        instanceOnly("users.edit", "user.instance_only"),
      ],
      schema: {
        tags: ["admin-users"],
        summary: "Unlink one of this account's outside identities",
        operationId: "unlinkUserIdentity",
        description:
          "Takes the identity of that provider off the account and answers what is left; the " +
          "identities themselves are in `GET /admin/users/{id}`. For somebody who lost their " +
          "messenger account. 404 `identity.not_linked` where the account has none of that " +
          "provider, 409 `identity.last_identifier` where nothing else is left to reach the " +
          "person by. There is no way to LINK one here: an identity is linked by the module " +
          "that verified it with the other system, and an operator's word is not that. An " +
          "account that holds a role is refused (403 " +
          "`role.cannot_act_on_role_at_or_above_your_level`) unless the caller outranks every " +
          "role it holds, or the account is the caller's own.",
        "x-stability": "experimental",
        security: [{ cookieAuth: [] }],
        params: userIdentityParamsSchema,
        response: {
          200: myIdentitiesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteUserIdentity,
  );
}
