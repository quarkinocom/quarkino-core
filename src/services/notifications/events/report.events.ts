import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/**
 * Reporting events (M59 T59.3, #403).
 *
 * ## Why this is its own file rather than three more lines in `ops.events.ts`
 *
 * M43's three `report_schedule.*` events live there, and by subject this one
 * belongs beside them. It is here because a domain file per milestone is the
 * parallel-milestone protocol's answer to the only conflict this repository
 * reliably produces: two sessions appending to the same list. Another lane in
 * this round is adding an ops event of its own, and two whole files cannot
 * conflict where two edits to one always can. The M43 three can move here
 * whenever somebody is editing that file for another reason.
 */

export const reportEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "report_schedule.anomaly",
    label: "A scheduled report's figure moved outside its band",
    description:
      "A metric an operator asked to be watched has moved further from its comparison window " +
      "than they said it may. The message carries BOTH figures and the band, because " +
      "“revenue is down” is not actionable and “revenue is 31% below the same " +
      "window last month, against a band of 20%” is — it says how far, from what, and " +
      "against which rule, so the reader can judge it without opening anything.\n\n" +
      "It fires ONCE and then stays quiet until the metric comes back inside its band. That is " +
      "deliberate and it is the difference between a feature operators keep and one they mute " +
      "in week two: an alert that repeats on every firing is turned off, and a muted alert is " +
      "worse than none because everybody still believes it is watching.\n\n" +
      "Only recipients who could run the report themselves are told. An alert carries a figure, " +
      "and a figure is the report in miniature.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: [
      "scheduleName",
      "reportLabel",
      "metric",
      "current",
      "baseline",
      "percent",
      "direction",
      "band",
      "comparison",
      "from",
      "to",
      "at",
    ],
    defaults: {
      subject: "{{reportLabel}}: {{metric}} is {{percent}}% {{direction}} its band",
      body:
        "<p><strong>{{metric}}</strong> for {{from}} to {{to}} is <strong>{{current}}</strong>, " +
        "against <strong>{{baseline}}</strong> for the {{comparison}} window — a move of " +
        "{{percent}}%, {{direction}} the band of {{band}} set on the schedule " +
        "<strong>{{scheduleName}}</strong>.</p>" +
        "<p>This will not be sent again while the figure stays outside the band. You will hear " +
        "next when it comes back inside, or if it leaves again afterwards.</p>" +
        "<p>{{at}}</p>",
    },
  }),
  defineNotificationEvent({
    key: "report_schedule.recovered",
    label: "A scheduled report's figure came back inside its band",
    description:
      "The word the anomaly alert promises: the metric that left its band is back inside it. " +
      "Sent once, on the firing that sees it back, to the people the alert reached, and the " +
      "alert is re-armed from that moment. Without it the quiet that follows an alert would be " +
      "indistinguishable from a figure that is still wrong.",
    audience: { admin: true },
    group: "ops_platform",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: [
      "scheduleName",
      "reportLabel",
      "metric",
      "current",
      "baseline",
      "percent",
      "comparison",
      "from",
      "to",
      "at",
    ],
    defaults: {
      subject: "{{reportLabel}}: {{metric}} is back inside its band",
      body:
        "<p><strong>{{metric}}</strong> for {{from}} to {{to}} is <strong>{{current}}</strong>, " +
        "against <strong>{{baseline}}</strong> for the {{comparison}} window — a move of " +
        "{{percent}}%, inside the band set on the schedule <strong>{{scheduleName}}</strong>.</p>" +
        "<p>The alert is armed again: you will hear if it leaves the band afterwards.</p>" +
        "<p>{{at}}</p>",
    },
  }),
];
