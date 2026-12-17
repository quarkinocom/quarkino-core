import { prisma } from "../../database/prisma.js";
import {
  defineRecordSpec,
  defineStepKind,
  fieldsOf,
  type RecordSpec,
  type StepKind,
} from "../../recipes/define.js";
import { without } from "../../recipes/records.js";
import { RecipeStepError } from "../../recipes/refs.js";
import { systemAccessFor } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import type { FieldCondition } from "../fields/types.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { createField, createNewForm, removeField, removeForm } from "./form-admin.service.js";

/** A recipe acts for the instance's own team: form questions are the instance's. */
const access = () => systemAccessFor(ROOT_ORGANIZATION_ID);

/**
 * Engagement's form kinds (M71 T71.8; M76 D76.9): a field in the form pool
 * (`formField`), and a form of them (`form`), contributed by the engagement
 * module with how a recipe's rows of each are read back and taken back.
 *
 * A form's field was a `fieldDefinition` with `pool: "form"` until D76.9: a
 * kind has one owner, and the form pool is engagement's, so it is a kind of
 * its own and takes no pool. Content's `fieldDefinition` refuses the old
 * spelling, naming this kind.
 */

export interface FormFieldData {
  key: string;
  label: string;
  type:
    | "TEXT"
    | "TEXTAREA"
    | "EMAIL"
    | "PHONE"
    | "NUMBER"
    | "SELECT"
    | "MULTISELECT"
    | "CHECKBOX"
    | "RADIO"
    | "DATE"
    | "FILE";
  placeholder?: string;
  helpText?: string;
  requiredByDefault?: boolean;
  minLength?: number;
  maxLength?: number;
  options?: Array<{ value: string; label: string }>;
  config?: { uploadPolicy?: string };
}

export interface FormData {
  slug: string;
  title: string;
  description?: string;
  status?: "DRAFT" | "PUBLISHED" | "DISABLED";
  ackSubject?: string;
  ackHeadline?: string;
  ackBody?: string;
  notifyEmails?: string[];
  fields: Array<{
    field: string;
    required?: boolean;
    label?: string;
    visibleWhen?: Record<string, unknown>;
  }>;
}

/** The form-pool field `key`'s id, for a form that names it. */
export async function formFieldIdOf(key: string): Promise<string> {
  const field = await prisma.formFieldDefinition.findUnique({
    where: { key },
    select: { id: true },
  });
  if (!field) throw new RecipeStepError(`no form field "${key}"`);
  return field.id;
}

/** The form holding `slug`, in any organisation: the slug is unique across them all. */
export function findFormHolding(slug: string): Promise<{ id: string } | null> {
  return prisma.form.findUnique({ where: { slug }, select: { id: true } });
}

export const formFieldKind = defineStepKind<FormFieldData>({
  kind: "formField",
  schema: {
    description: "A field in the form pool, which forms are built from.",
    type: "object",
    required: ["key", "label", "type"],
    additionalProperties: false,
    properties: {
      key: {
        $ref: "#/$defs/key",
      },
      label: {
        $ref: "#/$defs/text",
      },
      type: {
        enum: [
          "TEXT",
          "TEXTAREA",
          "EMAIL",
          "PHONE",
          "NUMBER",
          "SELECT",
          "MULTISELECT",
          "CHECKBOX",
          "RADIO",
          "DATE",
          "FILE",
        ],
      },
      placeholder: {
        $ref: "#/$defs/text",
      },
      helpText: {
        type: "string",
        maxLength: 500,
      },
      requiredByDefault: {
        type: "boolean",
      },
      minLength: {
        type: "integer",
        minimum: 0,
      },
      maxLength: {
        type: "integer",
        minimum: 1,
      },
      options: {
        type: "array",
        maxItems: 200,
        items: {
          type: "object",
          required: ["value", "label"],
          additionalProperties: false,
          properties: {
            value: {
              type: "string",
              minLength: 1,
              maxLength: 100,
            },
            label: {
              $ref: "#/$defs/text",
            },
          },
        },
      },
      config: {
        type: "object",
        additionalProperties: false,
        properties: {
          uploadPolicy: {
            $ref: "#/$defs/key",
          },
        },
      },
    },
  },
  fields: fieldsOf<FormFieldData>()([
    "key",
    "label",
    "type",
    "placeholder",
    "helpText",
    "requiredByDefault",
    "minLength",
    "maxLength",
    "options",
    "config",
  ]),
  creates: ["FormFieldDefinition"],
  changes: [],
  async find({ key }) {
    const row = await prisma.formFieldDefinition.findUnique({
      where: { key },
      select: { id: true },
    });
    return row ? { model: "FormFieldDefinition", id: row.id } : null;
  },
  async apply(data, context) {
    const field = await createField(
      {
        key: data.key,
        label: data.label,
        type: data.type,
        placeholder: data.placeholder,
        helpText: data.helpText,
        options: data.options,
        // The recipe names the policy by key, as everything else is named.
        config: data.config?.uploadPolicy
          ? { uploadPolicyKey: data.config.uploadPolicy }
          : undefined,
        requiredByDefault: data.requiredByDefault,
        minLength: data.minLength,
        maxLength: data.maxLength,
      },
      access(),
    );
    context.created("FormFieldDefinition", field.id);
  },
});

