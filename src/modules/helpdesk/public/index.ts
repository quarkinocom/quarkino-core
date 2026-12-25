/**
 * What another module may use of the helpdesk (#182).
 *
 * A module that depends on `helpdesk` imports from here and from nowhere else
 * under it (`deps:check` holds it). A message enters a conversation through
 * `appendMessage` and through nothing else, so its ordering, idempotency and
 * publish have one writer.
 */
export {
  appendMessage,
  HELPDESK_MESSAGE_BODY_MAX,
  HelpdeskStaleReplyError,
  type AppendAuthor,
  type AppendInput,
  type AppendResult,
  type HelpdeskMessageRow,
} from "../../../services/helpdesk/core/message.service.js";

// #182 C8: a module adds a way to route a team's queue by contributing one of
// these to `helpdeskRoutingStrategies`; a department names it by its key.
export {
  defineRoutingStrategy,
  type RoutingCandidate,
  type RoutingConversation,
  type RoutingStrategy,
} from "../../../services/helpdesk/routing/strategies.js";
