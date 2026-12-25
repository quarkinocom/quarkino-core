import { Prisma } from "../../generated/prisma/client.js";
import { definePersonRelation } from "../user/person-reach.js";
import { ROOT_ORGANIZATION_ID } from "./constants.js";

/** The kernel's own ties between a person and an organisation. */
export const KERNEL_PERSON_RELATIONS = [
  definePersonRelation({
    key: "kernel.members",
    // Accepting is what writes the row, and the invited person's own act. Not in
    // the instance's own organisation, where a trigger enrols every account.
    // One past its date is suspended, as `effectiveStatus` reads it, and ties nobody.
    because: "accepted an invitation to work there",
    records: (organizationId) => Prisma.sql`
      SELECT m.user_id, m.created_at AS first_at, m.created_at AS last_at, true AS ties,
        NULL::text AS email, NULL::text AS phone
      FROM memberships m
      WHERE m.organization_id = ${organizationId} AND m.organization_id <> ${ROOT_ORGANIZATION_ID}
        AND m.status = 'ACTIVE'
        AND (m.expires_at IS NULL OR m.expires_at > now() AT TIME ZONE 'UTC')`,
  }),
  definePersonRelation({
    key: "kernel.introductions",
    because: "was entered there as a new account: nobody held it before",
    records: (organizationId) => Prisma.sql`
      SELECT i.user_id, i.created_at AS first_at, i.created_at AS last_at, true AS ties,
        i.email, i.phone
      FROM person_introductions i WHERE i.organization_id = ${organizationId}`,
  }),
];
