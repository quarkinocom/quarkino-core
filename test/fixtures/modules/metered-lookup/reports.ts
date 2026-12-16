import { prisma } from "../../../../src/database/prisma.js";
import { ROOT_ORGANIZATION_ID } from "../../../../src/services/organization/constants.js";
import { defineReport } from "../../../../src/services/reports/define.js";
import { reportsChanged } from "../../../../src/services/reports/invalidation.js";
import {
  defineReportCategory,
  defineReportDataset,
} from "../../../../src/services/reports/vocabulary.js";

/**
 * A report of the module's own, on a dataset of its own.
 *
 * A report's answer for a period that is over is cached until something says
 * it changed. What says so is the report's DATASET: the family of tables it
 * reads. The module declares one for its table, with how a closed period of
 * it can change, and that declaration is a promise the code below keeps.
 *
 * A lookup is not written once: it is PENDING, then DONE or FAILED, and the
 * purge deletes it. So the dataset is an `epoch` one, and `bumpedBy` names
 * every function that writes the table. Each of them calls `lookupsChanged`
 * (in `storage/repository.ts`, the only file that touches the table), which
 * retires every cached answer. A table whose rows are never revised declares
 * `append_only` with the reason instead, and calls nothing.
 */
export const LOOKUPS_DATASET = defineReportDataset({
  // `<module id>.<name>`: the kernel's own datasets are bare words.
  key: "metered_lookup.lookups",
  description: "The module's lookups: what was asked, how it ended and what it cost.",
  invalidation: {
    kind: "epoch",
    bumpedBy: ["insertLookup", "completeLookup", "purgeLookupsBefore"],
  },
});

/** The heading the report stands under in the panel's picker. */
export const LOOKUPS_REPORT_CATEGORY = defineReportCategory({
  key: "metered_lookup.lookups",
  label: "Lookups",
});

/**
 * What every writing path calls. The table has no organisation column (a
 * lookup is a person's, and a person is the instance's), so the answers
 * retired are the root organisation's, where the report is run.
 */
export function lookupsChanged(): Promise<void> {
  return reportsChanged(ROOT_ORGANIZATION_ID, LOOKUPS_DATASET.key);
}

export const lookupsByStatus = defineReport({
  key: "metered_lookup.by_status",
  label: "Lookups by outcome",
  description: "How many lookups ended each way in the period, and what they cost in all.",
  category: LOOKUPS_REPORT_CATEGORY.key,
  // A permission the catalogue declares. The catalogue of permissions is the
  // kernel's list still: a module gates a report on one of the kernel's.
  permission: "audit.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: LOOKUPS_DATASET.key, openPeriodTtlSeconds: 60 },
  scope: {
    kind: "unscoped",
    reason: "a lookup belongs to a person, and the table has no organisation column",
  },
  columns: [
    { key: "status", label: "Outcome", type: "text" },
    { key: "lookups", label: "Lookups", type: "integer" },
  ],
  run: async ({ window }) => {
    const rows = await prisma.$queryRaw<{ status: string; lookups: number }[]>`
      SELECT "status", COUNT(*)::int AS "lookups" FROM "metered_lookup_lookups"
       WHERE "created_at" >= ${window.from} AND "created_at" < ${window.to}
       GROUP BY "status" ORDER BY "status"`;
    return { rows };
  },
});
