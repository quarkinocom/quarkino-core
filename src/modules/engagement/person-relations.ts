import { Prisma } from "../../generated/prisma/client.js";
import { definePersonRelation } from "../../services/user/person-reach.js";

/** Who has written to an organisation through its forms, cases and pages, signed in. */
export const ENGAGEMENT_PERSON_RELATIONS = [
  definePersonRelation({
    key: "engagement.submissions",
    // The account is the session's and never looked up by the address typed.
    because: "sent a form while signed in",
    records: (organizationId) => Prisma.sql`
      SELECT s.user_id, s.created_at AS first_at, s.created_at AS last_at, true AS ties,
        s.contact_email AS email, s.contact_phone AS phone
      FROM form_submissions s
      WHERE s.organization_id = ${organizationId} AND s.user_id IS NOT NULL`,
  }),
  definePersonRelation({
    key: "engagement.cases",
    because: "opened a case",
    records: (organizationId) => Prisma.sql`
      SELECT c.user_id, c.created_at AS first_at, c.created_at AS last_at, true AS ties,
        NULL::text AS email, NULL::text AS phone
      FROM cases c WHERE c.organization_id = ${organizationId}`,
  }),
  definePersonRelation({
    key: "engagement.posts",
    // An official reply is the operator's own, under their own account.
    because: "wrote a review or a comment while signed in",
    records: (organizationId) => Prisma.sql`
      SELECT p.user_id, p.created_at AS first_at, p.created_at AS last_at, true AS ties,
        NULL::text AS email, NULL::text AS phone
      FROM ugc_posts p
      WHERE p.organization_id = ${organizationId} AND p.user_id IS NOT NULL AND NOT p.is_official`,
  }),
];
