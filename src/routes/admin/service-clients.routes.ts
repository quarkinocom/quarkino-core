import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  deleteServiceClientKey,
  getServiceClientById,
  getServiceClients,
  patchServiceClient,
  postServiceClient,
  postServiceClientKey,
} from "../../controllers/admin/service-client.controller.js";
import {
  createServiceClientBodySchema,
  issueServiceClientKeyBodySchema,
  issuedServiceClientKeyResponseSchema,
  serviceClientIdParamsSchema,
  serviceClientKeyParamsSchema,
  serviceClientKeyResponseSchema,
  serviceClientListQuerySchema,
  serviceClientListResponseSchema,
  serviceClientResponseSchema,
  updateServiceClientBodySchema,
} from "../../models/admin/service-client.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";
import type {
  CreateServiceClientInput,
  IssueKeyInput,
  UpdateServiceClientInput,
} from "../../services/clients/service-clients.js";
import type { ListQueryInput } from "../../utils/list-query.js";

const tag = "admin-service-clients";
const sec = [{ cookieAuth: [] }];

const STABILITY = "experimental";

/**
 * The callers that are not people, at the desk (M81 T81.13, D81.11).
 *
 * Behind `service_clients:manage`, which the developer and the super-admin
 * hold and no operational role does. Every WRITE also asks for a fresh
 * step-up, whatever the instance's 2FA policy says: creating a client, giving
 * it a scope, or issuing a key mints a credential that outlives the session
 * that made it, and an unattended browser must not be able to do that. The two
 * reads do not: they show configuration and prefixes, and no credential.
 */
export default function adminServiceClientRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const freshStepUp = buildFreshStepUpGuard(fastify);
  fastify.get<{ Querystring: ListQueryInput }>(
    "/",
    {
      onRequest: fastify.requirePermission("service_clients.list", "GET /admin/service-clients"),
      config: { listCounts: { withLiveKeys: { keys: "live" }, withoutLiveKeys: { keys: "none" } } },
      schema: {
        tags: [tag],
        summary: "List service clients (paginated)",
        operationId: "listServiceClients",
        description:
          "The outside services that call this API with a key of their own, each with how many " +
          "of its keys are live. `availableScopes` is every scope a client can be given here: " +
          "the ones this instance's modules declare. No key is in this response, by prefix or " +
          "otherwise.",
        "x-stability": STABILITY,
        security: sec,
        querystring: serviceClientListQuerySchema,
        response: {
          200: serviceClientListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getServiceClients,
  );

  fastify.post<{ Body: CreateServiceClientInput }>(
    "/",
    {
      onRequest: [
        ...instanceWrite(fastify, "service_clients.create", "POST /admin/service-clients"),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Create a service client",
        operationId: "createServiceClient",
        description:
          "A client has no key when it is made: issue one with `POST /{id}/keys`. Its scopes " +
          "come from `availableScopes` only (422 `service_client.scope_unknown`), its address " +
          "ranges are CIDR (422 `service_client.address_invalid`), and its `key` is a slug no " +
          "other client has (409 `service_client.key_taken`). Requires a FRESH step-up.",
        "x-stability": STABILITY,
        security: sec,
        body: createServiceClientBodySchema,
        response: {
          201: serviceClientResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postServiceClient,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.requirePermission(
        "service_clients.view",
        "GET /admin/service-clients/:id",
      ),
      schema: {
        tags: [tag],
        summary: "Read a service client and its keys",
        operationId: "getServiceClient",
        description:
          "The client and every key it has had, newest first. A key is named by its prefix, " +
          "which is public; its secret was shown once, when it was issued, and is not held.",
        "x-stability": STABILITY,
        security: sec,
        params: serviceClientIdParamsSchema,
        response: {
          200: serviceClientResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getServiceClientById,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateServiceClientInput }>(
    "/:id",
    {
      onRequest: [
        ...instanceWrite(fastify, "service_clients.edit", "PATCH /admin/service-clients/:id"),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Change a service client",
        operationId: "updateServiceClient",
        description:
          "Its name, description, scopes, address ranges, rate and status. A change takes " +
          "effect on the client's next request. `status: DISABLED` refuses every key of the " +
          "client and revokes none. The slug is not changed: audit entries name the client by " +
          "it. Requires a FRESH step-up.",
        "x-stability": STABILITY,
        security: sec,
        params: serviceClientIdParamsSchema,
        body: updateServiceClientBodySchema,
        response: {
          200: serviceClientResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchServiceClient,
  );

  fastify.post<{ Params: { id: string }; Body: IssueKeyInput }>(
    "/:id/keys",
    {
      onRequest: [
        ...instanceWrite(fastify, "service_clients.edit", "POST /admin/service-clients/:id/keys"),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Issue a key (answered once)",
        operationId: "issueServiceClientKey",
        description:
          "Answers the whole key, `qsk_<prefix>_<secret>`, and **this response is the only " +
          "place it ever appears**: the instance keeps a hash of the secret. A client has at " +
          "most two live keys (409 `service_client.key_limit`), so a key is rotated with an " +
          "overlap: issue the second, move the service to it, revoke the first. Sent with " +
          "`Cache-Control: no-store`. Requires a FRESH step-up.",
        "x-stability": STABILITY,
        security: sec,
        params: serviceClientIdParamsSchema,
        body: issueServiceClientKeyBodySchema,
        response: {
          201: issuedServiceClientKeyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postServiceClientKey,
  );

  fastify.delete<{ Params: { id: string; keyId: string } }>(
    "/:id/keys/:keyId",
    {
      onRequest: [
        ...instanceWrite(
          fastify,
          "service_clients.edit",
          "DELETE /admin/service-clients/:id/keys/:keyId",
        ),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Revoke a key",
        operationId: "revokeServiceClientKey",
        description:
          "The key is refused from the next request. The row is kept as history, and its " +
          "prefix is never issued again. Asked again, it answers the key as it stands. " +
          "Requires a FRESH step-up.",
        "x-stability": STABILITY,
        security: sec,
        params: serviceClientKeyParamsSchema,
        response: {
          200: serviceClientKeyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteServiceClientKey,
  );
}
