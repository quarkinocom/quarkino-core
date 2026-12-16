import { Queue, Worker } from "bullmq";
import type { FastifyInstance } from "fastify";
import { defineFeature } from "../../../../src/services/features/define.js";
import { skipWhenFeatureOff } from "../../../../src/services/features/scheduled-runs.js";
import { defineModule } from "../../../../src/modules/define.js";
import { createRedisConnection } from "../../../../src/lib/queue/connection.js";
import { errorRef } from "../../../../src/models/common.schemas.js";
import { NotFoundError } from "../../../../src/utils/app-error.js";
import { SAMPLE_CAPABILITY, SAMPLE_CONTRIBUTIONS } from "./contributions.js";
import { ERROR_KEYS } from "./error-keys.generated.js";

/**
 * A module that is not in `src/` (M70 T70.8): the proof that one can be ADDED
 * without editing the core, and the template `docs/modules.md` points at.
 *
 * It declares one of everything a module can: a public route behind its own
 * feature, an admin route inside the kernel's `/admin` scope, a worker on a
 * queue of its own, a schedule on that queue, and a lifecycle hook. Nothing
 * here is registered by hand anywhere else: `buildApp({ modules: [..., sampleModule] })`
 * and `startWorker({ modules: [..., sampleModule] })` are all it takes.
 *
 * And one entry in every extension slot but `models` (M72 T72.10,
 * `contributions.ts`): an admin route guarded on its own capability, and a
 * public one refusing in its own messages, are two of them.
 */

/** The queue the sample owns. Not in `QueueName`: a module brings its own. */
export const SAMPLE_QUEUE = "sample-probe";

/** What the sample's worker did, for a test to read. */
export const sampleEvents = {
  processed: [] as Array<{ name: string; data: unknown }>,
  ready: 0,
};

const pingResponse = {
  type: "object",
  required: ["data"],
  properties: {
    data: {
      type: "object",
      required: ["pong"],
      properties: { pong: { type: "boolean" } },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

async function samplePublicRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/ping",
    {
      schema: {
        tags: ["sample"],
        summary: "Answer, to prove a module's public route is composed",
        operationId: "samplePing",
        response: { 200: pingResponse, 404: errorRef },
      },
    },
    async () => ({ data: { pong: true } }),
  );
  fastify.get(
    "/probes/:id",
    {
      schema: {
        tags: ["sample"],
        summary: "Refuse in the sample's own messages, to prove its catalogue is composed",
        operationId: "sampleProbe",
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
          additionalProperties: false,
        },
        response: { 404: errorRef },
      },
    },
    async () => {
      throw new NotFoundError({ messageKey: "sample.probe_not_found" });
    },
  );
}

async function sampleAdminRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  fastify.get(
    "/ping",
    {
      onRequest: fastify.requirePermission("features.list", "features.list"),
      schema: {
        tags: ["sample"],
        summary: "Answer an operator, to prove a module's admin route is composed",
        operationId: "sampleAdminPing",
        security: [{ cookieAuth: [] }],
        response: { 200: pingResponse, 401: errorRef, 403: errorRef },
      },
    },
    async () => ({ data: { pong: true } }),
  );
  fastify.get(
    "/probes",
    {
      onRequest: fastify.requireCapability(SAMPLE_CAPABILITY.key, "GET /admin/sample/probes"),
      schema: {
        tags: ["sample"],
        summary: "Answer the holders of the sample's own capability",
        operationId: "sampleAdminProbes",
        security: [{ cookieAuth: [] }],
        response: { 200: pingResponse, 401: errorRef, 403: errorRef },
      },
    },
    async () => ({ data: { pong: true } }),
  );
}

function startSampleWorker(): Worker {
  return new Worker(
    SAMPLE_QUEUE,
    async (job) => {
      // A scheduled run asks its feature's switch first (M72 T72.9).
      if (await skipWhenFeatureOff(job)) return;
      sampleEvents.processed.push({ name: job.name, data: job.data });
    },
    { connection: createRedisConnection() },
  );
}

async function installSampleSchedule(): Promise<void> {
  const queue = new Queue(SAMPLE_QUEUE, { connection: createRedisConnection() });
  try {
    await queue.upsertJobScheduler("sample-sweep", { every: 60 * 60 * 1000 }, { name: "sweep" });
  } finally {
    await queue.close();
  }
}

export const sampleModule = defineModule({
  id: "sample",
  label: "Sample",
  description: "A module from outside the core, used by the module contract tests.",
  // The keys its own refusals carry, as `npm run gen:error-keys` read them.
  errorKeys: ERROR_KEYS,
  features: [
    defineFeature({
      key: "sample_ping",
      label: "Sample ping",
      description: "The sample module's public route.",
      group: "platform",
      defaultEnabled: true,
    }),
  ],
  routes: [
    { scope: "public", prefix: "/sample", feature: "sample_ping", plugin: samplePublicRoutes },
    { scope: "admin", prefix: "/sample", plugin: sampleAdminRoutes },
  ],
  workers: [{ queue: SAMPLE_QUEUE, start: startSampleWorker }],
  schedules: [
    // The feature it serves: while `sample_ping` is off, a run returns at once.
    {
      key: "sample-sweep",
      queue: SAMPLE_QUEUE,
      install: installSampleSchedule,
      feature: "sample_ping",
    },
  ],
  contributes: SAMPLE_CONTRIBUTIONS,
  lifecycle: {
    onReady() {
      sampleEvents.ready += 1;
    },
  },
});
