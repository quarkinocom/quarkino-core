import { listRequesterContacts } from "../../repositories/helpdesk/requester-contacts.repository.js";
import { definePersonRelation } from "../user/person-reach.js";

/**
 * Who has written to an organisation's helpdesk. By the MESSAGE and not by the
 * conversation's requester: an operator names the requester of a ticket they
 * open for somebody, and that somebody has said nothing yet.
 */
export const wroteToTheHelpdesk = definePersonRelation({
  key: "helpdesk.messages",
  because: "wrote a message to the helpdesk while signed in",
  where: (organizationId) => ({
    helpdeskMessages: { some: { authorType: "REQUESTER", conversation: { organizationId } } },
  }),
  contacts: listRequesterContacts,
  matching: (term, organizationId) => ({
    helpdeskRequested: {
      some: {
        organizationId,
        OR: [
          { requesterEmail: { contains: term, mode: "insensitive" } },
          { requesterPhone: { contains: term } },
        ],
      },
    },
  }),
});
