import type { FastifyInstance } from "fastify";
import {
  deleteMyIdentity,
  getMyIdentities,
} from "../../controllers/account/identity.controller.js";
import {
  identityProviderParamsSchema,
  myIdentitiesResponseSchema,
} from "../../models/account/identity.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * A person's outside identities (M81 T81.11): which other systems know them
 * as this account, and the way to take one away.
 *
 * ## There is no way to ADD one here
 *
 * An identity is linked by the module that talks to the other system, after it
 * has verified there who it is talking to (`identityApi.link`). A route that
 * took a provider and a subject from a signed-in person would let anybody
 * claim to be anybody on a messenger.
 *
 * ## Removing one is not behind a step-up
 *
 * It is the safe direction, as cancelling a phone change is: it takes a way
 * into the account away. What it must not do is take the LAST one, and that is
 * the 409.
 */
export default function identityRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/identities",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "List the other systems that know me as this account",
        operationId: "listMyIdentities",
        description:
          "The person's outside identities, oldest first: the provider, its name, when it was " +
          "linked and when the provider last spoke for them. The provider's own id for the " +
          "person is not in the answer; the data export carries it.",
        "x-stability": "experimental",
        security: [{ cookieAuth: [] }],
        response: { 200: myIdentitiesResponseSchema, 401: errorRef },
      },
    },
    getMyIdentities,
  );

  fastify.delete<{ Params: { provider: string } }>(
    "/identities/:provider",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Unlink one of my outside identities",
        operationId: "unlinkMyIdentity",
        description:
          "Removes the identity of that provider from the account and answers what is left. 404 " +
          "`identity.not_linked` where the account has none of that provider. 409 " +
          "`identity.last_identifier` where the account has no email address, no phone number " +
          "and no other identity: add one of them first.",
        "x-stability": "experimental",
        security: [{ cookieAuth: [] }],
        params: identityProviderParamsSchema,
        response: {
          200: myIdentitiesResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteMyIdentity,
  );
}
