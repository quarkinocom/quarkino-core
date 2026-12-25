import {
  HELPDESK_AUTO_CLOSE_INTERVAL_MS,
  HELPDESK_PENDING_AUTO_SOLVE_INTERVAL_MS,
  HELPDESK_CHAT_OFFLINE_INTERVAL_MS,
  HELPDESK_CHAT_IDLE_INTERVAL_MS,
  HELPDESK_REPUBLISH_INTERVAL_MS,
  HELPDESK_RETENTION_INTERVAL_MS,
  HELPDESK_ROUTE_INTERVAL_MS,
  HELPDESK_UNASSIGN_DEPARTED_INTERVAL_MS,
} from "../../config/constants.js";
import { QueueName } from "../../lib/queue/queue-names.js";
import {
  scheduleHelpdeskAutoClose,
  scheduleHelpdeskChatOffline,
  scheduleHelpdeskChatIdle,
  scheduleHelpdeskDepartedSweep,
  scheduleHelpdeskPendingAutoSolve,
  scheduleHelpdeskRepublish,
  scheduleHelpdeskRetention,
  scheduleHelpdeskRouteSweep,
} from "../../lib/queue/queues.js";
import { startHelpdeskWorker } from "../../lib/queue/workers/helpdesk.worker.js";
import {
  HELPDESK_ROUTE_SCHEDULE,
  HELPDESK_UNASSIGN_DEPARTED_SCHEDULE,
} from "../../services/helpdesk/routing/triggers.js";
import adminHelpdeskConversationRoutes from "../../routes/helpdesk/admin-conversations.routes.js";
import adminHelpdeskTicketRoutes from "../../routes/helpdesk/admin-tickets.routes.js";
import adminHelpdeskAgentRoutes from "../../routes/helpdesk/admin-agent.routes.js";
import adminHelpdeskSettingsRoutes from "../../routes/helpdesk/admin-settings.routes.js";
import adminHelpdeskCannedReplyRoutes from "../../routes/helpdesk/admin-canned-replies.routes.js";
import adminHelpdeskGuestLinkRoutes from "../../routes/helpdesk/admin-guest-link.routes.js";
import adminHelpdeskWidgetRoutes from "../../routes/helpdesk/admin-widgets.routes.js";
import adminHelpdeskChatRoutes from "../../routes/helpdesk/admin-chat.routes.js";
import adminHelpdeskBanRoutes from "../../routes/helpdesk/admin-bans.routes.js";
import adminHelpdeskOperatorRoutes from "../../routes/helpdesk/admin-operators.routes.js";
import { defineModule } from "../define.js";
import requesterRoutes from "../../routes/helpdesk/requester.routes.js";
import requesterGuestRoutes from "../../routes/helpdesk/requester-guest.routes.js";
import widgetApiRoutes from "../../routes/helpdesk/widget-api.routes.js";
import { HELPDESK_UNIT } from "./unit.js";

/**
 * The `helpdesk` module (D-011, #182). C1 composes its tables, capabilities
 * and setting; C3 its queue, its worker and the republish sweep; C5a the
 * operator's reads. Its features arrive with the steps that use them.
 *
 * Opt-in (`unit.ts`): an instance that does not name it has none of them.
 */
