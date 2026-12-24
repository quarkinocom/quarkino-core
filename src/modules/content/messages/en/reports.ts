/** English catalogue: the reports' names, descriptions, columns, series and headings (#20 D14). */
export const enContentReports: Readonly<Record<string, string>> = {
  "content_report.catalog_block_usage.description":
    "Every block type the instance offers, with how many times it is PLACED and how many distinct entries it appears in — including the types placed nowhere, which are the rows this report exists for.\n\nThe two counts are different questions and a retirement decision needs both: a type used once on each of a hundred pages is a hundred conversations, and one used a hundred times on a single page is one.\n\n⚠️ A block type that is placed ANYWHERE cannot be deleted. `EntryBlock.blockType` is `onDelete: Restrict`, so the database refuses — a non-zero count here is not a preference, it is the thing standing between the type and its removal, and it must be emptied first.\n\nThe figures describe the composition AS IT STANDS, not the window: a block placed two years ago and still on the page still blocks the deletion.",
  "content_report.catalog_block_usage.label": "Block type usage",
  "content_report.content_reading_depth.description":
    "What share of readers reach the end of an entry, per entry per locale.\n\nA COMPLETION RATE, not an average depth. Reading is bimodal — readers leave early or finish — and a mean over that population reports a middle nobody experienced. The rate answers the question an editor asks: do they finish this?\n\nCounts human reads that reported a depth. A read classified as a program is excluded, and one that was never classified is not counted as human. A depth exists only when the reader's browser sent a beacon, so the sample is smaller than the visit count and the difference is this measurement's coverage.\n\nThe rate is suppressed below the declared sample floor; the sample count is always shown, so too few readers stays distinguishable from nobody finishing.",
  "content_report.content_reading_depth.label": "Reading depth",
  "content_report.field.block_type": "Block type",
  "content_report.field.campaign": "Campaign",
  "content_report.field.clicks": "Clicks",
  "content_report.field.deletable": "Deletable",
  "content_report.field.entries": "Entries",
  "content_report.field.entry": "Entry",
  "content_report.field.finished": "Finished",
  "content_report.field.finished_pct": "Finished %",
  "content_report.field.first_day": "First day",
  "content_report.field.last_day": "Last day",
  "content_report.field.locale": "Locale",
  "content_report.field.measured": "Measured",
  "content_report.field.median_depth": "Median depth",
  "content_report.field.name": "Name",
  "content_report.field.offered": "Offered",
  "content_report.field.placements": "Placements",
  "content_report.field.reads": "Reads",
  "content_report.field.short_link": "Short link",
  "content_report.field.slug": "Slug",
  "content_report.field.status": "Status",
  "content_report.field.title": "Title",
  "content_report.links_short_link_campaigns.description":
    "Clicks per short link per campaign, summed from the daily counters. Two buckets are declared rather than blank: an empty campaign means the link was followed with no `utm_campaign` at all — the ordinary case for a link shared in a message — and “(other)” is everything past the per-day cardinality cap.\n\nThe measurement is aggregate by construction. There is no per-click record behind these figures and there is no table that could hold one, so questions about who clicked, from where, or on what cannot be asked of this report — by design, not by omission.\n\nDays are midnight UTC, matching the counter, so a series does not shift when somebody changes a timezone setting.",
  "content_report.links_short_link_campaigns.label": "Short-link campaigns",
};