export const formKind = defineStepKind<FormData>({
  kind: "form",
  schema: {
    description: "A form and its fields, in order, from the form-field pool.",
    type: "object",
    required: ["slug", "title", "fields"],
    additionalProperties: false,
    properties: {
      slug: {
        $ref: "#/$defs/slug",
      },
      title: {
        $ref: "#/$defs/text",
      },
      description: {
        type: "string",
        maxLength: 2000,
      },
      status: {
        enum: ["DRAFT", "PUBLISHED", "DISABLED"],
      },
      ackSubject: {
        $ref: "#/$defs/text",
      },
      ackHeadline: {
        $ref: "#/$defs/text",
      },
      ackBody: {
        type: "string",
        maxLength: 5000,
      },
      notifyEmails: {
        type: "array",
        maxItems: 20,
        uniqueItems: true,
        items: {
          type: "string",
          format: "email",
          maxLength: 254,
        },
      },
      fields: {
        type: "array",
        minItems: 1,
        maxItems: 100,
        items: {
          type: "object",
          required: ["field"],
          additionalProperties: false,
          properties: {
            field: {
              $ref: "#/$defs/key",
            },
            required: {
              type: "boolean",
            },
            label: {
              $ref: "#/$defs/text",
            },
            visibleWhen: {
              $ref: "#/$defs/object",
            },
          },
        },
      },
    },
  },
  fields: fieldsOf<FormData>()([
    "slug",
    "title",
    "description",
    "status",
    "ackSubject",
    "ackHeadline",
    "ackBody",
    "notifyEmails",
    "fields",
  ]),
  creates: ["Form"],
  changes: [],
  async find({ slug }) {
    const row = await findFormHolding(slug);
    return row ? { model: "Form", id: row.id } : null;
  },
  async apply({ fields, ...data }, context) {
    const assignments = [];
    for (const [sortOrder, field] of fields.entries()) {
      assignments.push({
        fieldId: await formFieldIdOf(field.field),
        required: field.required,
        sortOrder,
        labelOverride: field.label,
        visibleWhen: field.visibleWhen as FieldCondition | undefined,
      });
    }
    const created = await createNewForm({ ...data, fields: assignments }, ROOT_ORGANIZATION_ID);
    context.created("Form", created.id);
  },
});

export const FORM_RECIPE_KINDS: readonly StepKind[] = [formFieldKind, formKind];

/** How removal reads back and takes back a recipe's form-pool field and form. */
export const FORM_RECIPE_RECORDS: readonly RecordSpec[] = [
  defineRecordSpec({
    model: "FormFieldDefinition",
    snapshot: async (id) => without(await prisma.formFieldDefinition.findUnique({ where: { id } })),
    remove: (id) => removeField(id, access()),
  }),
  defineRecordSpec({
    model: "Form",
    snapshot: async (id) => {
      const form = await prisma.form.findFirst({
        where: { id, ...whereForOrg("own_org", ROOT_ORGANIZATION_ID) },
        include: { fields: { orderBy: { sortOrder: "asc" } } },
      });
      if (!form) return null;
      const { fields, ...row } = form;
      return { ...without(row), fields: fields.map((field) => without(field)) };
    },
    remove: (id) => removeForm(id, ROOT_ORGANIZATION_ID),
  }),
];
