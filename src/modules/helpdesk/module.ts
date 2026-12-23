import { HELPDESK_REPUBLISH_INTERVAL_MS } from "../../config/constants.js";
import { QueueName } from "../../lib/queue/queue-names.js";
import { scheduleHelpdeskRepublish } from "../../lib/queue/queues.js";
import { startHelpdeskWorker } from "../../lib/queue/workers/helpdesk.worker.js";
import { defineModule } from "../define.js";
import requesterRoutes from "../../routes/helpdesk/requester.routes.js";
import requesterGuestRoutes from "../../routes/helpdesk/requester-guest.routes.js";
import { HELPDESK_UNIT } from "./unit.js";

/**
 * The `helpdesk` module (D-011, #182). C1 composes its tables, capabilities
 * and setting; C3 its queue, its worker and the republish sweep. Its features
 * and routes arrive with the steps that use them.
 *
 * Opt-in (`unit.ts`): an instance that does not name it has none of them.
 */
export const helpdeskModule = defineModule({
  ...HELPDESK_UNIT,
  routes: [
    // #182 C6: a requester's own tickets, signed in and as a guest.
    { scope: "me", prefix: "/me/helpdesk", feature: "helpdesk_tickets", plugin: requesterRoutes },
    {
      scope: "public",
      prefix: "/helpdesk",
      feature: "helpdesk_tickets",
      plugin: requesterGuestRoutes,
    },
  ],
  workers: [{ queue: QueueName.Helpdesk, start: startHelpdeskWorker }],
  schedules: [
    // #182 C3 (D-011 §5.6): what the append committed and could not publish.
    {
      key: "helpdesk-republish",
      queue: QueueName.Helpdesk,
      install: () => scheduleHelpdeskRepublish(HELPDESK_REPUBLISH_INTERVAL_MS),
      alwaysRuns:
        "a message already written is owed its publish whatever the switches say; the publisher " +
        "itself answers `skipped` for a kind whose feature is off, and the sweep stamps it so.",
    },
  ],
});
