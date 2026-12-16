import { prisma } from "../db.js";
import { uid, type RowFactoryKit } from "./kit.js";

/**
 * One row of each of the engagement module's organisation-scoped tables, in the organisation it
 * is asked for (M33 T33.5b; split by owner in M72 T72.7). The leakage matrix
 * (`test/integration/organization-leakage-matrix.test.ts`) reads every unit's
 * kit, composed or not, and fails on a scoped model whose owner's kit has no
 * factory for it.
 */
export const ENGAGEMENT_ROW_FACTORIES: RowFactoryKit = {
  Form: (organizationId) =>
    prisma.form.create({ data: { organizationId, slug: `f-${uid()}`, title: "F" } }),
  FormSubmission: (organizationId, _side, parents) =>
    prisma.formSubmission.create({
      data: {
        organizationId,
        formId: parents.formId,
        contactEmail: `s-${uid()}@x.com`,
        valuesJson: {},
      },
    }),
  Case: (organizationId, _side, parents) =>
    prisma.case.create({
      data: {
        organizationId,
        userId: parents.userId,
        contentTypeId: parents.contentTypeId,
        trackingCode: `T-${uid()}`.toUpperCase(),
        data: {},
      },
    }),
  UgcPost: (organizationId, _side, parents) =>
    prisma.ugcPost.create({
      data: {
        organizationId,
        kind: "COMMENT",
        entryId: parents.entryId,
        bodySource: "hi",
        bodyHtml: "<p>hi</p>",
      },
    }),
};
