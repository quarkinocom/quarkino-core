import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import {
  getFailedJobs,
  getQueues,
  getSystemInfo,
  listExtensionPoints,
  postFailedJobRetry,
} from "../../controllers/admin/system.controller.js";
import {
  errorRef,
  paginationMetaProperties,
  paginationQuerySchema,
} from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * What this instance is running (M74 T74.5, #1149 D7): the build, the schema
 * against it, the modules and what they composed.
 *
 * 🔒 `instance:manage` only, the developer tier a `super_admin` never holds
 * (D74.7): the commit, the Node version and the migration names fingerprint
 * the build. The public `/health` names the version only when the instance
 * says so (`EXPOSE_VERSION`), and never the commit.
 */
const pointKind = {
  type: "string",
  enum: ["slot", "event", "filter", "strategy", "decoratable"],
} as const;

const entriesSchema = {
  type: ["array", "null"],
  items: {
    type: "object",
    required: ["key", "owner"],
    properties: { key: { type: "string" }, owner: { type: "string" } },
  },
} as const;

const queueParam = { type: "string", minLength: 1, maxLength: 64 } as const;

const failedJobSchema = {
  type: "object",
  required: ["id", "name", "attempts", "error", "createdAt", "failedAt"],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    attempts: { type: "integer", description: "How many times it has been tried." },
    error: { type: "string", description: "The first line of the last error, cut at 500." },
    createdAt: { type: "string", format: "date-time" },
    failedAt: { type: ["string", "null"], format: "date-time" },
  },
} as const;

