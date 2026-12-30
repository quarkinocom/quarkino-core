import type { FastifyInstance } from "fastify";
import {
  retentionDryRun,
  retentionReport,
  type RetentionGap,
} from "../../services/retention/registry.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { errorRef } from "../../models/common.schemas.js";
import { instanceOnly, rootOnly } from "../../plugins/instance-guard.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";
import { postRetentionPurge } from "../../controllers/retention/retention-purge.controller.js";

/** The `notCovered` list both reports carry, in the response's shape. */
const notCoveredSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["key", "title", "detail"],
    properties: {
      key: { type: "string" },
      title: { type: "string" },
      detail: { type: "string" },
    },
  },
} as const;

/** A gap, resolved in the caller's language. */
function resolveGaps(gaps: readonly RetentionGap[], locale: string) {
  return gaps.map((gap) => ({
    key: gap.key,
    title: resolveMessage(gap.key, locale),
    detail: resolveMessage(gap.scopeKey, locale),
  }));
}

/**
 * What is purgeable, what purges it, and what the last run took (M37 T37.5b).
 *
 * A delete loop over production data should be answerable afterwards. The
 * report exists as much for the DASHES as for the counts: a purgeable table
 * with no job is reported as unpurged rather than left to grow quietly, which
 * makes "nobody has decided about this one yet" a visible state instead of an
 * absence.
 */
