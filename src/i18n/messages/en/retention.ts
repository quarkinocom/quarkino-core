/**
 * English catalog — the retention dry-run (M56 T56.2, #231).
 *
 * Its own file rather than lines in `admin.ts`: three lanes are appending to
 * the catalogs this round, and a milestone that can own a file should.
 *
 * The `retention.gap.*` keys are the load-bearing half. They are what stops the
 * dry-run — and, since #1045, the report beside it — reading as "this is
 * everything that gets deleted", which it is not, and which an operator would
 * act on.
 */
export const enRetention: Readonly<Record<string, string>> = {
  "retention.dry_run.no_job":
    "Nothing purges this table yet, so there is no window to measure and nothing to count. That is a decision nobody has made, not a table with no expired rows.",

  // --- what the report cannot see ------------------------------------------
  "retention.purge_running": "A purge is already running. Try again when it has finished.",
  "retention.purge_is_the_instances": "Retention purges are the instance's, not a company's.",
  "retention.gap.export_files": "Generated export and import files are swept separately.",
  "retention.gap.export_files.scope":
    "The sweep deletes the stored FILE and keeps the job row, because that a bulk disclosure happened is an audit fact that outlives the data it produced. It is not a registered purge job, so nothing here counts it.",
  "retention.gap.count_bounded": "Tables capped by count rather than by age are not counted here.",
  "retention.gap.count_bounded.scope":
    "Their cap is applied by the code that writes them — the newest N versions of an entry, the last N password hashes — so no scheduled job deletes them by date and there is no cutoff to report.",
  "retention.gap.cascades":
    "Rows deleted by cascade into a table with no purge of its own are not counted here.",
  "retention.gap.cascades.scope":
    "Deleting a counted row can take rows in other tables with it, by foreign key. Where that table has a purge of its own, those rows are shown on its line as taken by cascade, and left out of its own count, which is what its purge will then find. Where it has none, this report does not follow them, so the true number of rows a sweep removes is at least the total shown.",
  "retention.gap.cascaded_rows":
    "A run's count leaves out what its delete took from other tables by cascade.",
  "retention.gap.cascaded_rows.scope":
    "Deleting a row can take rows in other tables with it, by foreign key. A run records only what its own delete removed, so the rows its cascade took — including rows of a table that has a purge of its own — are in no count here, and the true number of rows a sweep removed is at least the sum shown.",

  // --- the orphan asset report (M56 T56.4, #212) ---------------------------
  "media.orphans.definition":
    "Asset rows that no record references — six foreign keys and the asset ids embedded in content JSON — created more than the grace period ago. This does NOT count storage objects that have no asset row: generated export and import files are stored deliberately without one.",
};
