import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { defineTranslatable, optionLabelMap } from "../i18n/translatable-define.js";

/**
 * Engagement's translatable types (M28, M35, M76 T76.2 #1318): a form's own
 * copy and its fields'. Guarded on `forms:manage`, which engagement declares.
 */

export const formTranslatable = defineTranslatable({
  type: "form",
  fields: [
    { field: "title", maxLength: 200 },
    { field: "description" },
    { field: "ackSubject", maxLength: 200 },
    { field: "ackHeadline", maxLength: 200 },
    { field: "ackBody" },
  ],
  surface: {
    kind: "fields",
    capability: "forms:manage",
    // findFirst, not findUnique: an id alone is a unique key, and a row from
    // another organisation must come back as "not found" rather than as a row.
    loadOne: (id, organizationId) =>
      prisma.form.findFirst({
        where: { id, ...whereForOrg("own_org", organizationId) },
      }),
    loadAll: (organizationId) =>
      prisma.form.findMany({ where: whereForOrg("own_org", organizationId) }),
    idOf: (r) => String(r.id),
  },
});

/**
 * A form's FIELD copy (M35 T35.3c). The form's own title and description are
 * above; this is the question a visitor reads, and its answer VALUES are never
 * translated — they are what the submission records.
 */
export const formFieldTranslatable = defineTranslatable({
  type: "formField",
  fields: [
    { field: "label", maxLength: 200 },
    { field: "helpText" },
    { field: "options", kind: "json-labels" },
  ],
  surface: {
    kind: "fields",
    capability: "forms:manage",
    instancePermission: "forms.edit",
    loadOne: (id) => prisma.formFieldDefinition.findUnique({ where: { id } }),
    loadAll: () => prisma.formFieldDefinition.findMany(),
    idOf: (r) => String(r.id),
    labels: (row, field) => (field === "options" ? optionLabelMap(row.options) : {}),
  },
});

export const ENGAGEMENT_TRANSLATABLES = [formFieldTranslatable, formTranslatable];
