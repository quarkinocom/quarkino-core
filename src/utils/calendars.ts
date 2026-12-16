/**
 * The calendars a civil date may be written in (#405, #708).
 *
 * Here, in utils, rather than beside the period arithmetic in
 * `services/reports/period.ts`, because the list layer needs the union as well:
 * the two shared list contracts in `list-query.ts` declare which calendars
 * their date ranges accept, and utils may not import services. `period.ts`
 * re-exports both names, so there is one list and every existing import of it
 * keeps working.
 */
export const REPORT_CALENDARS = ["gregory", "persian"] as const;

/** The calendars a report may be grouped in. `gregory` is the default. */
export type ReportCalendar = (typeof REPORT_CALENDARS)[number];
