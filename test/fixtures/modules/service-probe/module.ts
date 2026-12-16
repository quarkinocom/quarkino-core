import type { FastifyInstance, FastifyRequest } from "fastify";
import { errorRef } from "../../../../src/models/common.schemas.js";
import { defineModule } from "../../../../src/modules/define.js";
import { defineAuditAction } from "../../../../src/services/audit/define.js";
import { recordAudit } from "../../../../src/services/audit/audit.service.js";
import { defineClientScope } from "../../../../src/services/clients/define.js";

/**
 * A project's module that an outside service calls (M81 T81.13): what the
 * fourth route scope asks of a module that is not the core's.
 *
 * Two scopes, `service_probe:read` and `service_probe:write`, and a route
 * behind each. The read answers who the request was resolved as, which is how
 * a test sees `request.client` and the absence of `request.user` from outside.
 * The write records an audit entry WITHOUT naming an actor, as a writer that
 * knows nothing of service clients would, and honours `Idempotency-Key`.
 */

export const probeRead = defineClientScope({
  key: "service_probe:read",
  label: "Read probes",
  description: "Read the probe module's records.",
});
export const probeWrite = defineClientScope({
  key: "service_probe:write",
  label: "Write probes",
  description: "Create the probe module's records.",
});

export const PROBE_WRITTEN = defineAuditAction({
  key: "service_probe.probe.written",
  label: "Service probe written",
});

/** How many times the write's handler ran, so a replay is told from a second write. */
export const probeWrites = { count: 0 };

const whoamiResponse = {
  type: "object",
  additionalProperties: false,
  required: ["client", "hasUser"],
  properties: {
    client: {
      type: "object",
      additionalProperties: false,
      required: ["id", "key", "scopes"],
      properties: {
        id: { type: "string" },
        key: { type: "string" },
        scopes: { type: "array", items: { type: "string" } },
      },
    },
    hasUser: { type: "boolean" },
  },
} as const;

const writeBody = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: { name: { type: "string", minLength: 1, maxLength: 40 } },
} as const;

const writeResponse = {
  type: "object",
  additionalProperties: false,
  required: ["name", "writes"],
  properties: { name: { type: "string" }, writes: { type: "integer" } },
} as const;

async function probeServiceRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/whoami",
    {
      onRequest: fastify.requireScope(probeRead.key),
      schema: {
        tags: ["service-probe"],
        summary: "Answer who the key resolved as",
        operationId: "serviceProbeWhoami",
        response: { 200: whoamiResponse, 401: errorRef, 403: errorRef, 429: errorRef },
      },
    },

    async (request) => ({
      client: {
        id: request.client!.id,
        key: request.client!.key,
        scopes: [...request.client!.scopes],
      },
      hasUser: (request as { user?: unknown }).user !== undefined && request.user !== null,
    }),
  );

  fastify.post(
    "/writes",
    {
      onRequest: fastify.requireScope(probeWrite.key),
      config: { idempotency: { required: false } },
      schema: {
        tags: ["service-probe"],
        summary: "Write once, and record who did",
        operationId: "serviceProbeWrite",
        body: writeBody,
        response: {
          201: writeResponse,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    async (request: FastifyRequest<{ Body: { name: string } }>, reply) => {
      probeWrites.count += 1;
      // No `actorId`: the writer does not know what kind of caller it serves.
      await recordAudit(
        { action: PROBE_WRITTEN.key, targetType: "service_probe", targetId: request.body.name },
        request.log,
      );
      return reply.code(201).send({ name: request.body.name, writes: probeWrites.count });
    },
  );
}

export const serviceProbeModule = defineModule({
  id: "service_probe",
  label: "Service probe",
  description: "A module with routes an outside service calls, used by the service-client tests.",
  dependsOn: [],
  routes: [{ scope: "service", prefix: "/probe", plugin: probeServiceRoutes }],
  contributes: { clientScopes: [probeRead, probeWrite], auditActions: [PROBE_WRITTEN] },
});

/**
 * The same module with a third route its author forgot to put behind a scope.
 * An app composed with it must not start.
 */
export const forgetfulServiceModule = defineModule({
  id: "service_probe",
  label: "Service probe",
  description: "A module whose service route names no scope, to be refused.",
  dependsOn: [],
  routes: [
    {
      scope: "service",
      prefix: "/probe",

      plugin: async function forgetfulRoutes(fastify: FastifyInstance) {
        fastify.get("/open", () => ({ open: true }));
      },
    },
  ],
  contributes: { clientScopes: [probeRead] },
});

/** And one whose route requires a scope nobody declares: no client could be given it. */
export const undeclaredScopeModule = defineModule({
  id: "service_probe",
  label: "Service probe",
  description: "A module whose service route requires a scope it never declared, to be refused.",
  dependsOn: [],
  routes: [
    {
      scope: "service",
      prefix: "/probe",

      plugin: async function undeclaredRoutes(fastify: FastifyInstance) {
        fastify.get("/ghost", { onRequest: fastify.requireScope("service_probe:ghost") }, () => ({
          ghost: true,
        }));
      },
    },
  ],
  contributes: { clientScopes: [probeRead] },
});
