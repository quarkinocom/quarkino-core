import { Prisma } from "../../generated/prisma/client.js";
import { definePersonRelation } from "../user/person-reach.js";

/**
 * Who has written to an organisation's helpdesk. By the MESSAGE and not by the
 * conversation's requester: an operator names the requester of a ticket they
 * open for somebody, and that somebody has said nothing yet.
 */
export const wroteToTheHelpdesk = definePersonRelation({
  key: "helpdesk.messages",
  because: "wrote a message to the helpdesk while signed in",
  records: (organizationId) => Prisma.sql`
    SELECT c.requester_user_id AS user_id, c.created_at AS first_at,
      COALESCE(c.last_requester_message_at, c.created_at) AS last_at,
      EXISTS (
        SELECT 1 FROM helpdesk_messages m
        WHERE m.conversation_id = c.id AND m.author_type = 'REQUESTER'
          AND m.author_user_id = c.requester_user_id
      ) AS ties,
      c.requester_email AS email, c.requester_phone AS phone
    FROM helpdesk_conversations c
    WHERE c.organization_id = ${organizationId} AND c.requester_user_id IS NOT NULL`,
});
