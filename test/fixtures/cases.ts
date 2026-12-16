import { prisma } from "../../src/database/prisma.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

/**
 * One configured case type for tests that drive the case engine (M71 T71.11):
 * an intake form of three fields, a routable `case_service` type whose
 * `config.case` states the whole flow, and one published service to open a
 * case against.
 *
 * It is the configuration the old demo seed wrote, value for value, because
 * the tests that moved here walk that flow: draft → submitted → under_review,
 * `needs_info` as the status that awaits the customer (#888), two required
 * documents and guest tracking. The showcase recipe carries a configuration of
 * its own (T71.9); this one exists only for tests.
 */

export const CASE_FIXTURE = {
  type: "case_service",
  /** The published service a case is opened against. */
  service: "repair",
  form: "case-intake",
  /** A valid answer to the intake form. */
  answers: { case_full_name: "Ada Lovelace", case_item_reference: "SB-001" },
} as const;

const FIELDS = [
  { key: "case_full_name", label: "Full name", type: "TEXT" as const, required: true },
  { key: "case_item_reference", label: "Item reference", type: "TEXT" as const, required: true },
  {
    key: "case_description",
    label: "What needs fixing",
    type: "TEXTAREA" as const,
    required: false,
  },
];

const CASE_CONFIG = {
  case: {
    enabled: true,
    label: "Repair request",
    formSlug: CASE_FIXTURE.form,
    statuses: [
      "draft",
      "submitted",
      "under_review",
      "needs_info",
      "approved",
      "rejected",
      "finalized",
    ],
    initialStatus: "draft",
    terminalStatuses: ["rejected", "finalized"],
    awaitsCustomerStatuses: ["needs_info"],
    transitions: {
      draft: ["submitted"],
      submitted: ["under_review"],
      under_review: ["needs_info", "approved", "rejected"],
      needs_info: ["under_review"],
      approved: ["finalized"],
    },
    requiredDocTypes: [
      { key: "proof_of_purchase", label: "Proof of purchase", required: true },
      { key: "item_photo", label: "Photo of the item", required: true },
      { key: "warranty_card", label: "Warranty card", required: false },
    ],
    guestTracking: true,
  },
};

/** Write the configuration above. Run it on a reset database. */
export async function caseFixture(): Promise<void> {
  await prisma.formFieldDefinition.createMany({
    data: FIELDS.map((field) => ({
      key: field.key,
      label: field.label,
      type: field.type,
      requiredByDefault: field.required,
    })),
  });
  const definitions = await prisma.formFieldDefinition.findMany({
    where: { key: { in: FIELDS.map((field) => field.key) } },
  });
  const idOf = new Map(definitions.map((definition) => [definition.key, definition.id]));
  await prisma.form.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      slug: CASE_FIXTURE.form,
      title: "Repair request intake",
      status: "PUBLISHED",
      fields: {
        create: FIELDS.map((field, sortOrder) => ({
          fieldId: idOf.get(field.key)!,
          sortOrder,
          required: field.required,
        })),
      },
    },
  });
  const type = await prisma.contentType.create({
    data: {
      key: CASE_FIXTURE.type,
      name: "Service",
      kind: "COLLECTION",
      isRoutable: true,
      config: CASE_CONFIG,
    },
  });
  await prisma.entry.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: type.id,
      title: "Repair",
      slug: CASE_FIXTURE.service,
      urlEncode: CASE_FIXTURE.service,
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
    },
  });
}