export default function adminSystemRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const guard = [
    fastify.requireCapability("instance:manage"),
    instanceOnly("instance:manage", "organization.instance_only"),
  ];

  fastify.get(
    "/info",
    {
      onRequest: guard,
      schema: {
        tags: ["admin-system"],
        summary: "What this instance is running: build, schema and modules",
        operationId: "getSystemInfo",
        description:
          "The release version, the commit and build date it was built from, the Node version, " +
          "the newest migration the database has applied with the pending, unknown and failed " +
          "counts against this build (`unknown` above 0 is a database newer than the code), the " +
          "newest `quarkino upgrade` run and how it ended, with the phase and migration a failed " +
          "one stopped at (null before the first run), and " +
          "the kernel and each enabled module with the feature keys it brings. A development " +
          "build reports `0.0.0-development`. A project's build reports the core release it " +
          "carries with its own build as metadata (`2.0.0+trial.7`), and `core` and `build` split " +
          "the two. `deprecatedExtensionPoints` lists the deprecated " +
          "extension points this app still contributes to, empty when it is ready for the " +
          "release that removes them. Developer tier (`instance:manage`) only.",
        security: [{ cookieAuth: [] }],
        response: {
          200: {
            type: "object",
            required: [
              "version",
              "core",
              "build",
              "commit",
              "buildDate",
              "node",
              "migrations",
              "lastUpgrade",
              "modules",
              "deprecatedExtensionPoints",
            ],
            properties: {
              version: { type: "string" },
              core: {
                type: ["string", "null"],
                description:
                  "The core release this build carries: `version` less any build metadata, so a " +
                  "project's `2.0.0+trial.7` answers `2.0.0`. Null for a development build.",
              },
              build: {
                type: ["string", "null"],
                description:
                  "A project's build metadata (`trial.7`): its slug and build counter. Null for " +
                  "the core's own build.",
              },
              commit: { type: "string" },
              buildDate: { type: ["string", "null"] },
              node: { type: "string" },
              migrations: {
                type: "object",
                required: ["lastApplied", "pending", "unknown", "failed"],
                properties: {
                  lastApplied: { type: ["string", "null"] },
                  pending: { type: "integer" },
                  unknown: { type: "integer" },
                  failed: { type: "integer" },
                },
              },
              lastUpgrade: {
                type: ["object", "null"],
                required: [
                  "fromVersion",
                  "toVersion",
                  "status",
                  "startedAt",
                  "finishedAt",
                  "failedPhase",
                  "failedMigration",
                  "notification",
                ],
                properties: {
                  fromVersion: { type: ["string", "null"] },
                  toVersion: { type: "string" },
                  status: {
                    type: "string",
                    enum: ["RUNNING", "COMPLETED", "FAILED", "INTERRUPTED"],
                  },
                  startedAt: { type: "string", format: "date-time" },
                  finishedAt: { type: ["string", "null"], format: "date-time" },
                  failedPhase: { type: ["string", "null"] },
                  failedMigration: { type: ["string", "null"] },
                  notification: {
                    type: ["string", "null"],
                    enum: ["delivered", "queued", "skipped", "failed", null],
                  },
                },
              },
              modules: {
                type: "array",
                items: {
                  type: "object",
                  required: ["id", "features"],
                  properties: {
                    id: { type: "string" },
                    features: { type: "array", items: { type: "string" } },
                  },
                },
              },
              deprecatedExtensionPoints: {
                type: "array",
                items: {
                  type: "object",
                  required: ["id", "kind", "deprecatedIn", "replacement", "uses", "by"],
                  properties: {
                    id: { type: "string" },
                    kind: pointKind,
                    deprecatedIn: { type: "string" },
                    replacement: { type: ["string", "null"] },
                    uses: { type: "integer" },
                    by: { type: "array", items: { type: "string" } },
                  },
                },
              },
            },
          },
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getSystemInfo,
  );

  fastify.get(
    "/extension-points",
    {
      onRequest: guard,
      schema: {
        tags: ["admin-system"],
        "x-stability": "experimental",
        summary: "The extension points of the running app, and what it composed into them",
        operationId: "listSystemExtensionPoints",
        description:
          "Every extension point the core has or plans (`docs/extension-points.md`), and for " +
          "each open one the entries this app composed, each with the kernel or module that " +
          "contributed it: a project's modules included, a disabled module's absent. " +
          "`points` is the catalogue: every slot, event, filter point, strategy slot and " +
          "decoratable call, with its stability and the version it was opened in. " +
          "Developer tier (`instance:manage`) only.",
        security: [{ cookieAuth: [] }],
        response: {
          200: {
            type: "object",
            required: ["slots", "points"],
            properties: {
              points: {
                type: "array",
                items: {
                  type: "object",
                  required: [
                    "id",
                    "kind",
                    "owner",
                    "stability",
                    "since",
                    "deprecatedIn",
                    "replacement",
                  ],
                  properties: {
                    id: { type: "string" },
                    kind: pointKind,
                    owner: { type: "string" },
                    stability: { type: "string", enum: ["experimental", "stable", "deprecated"] },
                    since: { type: "string" },
                    deprecatedIn: { type: ["string", "null"] },
                    replacement: { type: ["string", "null"] },
                  },
                },
              },
              slots: {
                type: "array",
                items: {
                  type: "object",
                  required: ["slot", "status", "entry", "definedIn", "task", "entries"],
                  properties: {
                    slot: { type: "string" },
                    status: { type: "string", enum: ["open", "planned"] },
                    entry: { type: "string" },
                    definedIn: { type: "string" },
                    task: { type: "string" },
                    entries: entriesSchema,
                  },
                },
              },
            },
          },
          401: errorRef,
          403: errorRef,
        },
      },
    },
    listExtensionPoints,
  );

  fastify.get(
    "/queues",
    {
      onRequest: guard,
      schema: {
        tags: ["admin-system"],
        "x-stability": "experimental",
        summary: "The background queues and what is on each",
        operationId: "listSystemQueues",
        description:
          "Every queue this app's workers consume, with the module that owns it, how many jobs " +
          "are waiting, running, delayed and failed, and when the oldest waiting one was put " +
          "there. A `waiting` that grows while `active` stays 0 is a worker that is not running. " +
          "Failed jobs are kept seven days. Developer tier (`instance:manage`) only.",
        security: [{ cookieAuth: [] }],
        response: {
          200: {
            type: "object",
            required: ["queues"],
            properties: {
              queues: {
                type: "array",
                items: {
                  type: "object",
                  required: ["name", "owner", "paused", "counts", "oldestWaitingAt"],
                  properties: {
                    name: { type: "string" },
                    owner: { type: "string" },
                    paused: { type: "boolean" },
                    counts: {
                      type: "object",
                      required: ["waiting", "active", "delayed", "failed"],
                      properties: {
                        waiting: { type: "integer" },
                        active: { type: "integer" },
                        delayed: { type: "integer" },
                        failed: { type: "integer" },
                      },
                    },
                    oldestWaitingAt: { type: ["string", "null"], format: "date-time" },
                  },
                },
              },
            },
          },
          401: errorRef,
          403: errorRef,
          503: errorRef,
        },
      },
    },
    getQueues,
  );

  fastify.get<{ Params: { queue: string }; Querystring: PageRequest }>(
    "/queues/:queue/failed",
    {
      onRequest: guard,
      schema: {
        tags: ["admin-system"],
        "x-stability": "experimental",
        summary: "A queue's failed jobs",
        operationId: "listSystemQueueFailedJobs",
        description:
          "The jobs that used their last attempt, newest failure first: name, attempts and the " +
          "first line of the error. A job's data is never served. 404 for a queue no worker of " +
          "this app consumes. Developer tier (`instance:manage`) only.",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["queue"],
          properties: { queue: queueParam },
        },
        querystring: paginationQuerySchema,
        response: {
          200: {
            type: "object",
            required: ["jobs", "total", "page", "pageSize"],
            properties: {
              jobs: { type: "array", items: failedJobSchema },
              ...paginationMetaProperties,
            },
          },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // Redis does not answer within the bound (F-329).
          503: errorRef,
        },
      },
    },
    getFailedJobs,
  );

  fastify.post<{ Params: { queue: string; jobId: string } }>(
    "/queues/:queue/failed/:jobId/retry",
    {
      onRequest: guard,
      schema: {
        tags: ["admin-system"],
        "x-stability": "experimental",
        summary: "Put a failed job back on its queue",
        operationId: "retrySystemQueueFailedJob",
        description:
          "One more attempt at one failed job, with the data it was queued with; if it fails " +
          "again it is back in the list. Answers 202 with the job as it stood. 404 for a job the " +
          "queue does not have, 409 `system.job_not_failed` for one that is not failed. Audited. " +
          "Developer tier (`instance:manage`) only.",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["queue", "jobId"],
          properties: {
            queue: queueParam,
            jobId: { type: "string", minLength: 1, maxLength: 256 },
          },
        },
        response: {
          202: { type: "object", required: ["job"], properties: { job: failedJobSchema } },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          // Redis does not answer within the bound (F-329).
          503: errorRef,
        },
      },
    },
    postFailedJobRetry,
  );
}