export const helpdeskModule = defineModule({
  ...HELPDESK_UNIT,
  routes: [
    // #182 C5a: the operator's reads, under `/admin/helpdesk`. No feature: the
    // module being composed is the switch, as the opt-in module's whole surface.
    { scope: "admin", prefix: "/helpdesk", plugin: adminHelpdeskConversationRoutes },
    // #182 C5b: the operator's ticket writes, beside the conversation's.
    { scope: "admin", prefix: "/helpdesk", plugin: adminHelpdeskTicketRoutes },
    // #182 C8: the operator's own status and heartbeat, and a team's routing settings.
    { scope: "admin", prefix: "/helpdesk", plugin: adminHelpdeskAgentRoutes },
    { scope: "admin", prefix: "/helpdesk", plugin: adminHelpdeskSettingsRoutes },
    // #182 C11: the organisation's canned replies.
    { scope: "admin", prefix: "/helpdesk", plugin: adminHelpdeskCannedReplyRoutes },
    // #182 C11: a guest's new link to their ticket, sent by an operator.
    { scope: "admin", prefix: "/helpdesk", plugin: adminHelpdeskGuestLinkRoutes },
    // #183 D2: the organisation's chat widgets, their sites and their signing secret.
    { scope: "admin", prefix: "/helpdesk", plugin: adminHelpdeskWidgetRoutes },
    // #183 D6: a live chat's end, transfer and conversion to a ticket.
    { scope: "admin", prefix: "/helpdesk", plugin: adminHelpdeskChatRoutes },
    // #183 D9: the organisation's visitor bans.
    { scope: "admin", prefix: "/helpdesk", plugin: adminHelpdeskBanRoutes },
    // #183: who may take a conversation, for the transfer and the assignment.
    { scope: "admin", prefix: "/helpdesk", plugin: adminHelpdeskOperatorRoutes },

    // #182 C6: a requester's own tickets, signed in and as a guest.
    { scope: "me", prefix: "/me/helpdesk", feature: "helpdesk_tickets", plugin: requesterRoutes },
    {
      scope: "public",
      prefix: "/helpdesk",
      feature: "helpdesk_tickets",
      plugin: requesterGuestRoutes,
    },
    // #183 D3: the chat widget's public API, under each widget's key.
    { scope: "public", prefix: "/helpdesk", feature: "helpdesk_chat", plugin: widgetApiRoutes },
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
    // #182 C8 (D-011 §10): the safety net under every routing trigger.
    {
      key: HELPDESK_ROUTE_SCHEDULE,
      queue: QueueName.Helpdesk,
      install: () => scheduleHelpdeskRouteSweep(HELPDESK_ROUTE_INTERVAL_MS),
      alwaysRuns:
        "a conversation already waiting in a team's queue is owed its hand-out while the module " +
        "runs; a department that routes by hand (`manual`, the default) is never passed over.",
    },
    // #182 C8: what somebody who may no longer work a conversation still owns.
    {
      key: HELPDESK_UNASSIGN_DEPARTED_SCHEDULE,
      queue: QueueName.Helpdesk,
      install: () => scheduleHelpdeskDepartedSweep(HELPDESK_UNASSIGN_DEPARTED_INTERVAL_MS),
      alwaysRuns:
        "an operator whose membership ended or whose team they left must not keep a requester " +
        "waiting on them; an end date passing announces itself to nobody, so this runs once a day.",
    },
    // #182 C12 (D-011 §4.8): what has outlived `helpdesk_retention_days`.
    {
      key: "helpdesk-retention",
      queue: QueueName.Helpdesk,
      install: () => scheduleHelpdeskRetention(HELPDESK_RETENTION_INTERVAL_MS),
      alwaysRuns:
        "a window the instance promised is kept whatever the switches say: a conversation " +
        "closed past it, or a guest's left open and silent past it, goes with its files " +
        "while the tickets and the chat are off, as it would with them on.",
    },
    // #182 C11 (`ticketing-technical.md` §8): the ticket's two timed moves.
    {
      key: "helpdesk-auto-close",
      queue: QueueName.Helpdesk,
      install: () => scheduleHelpdeskAutoClose(HELPDESK_AUTO_CLOSE_INTERVAL_MS),
      alwaysRuns:
        "an operator's desk works tickets whether or not requesters may open their own, so a " +
        "solved ticket is owed its close after the organisation's window while the module runs; " +
        "nothing but tickets SOLVED past `helpdesk_auto_close_days` is touched.",
    },
    {
      key: "helpdesk-pending-auto-solve",
      queue: QueueName.Helpdesk,
      install: () => scheduleHelpdeskPendingAutoSolve(HELPDESK_PENDING_AUTO_SOLVE_INTERVAL_MS),
      alwaysRuns:
        "a ticket left PENDING by an operator is owed its solve after the organisation's window " +
        "whatever the requester-side switch says; an organisation that wants none sets " +
        "`helpdesk_pending_auto_solve_days` to 0, and the email is the feature's to send or skip.",
    },
    // #183 D5 (livechat-technical §4.4): a waiting chat whose team has nobody left.
    {
      key: "helpdesk-chat-offline",
      queue: QueueName.Helpdesk,
      install: () => scheduleHelpdeskChatOffline(HELPDESK_CHAT_OFFLINE_INTERVAL_MS),
      alwaysRuns:
        "a visitor already waiting is owed an answer while the module runs: with nobody left " +
        "to take the chat, it becomes a ticket the team answers when back; with the tickets " +
        "off the sweep converts nothing and the chat waits.",
    },
    // #183 D6 (livechat-technical §4.5): a quiet chat's warning and end, and
    // the close of an ended chat past its reopen window.
    {
      key: "helpdesk-chat-idle",
      queue: QueueName.Helpdesk,
      install: () => scheduleHelpdeskChatIdle(HELPDESK_CHAT_IDLE_INTERVAL_MS),
      alwaysRuns:
        "a chat already going is owed its end, and an ended one its close, whatever the " +
        "switches say: a visitor left waiting in a chat nobody will answer, or a conversation " +
        "left open for ever, is the harm. With no chat going the sweep reads nothing.",
    },
  ],
});
