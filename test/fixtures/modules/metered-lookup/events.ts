import { defineNotificationEvent } from "../../../../src/services/notifications/events/define.js";

/**
 * What the module tells a person. The definition carries the default template
 * and the channels it may go by; an operator rewrites the template and routes
 * the event in the panel, and the module's code only ever says `notify(key)`.
 */
export const LOOKUP_COMPLETED = defineNotificationEvent({
  key: "metered_lookup.completed",
  label: "Lookup answered",
  description: "Tells a person the lookup they paid for was answered.",
  audience: { user: true },
  group: "community",
  transactional: true,
  channels: ["INBOX"],
  variables: ["query", "answer"],
  defaults: {
    subject: "Your lookup of {{query}} was answered",
    body: "<p>Your lookup of <strong>{{query}}</strong> was answered: {{answer}}</p>",
  },
});
