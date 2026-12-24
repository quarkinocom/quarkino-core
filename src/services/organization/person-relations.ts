import { definePersonRelation } from "../user/person-reach.js";

/** The kernel's own ties between a person and an organisation. */
export const KERNEL_PERSON_RELATIONS = [
  definePersonRelation({
    key: "kernel.members",
    // Accepting is what writes the row, and the invited person's own act.
    because: "accepted an invitation to work there",
    where: (organizationId) => ({ memberships: { some: { organizationId, status: "ACTIVE" } } }),
  }),
  definePersonRelation({
    key: "kernel.introductions",
    because: "was entered there as a new account: nobody held it before",
    where: (organizationId) => ({ introductions: { some: { organizationId } } }),
  }),
];
