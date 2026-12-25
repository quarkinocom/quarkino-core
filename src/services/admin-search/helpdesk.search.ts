import { searchDeskConversations } from "../helpdesk/search/desk-search.service.js";
import { defineAdminSearchProvider } from "./define.js";

/**
 * Helpdesk conversations (#182 C13, shared-foundations §14), contributed by
 * the `helpdesk` module. Found by ticket number, subject, the requester's name,
 * and the email or phone the conversation holds, among the conversations the
 * operator may open, and nothing else (`searchDeskConversations`): an
 * organisation's operator never learns from it that an address has an account
 * somewhere else.
 *
 * `helpdesk_conversations.list` is carried by `helpdesk:work` and
 * `helpdesk:oversee` both, so whoever may read a queue may search it.
 */
export const helpdeskSearchProvider = defineAdminSearchProvider({
  key: "helpdesk_conversations",
  order: 95,
  label: "Helpdesk",
  labelKey: "helpdesk.search.group",
  type: "helpdesk_conversation",
  capability: "helpdesk:work",
  permission: "helpdesk_conversations.list",
  run: (query, limit, ctx) =>
    searchDeskConversations({
      userId: ctx.userId,
      organizationId: ctx.organizationId,
      query,
      limit,
      locale: ctx.locale,
    }),
});