export default function adminRetentionRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const guard = fastify.requireCapability("settings:manage");
  // The reports count and name rows of every organisation.
  const reports = [guard, instanceOnly("settings:manage", "organization.instance_only")];

  fastify.get(
    "/",
    {
      onRequest: reports,
      schema: {
        tags: ["admin-retention"],
        summary: "The retention report: purgeable tables, their jobs, and the last run",
        operationId: "getRetentionReport",
        description:
          "One row per age-purgeable table: the job that purges it (null when none does), its " +
          "window, and what its last run removed. Read `notCovered` before treating it as the " +
          "whole delete surface: it is not, and it says why.",
        security: [{ cookieAuth: [] }],
        response: {
          200: {
            type: "object",
            required: ["rows", "notCovered"],
            properties: {
              rows: {
                type: "array",
                items: {
                  type: "object",
                  required: ["model", "owner", "job", "windowDays", "settingKey", "lastRun"],
                  properties: {
                    model: { type: "string" },
                    // `kernel` or the module that owns the table, enabled or
                    // not: a module that is off still has its rows (M72 T72.7).
                    owner: { type: "string" },
                    // Null means nothing purges this table yet — reported, not
                    // hidden.
                    job: { type: ["string", "null"] },
                    windowDays: { type: ["integer", "null"] },
                    settingKey: {
                      type: ["string", "null"],
                      description:
                        "The setting `windowDays` is read from (`GET /admin/settings/`); null " +
                        "where the period is fixed in code, or nothing purges the table.",
                    },
                    lastRun: {
                      type: ["object", "null"],
                      required: ["at", "deleted"],
                      properties: {
                        at: { type: "string", format: "date-time" },
                        // Null when the run is on record and its count is
                        // not — never 0, which would say it took nothing (#1046).
                        deleted: { type: ["integer", "null"] },
                      },
                    },
                  },
                },
              },
              notCovered: notCoveredSchema,
            },
          },
          401: errorRef,
          403: errorRef,
        },
      },
    },
    async (request, reply) => {
      // Negotiated here rather than read off the request: see the dry-run
      // below (#685). The rows carry nothing translated; `notCovered` does.
      const locale = await resolveRequestLocale(request);
      const { rows, notCovered } = await retentionReport();
      return reply
        .code(200)
        .header("content-language", locale)
        .send({ rows, notCovered: resolveGaps(notCovered, locale) });
    },
  );
  /**
   * What every registered purge WOULD take, before it runs (M56 T56.2, #231).
   *
   * Beside the report above rather than behind a flag on the purge, because the
   * question is asked by an operator on demand and the purge is a scheduled job
   * with no operator present. The counts come from the SAME predicate the
   * delete uses — see `purgeWhere` — so this cannot reassure somebody about a
   * sweep that behaves differently.
   *
   * 🔒 It names records that are about to be deleted, so it is gated exactly as
   * the report is and reports counts and identifiers, never the contents of the
   * rows.
   */
  fastify.get(
    "/dry-run",
    {
      onRequest: reports,
      schema: {
        tags: ["admin-retention"],
        summary: "What the registered purges would delete if they ran now",
        operationId: "dryRunRetention",
        description:
          "Counts and identifiers only — never the data inside the rows. Every count comes from " +
          "the same predicate the purge itself deletes by, over a window read through the same " +
          "floor, at the single instant reported as `runAt`. A row's `count` is what its own job " +
          "will delete when the sweep reaches it; rows an earlier job's delete takes first by " +
          "cascade are `cascaded`, and `totalRows` is the sum of both. Read `notCovered` before " +
          "treating the total as everything the instance deletes: it is not, and it says why.",
        security: [{ cookieAuth: [] }],
        response: {
          200: {
            type: "object",
            required: ["runAt", "totalRows", "rows", "notCovered"],
            properties: {
              runAt: { type: "string", format: "date-time" },
              totalRows: { type: "integer" },
              rows: {
                type: "array",
                items: {
                  type: "object",
                  required: [
                    "model",
                    "owner",
                    "job",
                    "windowDays",
                    "cutoff",
                    "count",
                    "cascaded",
                    "cascadedBy",
                    "sample",
                    "sampleTruncated",
                    "reason",
                  ],
                  properties: {
                    model: { type: "string" },
                    owner: { type: "string" },
                    // Null means nothing purges this table yet — a decision
                    // nobody has made, which is not the same as a count of 0.
                    job: { type: ["string", "null"] },
                    windowDays: { type: ["integer", "null"] },
                    cutoff: { type: ["string", "null"], format: "date-time" },
                    count: { type: ["integer", "null"] },
                    // Rows an EARLIER job's delete takes by foreign key before
                    // this one runs — not in `count`, because this job never
                    // finds them (#1044).
                    cascaded: { type: ["integer", "null"] },
                    cascadedBy: { type: "array", items: { type: "string" } },
                    sample: { type: "array", items: { type: "string" } },
                    sampleTruncated: { type: "boolean" },
                    reason: { type: ["string", "null"] },
                  },
                },
              },
              notCovered: notCoveredSchema,
            },
          },
          401: errorRef,
          403: errorRef,
        },
      },
    },
    async (request, reply) => {
      // `resolveRequestLocale`, not `request.localeCode`: the locale plugin
      // negotiates on the way OUT (`onSend`), so the memo is empty while a
      // handler is still running and reading it answers every operator in
      // English (#685).
      const locale = await resolveRequestLocale(request);
      const result = await retentionDryRun();
      return reply
        .code(200)
        .header("content-language", locale)
        .send({
          runAt: result.runAt,
          totalRows: result.totalRows,
          rows: result.rows.map((row) => ({
            model: row.model,
            owner: row.owner,
            job: row.job,
            windowDays: row.windowDays,
            cutoff: row.cutoff,
            count: row.count,
            cascaded: row.cascaded,
            cascadedBy: row.cascadedBy,
            sample: row.sample,
            sampleTruncated: row.sampleTruncated,
            reason: row.reasonKey ? resolveMessage(row.reasonKey, locale) : null,
          })),
          notCovered: resolveGaps(result.notCovered, locale),
        });
    },
  );

  /**
   * "Purge now" (#134): the scheduled sweep, on demand.
   *
   * It runs `runAllPurgeJobs`, which is what the schedule runs, so what it takes
   * is what the dry run above reported and the next sweep would have taken.
   * Behind a FRESH step-up whatever the instance's 2FA policy says, because it
   * deletes production rows and the delete is not undone, and behind the same
   * capability as the report. The lock it takes is the schedule's too.
   */
  fastify.post(
    "/purge",
    {
      // Whose purge it is before the proof of who asks: nobody confirms their
      // password to be refused for the organisation they act in (#356).
      onRequest: [
        guard,
        rootOnly("retention.purge_is_the_instances"),
        buildFreshStepUpGuard(fastify),
      ],
      schema: {
        tags: ["admin-retention"],
        summary: "Run every registered purge now",
        operationId: "purgeRetentionNow",
        description:
          "Runs the same purges the schedule runs, over the same windows, and answers what each " +
          "took. Needs `settings:manage` and a FRESH step-up, and is the instance's operator's " +
          "alone. Audited as `retention.purge_now` with the operator and the counts. 409 " +
          "`retention.purge_running` while a purge (this or the schedule's) is already running: " +
          "nothing was deleted by this call.",
        security: [{ cookieAuth: [] }],
        response: {
          200: {
            type: "object",
            required: ["startedAt", "finishedAt", "totalDeleted", "rows"],
            properties: {
              startedAt: { type: "string", format: "date-time" },
              finishedAt: { type: "string", format: "date-time" },
              totalDeleted: { type: "integer" },
              rows: {
                type: "array",
                items: {
                  type: "object",
                  required: ["key", "model", "windowDays", "cutoff", "deleted"],
                  properties: {
                    key: { type: "string" },
                    model: { type: "string" },
                    windowDays: { type: "integer" },
                    cutoff: { type: "string", format: "date-time" },
                    deleted: { type: "integer" },
                  },
                },
              },
            },
          },
          401: errorRef,
          403: errorRef,
          409: errorRef,
        },
      },
    },
    postRetentionPurge,
  );
}
