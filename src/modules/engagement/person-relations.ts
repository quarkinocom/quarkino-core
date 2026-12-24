import { listSubmissionContacts } from "../../repositories/form/submission-contacts.repository.js";
import { definePersonRelation } from "../../services/user/person-reach.js";

/** Who has written to an organisation through its forms, cases and pages, signed in. */
export const ENGAGEMENT_PERSON_RELATIONS = [
  definePersonRelation({
    key: "engagement.submissions",
    // The account is the session's and never looked up by the address typed.
    because: "sent a form while signed in",
    where: (organizationId) => ({ formSubmissions: { some: { organizationId } } }),
    contacts: listSubmissionContacts,
    matching: (term, organizationId) => ({
      formSubmissions: {
        some: {
          organizationId,
          OR: [
            { contactEmail: { contains: term, mode: "insensitive" } },
            { contactPhone: { contains: term } },
          ],
        },
      },
    }),
  }),
  definePersonRelation({
    key: "engagement.cases",
    because: "opened a case",
    where: (organizationId) => ({ cases: { some: { organizationId } } }),
  }),
  definePersonRelation({
    key: "engagement.posts",
    // An official reply is the operator's own, under their own account.
    because: "wrote a review or a comment while signed in",
    where: (organizationId) => ({ ugcPosts: { some: { organizationId, isOfficial: false } } }),
  }),
];
