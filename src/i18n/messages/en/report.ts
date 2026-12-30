/**
 * English catalog — the reporting & analytics engine (M43).
 *
 * One domain file for the whole milestone, per the parallel-milestone
 * protocol: two sessions each adding a whole file cannot conflict, two
 * sessions editing one shared file always can.
 *
 * ## A refusal names the filter, not just "invalid"
 *
 * A report form is generated from the definition's declared `filterSchema`, so
 * an operator who sends a filter the report does not accept has been shown a
 * form that offered it — which almost always means a stale panel. Naming the
 * report and the filter turns "invalid request" into something the person in
 * front of it can act on, and the same message tells a developer which
 * declaration is out of date.
 */
export const enReport: Readonly<Record<string, string>> = {
  // --- the registry ---------------------------------------------------------
  "report.unknown_report": "There is no report called “{key}”.",
  "report.csv_too_often":
    "You have downloaded too many report files in the last hour. Please try again later.",

  // --- the period a note is written on (F-570) ------------------------------
  "report.annotation_period_invalid": "That is not a day that exists.",
  "report.annotation_period_reversed": "The end of the period cannot be before its start.",
  "report.annotation_period_misaligned":
    "The period must start on the first day of a day, month, quarter or year, as chosen.",

  // --- the window (T62.3, #405) ---------------------------------------------
  "report.window_date_invalid":
    "\u201c{param}\u201d does not name a day that exists in the {calendar} calendar.",

  "report.window_reversed": "The range starts on {from}, after it ends on {to}.",

  // --- filters --------------------------------------------------------------
  "report.unknown_filter": "The report “{report}” does not accept a filter called “{filter}”.",
  "report.filter_invalid": "The filter “{filter}” on “{report}” {reason}.",
  "report.filter_required": "The report “{report}” needs the filter “{filter}”.",

  // --- heavy runs -----------------------------------------------------------
  "report.run_not_found": "That report run has expired or never existed.",

  // --- drill-through (M59 T59.2, #399) --------------------------------------
  //
  // The two refusals are the feature, not its failure. A drill-through that
  // answered "as at now" under a number written twenty minutes ago would look
  // right in every manual test and be wrong in the only case anybody opens one.
  // So the messages say WHEN the figure is from and what cannot be done about
  // it, in a sentence an operator can act on rather than a code they cannot.
  "report.drill_through_unavailable":
    "The report \u201c{report}\u201d does not open the records behind its figures.",
  "report.drill_through_unknown_measure":
    "\u201c{measure}\u201d is not a figure of \u201c{report}\u201d that can be opened.",
  "report.drill_through_unknown_key":
    "\u201c{key}\u201d is not one of the columns that identify a cell of \u201c{report}\u201d.",
  "report.drill_through_cell_incomplete":
    "This needs \u201c{key}\u201d to say which cell of \u201c{report}\u201d was opened.",
  "report.drill_through_cell_invalid": "\u201c{key}\u201d must be a single value naming one cell.",
  "report.drill_through_cell_not_found":
    "That figure is not in the answer \u201c{report}\u201d gave for this window.",
  "report.drill_through_summary_unavailable":
    "This figure is from {asAt} and the answer it came from is no longer held, so the records behind it cannot be reconstructed for that moment. Run the report again to open the records behind the new figure.",
  "report.drill_through_figures_disagree":
    "This figure is from {asAt} and the records behind it have changed since. Showing them now would list a different set from the one this number counted, so they are withheld. Run the report again for the current figure and its records.",

  // --- scheduled delivery (T43.3c) -----------------------------------------
  //
  // The duplicate names the schedule that already exists. "Already exists"
  // without an id leaves the operator hunting through a list for something
  // they cannot describe.
  "report_schedule.not_found": "That schedule does not exist.",
  "report_schedule.of_another_organization":
    "This schedule belongs to another organisation. Act in that organisation to change it.",
  "report_schedule.run_failed": "The last run delivered to nobody.",
  "report_schedule.run_partial": "The last run was not delivered to every recipient.",
  "report_schedule.run_skipped": "The last run was skipped.",
  "report_schedule.creator_lacks_right":
    "This schedule runs as the person who made it, and they no longer hold {permission} here. Somebody who holds it must make a new one.",
  "report_schedule.duplicate":
    'A schedule already delivers exactly this report, on this cadence, to these people: "{schedule}". Edit that one rather than adding a second, which would deliver twice.',
  "report_schedule.no_recipients":
    "A schedule needs at least one recipient. A report nobody receives is a job that runs for nothing.",
  "report_schedule.recipient_not_permitted":
    "These people may not run this report, so they may not be sent its figures either: {recipients}.",
  // --- anomaly alerts (M59 T59.3, #403) -------------------------------------
  //
  // Every refusal names the thing that is wrong AND what would be right. A
  // schedule form is generated from the report's declaration, so a rejected
  // rule almost always means a stale panel or a report that has changed — and
  // the same sentence tells the operator what to pick and the developer which
  // declaration moved.
  "report_schedule.anomaly_rule_invalid": "An anomaly rule must be an object, or null for none.",
  "report_schedule.anomaly_unknown_field":
    "An anomaly rule has no field called \u201c{field}\u201d. A band is a PERCENTAGE of the comparison window \u2014 an absolute figure has no unit until you know which metric and which currency it is about.",
  "report_schedule.anomaly_not_supported":
    "The report \u201c{report}\u201d has no figure that can be watched, so it cannot carry an anomaly rule.",
  "report_schedule.anomaly_unknown_metric":
    "That is not a figure of this report that can be watched. It watches: {metrics}.",
  "report_schedule.anomaly_unknown_comparison":
    "An anomaly rule must compare against one of: {comparisons}.",
  "report_schedule.anomaly_unknown_re_alert":
    "An anomaly rule must say how a continuing anomaly behaves \u2014 one of: {behaviours}.",
  "report_schedule.anomaly_band_invalid":
    "A band is one or two positive percentages: how far below and how far above the comparison window the figure may move.",
  "report_schedule.anomaly_band_empty":
    "A band needs at least one edge. A band with neither can never fire, which is the same silence as no rule at all and much harder to notice.",
  "report_schedule.unsupported_granularity": "This report cannot be grouped by “{granularity}”.",
};
