import type { Prisma } from "../../generated/prisma/client.js";
import type { FormFieldType } from "../../generated/prisma/enums.js";
import {
  countAssignmentsForField,
  findFormsUsingField,
  createFieldDefinition,
  deleteFieldDefinition,
  findFieldDefinitionById,
  findFieldDefinitionsByIds,
  listFieldDefinitionsPage,
  updateFieldDefinition,
} from "../../repositories/form/form-field.repository.js";
import {
  createForm,
  deleteFormIfEmpty,
  findContentTypesUsingForm,
  findFormByIdForOrg,
  listFormsPage,
  updateForm,
  type AssignmentRow,
} from "../../repositories/form/form.repository.js";
import { toFieldDefinitionDTO, toFormDTO } from "./mappers.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { assertRangePossible } from "../content/config-validation.js";
import type {
  CreateFieldBody,
  CreateFormBody,
  FieldOption,
  FormDTO,
  FormFieldAssignmentInput,
  FormFieldConfig,
  FormFieldDefinitionDTO,
  FormUse,
  ListFieldsQuery,
  UpdateFieldBody,
  UpdateFormBody,
} from "../../models/form/form.types.js";
import { pageMeta } from "../../utils/pagination.js";
import { formListContract } from "../../models/list.schemas.js";
import { defaultAscendingListContract, type ListQueryInput } from "../../utils/list-query.js";
import { assertSurfaceAllows } from "../fields/guard.js";
import { assertConditionsResolvable } from "../fields/visibility.js";
import { assertUploadPolicyExists } from "../media/policy-resolution.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { patchedValue } from "../../utils/patch.js";
import { organizationById, resolveSettingValue } from "../settings/setting-resolution.js";
import { listDateContext } from "../settings/report-settings.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import { isEmailShaped } from "../../utils/email.js";

/**
 * A form question (a form field definition) has no organisation: one row serves every organisation of the
 * instance, so only the instance changes it (#1448, #1449, F-041). That is
 * acting in the root organisation, or holding the permission with `:all_orgs`. A form itself is
 * per organisation; the questions it asks are not.
 */
const FORM_QUESTIONS_ARE_THE_INSTANCES = "form.questions_are_the_instances";

const CHOICE_TYPES: ReadonlySet<FormFieldType> = new Set(["SELECT", "MULTISELECT", "RADIO"]);

/**
 * Normalizes admin-supplied lead-notification recipients: trims, lower-cases,
 * de-dupes, and rejects a malformed address (400) so ops gets feedback rather
 * than silently emailing nowhere.
 */
function normalizeNotifyEmails(emails: string[] | undefined): string[] {
  if (!emails) return [];
  const out = new Set<string>();
  for (const raw of emails) {
    const email = raw.trim().toLowerCase();
    if (!email) continue;
    if (!isEmailShaped(email)) {
      // The address the operator typed, named so the panel can mark the row
      // (#833). It was a bare 400 with the value only in the message.
      throw new ValidationError(
        { notifyEmails: "form.invalid_email" },
        { messageKey: "form.invalid_email", params: { value: raw } },
      );
    }
    out.add(email);
  }
  return [...out];
}

function asJson(options: FieldOption[] | null): Prisma.InputJsonValue | null {
  return options ? (options as unknown as Prisma.InputJsonValue) : null;
}

/**
 * Choice fields (select/radio/multiselect) must ship at least one option;
 * every other type must not carry options (we null them out so stray options
 * can't leak into a text field). Returns the options to persist.
 */
function normalizeOptions(
  type: FormFieldType,
  options: FieldOption[] | null | undefined,
): FieldOption[] | null {
  if (CHOICE_TYPES.has(type)) {
    if (!options || options.length === 0) {
      // 422 naming the field since #833: this is the SERVICE half of "a field
      // is wrong", where a rule AJV cannot express — the requirement depends on
      // `type` — refuses a body the schema accepted. It used to be a 400 with
      // no `details.fields`, so one endpoint answered a bad request two ways
      // and only the schema half carried the pointer.
      throw new ValidationError(
        { options: "content.field_requires_option" },
        { messageKey: "content.field_requires_option" },
      );
    }
    return options;
  }
  return null;
}

// ---- Field definitions ----

/**
 * A form field's own configuration (M36 T36.1b).
 *
 * Only a FILE field takes one today, and only to name its upload policy. The
 * existence of that policy is checked here rather than at upload time: refusing
 * a key the operator just typed is a correction, refusing it later is an
 * outage for whoever is filling the form.
 */
async function normalizeFieldConfig(
  type: FormFieldType,
  config: FormFieldConfig | null | undefined,
): Promise<FormFieldConfig | null> {
  if (config === undefined) return null;
  if (config === null || Object.keys(config).length === 0) return null;
  if (type !== "FILE") {
    throw new ValidationError(
      { config: "upload_policy.config_not_supported" },
      { messageKey: "upload_policy.config_not_supported", params: { type } },
    );
  }
  await assertUploadPolicyExists(config.uploadPolicyKey);
  return config.uploadPolicyKey ? { uploadPolicyKey: config.uploadPolicyKey } : null;
}

/**
 * One page of the reusable field catalogue (#823).
 *
 * It used to be every row in the instance on every call. `FormFieldDefinition`
 * is declared `global_("the reusable field vocabulary.")`, so that array was
 * every field every organisation had ever authored — and the sweep built to
 * refuse exactly this passed, because the schema carried an exemption whose
 * sentence described the two entries beneath it.
 *
 * `isActive` absent means both, not active-only: this list is where a retired
 * field is found and brought back.
 */
export async function listFields(query: ListQueryInput & ListFieldsQuery = {}) {
  const { type, isActive, ...listQuery } = query;
  const dateContext = listQuery.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = defaultAscendingListContract.resolve(listQuery, dateContext);
  const { rows, total } = await listFieldDefinitionsPage({
    filter: {
      ...where,
      ...(type === undefined ? {} : { type }),
      ...(isActive === undefined ? {} : { isActive }),
    },
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { fields: rows.map(toFieldDefinitionDTO), ...pageMeta(total, page) };
}

export async function getField(id: string): Promise<FormFieldDefinitionDTO> {
  const field = await findFieldDefinitionById(id);
  if (!field) {
    throw new NotFoundError({ messageKey: "form.field_not_found" });
  }
  return toFieldDefinitionDTO(field);
}

/** How many forms one answer of {@link listFormsUsingField} names at most. */
export const FIELD_USAGE_LIMIT = 200;

/**
 * Which forms of this organisation carry a question (#135), asked before the
 * question is changed or deleted. The question is the instance's, the forms are
 * the organisation's: a company's operator reads its own forms and not another
 * company's, so a shared question does not tell one tenant what another built.
 */
export async function listFormsUsingField(id: string, organizationId: string) {
  if (!(await findFieldDefinitionById(id))) {
    throw new NotFoundError({ messageKey: "form.field_not_found" });
  }
  const { rows, total } = await findFormsUsingField(id, organizationId, FIELD_USAGE_LIMIT);
  return {
    forms: rows.map((row) => ({
      id: row.form.id,
      slug: row.form.slug,
      title: row.form.title,
      status: row.form.status,
      required: row.required,
      sortOrder: row.sortOrder,
    })),
    total,
  };
}

export async function createField(
  body: CreateFieldBody,
  reach: OrgReach,
  actorId: string | null = null,
): Promise<FormFieldDefinitionDTO> {
  assertSpeaksForTheInstance(reach, FORM_QUESTIONS_ARE_THE_INSTANCES);
  // A public form may not declare a `reference`, an `album` or anything else
  // the content surface has (M35 T35.1d).
  assertSurfaceAllows("form", body.type);
  const options = normalizeOptions(body.type, body.options);
  const config = await normalizeFieldConfig(body.type, body.config);
  // 🔴 #822. `minLength` and `maxLength` are columns, validated independently
  // as `integer, minimum: 0` and never against each other — so `minLength: 10,
  // maxLength: 5` stored with a 201, and the field it defined was
  // UNSATISFIABLE on the public form: every answer refused, by two messages
  // that contradict each other, with no signal to the operator at all.
  //
  // The same check the content surface got in wave 6 (#832), on the surface
  // that actually faces the public. Both numbers are named because naming one
  // is not actionable: told `minLength` is wrong, an operator cannot know
  // whether to raise the ceiling or lower the floor.
  assertRangePossible(body.minLength, body.maxLength, "content.field_length_range_impossible", [
    "minLength",
    "maxLength",
  ]);
  try {
    const created = await createFieldDefinition({
      key: body.key,
      label: body.label,
      type: body.type,
      placeholder: body.placeholder ?? null,
      helpText: body.helpText ?? null,
      options: asJson(options),
      config: config as Prisma.InputJsonValue | null,
      requiredByDefault: body.requiredByDefault ?? false,
      minLength: body.minLength ?? null,
      maxLength: body.maxLength ?? null,
      isActive: body.isActive ?? true,
    });
    await recordAudit({
      actorId,
      action: AuditAction.FormFieldCreate,
      targetType: AuditTargetType.FormField,
      targetId: created.id,
      metadata: { key: created.key, type: created.type },
    });
    return toFieldDefinitionDTO(created);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "form.a_field_with_that_key_already" });
    }
    throw error;
  }
}

export async function editField(
  id: string,
  body: UpdateFieldBody,
  reach: OrgReach,
  actorId: string | null = null,
): Promise<FormFieldDefinitionDTO> {
  assertSpeaksForTheInstance(reach, FORM_QUESTIONS_ARE_THE_INSTANCES);
  const existing = await findFieldDefinitionById(id);
  if (!existing) {
    throw new NotFoundError({ messageKey: "form.field_not_found" });
  }

  // F-193: the key is the name every answer, condition and export column is
  // stored under. A question that a form has cannot take another name; the
  // label is what an operator wants to change.
  if (body.key !== undefined && body.key !== existing.key) {
    if ((await countAssignmentsForField(id)) > 0) {
      throw new ConflictError({ messageKey: "form.field_key_in_use" });
    }
  }

  // Re-validate options against the effective type (the new one if the type is
  // being changed, otherwise the current one).
  const effectiveType = body.type ?? existing.type;
  const options =
    body.options !== undefined || body.type !== undefined
      ? normalizeOptions(effectiveType, body.options ?? undefined)
      : undefined;
  // Re-validated on a type change too: a FILE field renamed to a TEXT field
  // must not keep an upload policy nothing will ever read.
  const config =
    body.config !== undefined || body.type !== undefined
      ? await normalizeFieldConfig(
          effectiveType,
          // NOT `??` (#819): `config: null` is the caller clearing the policy,
          // and `??` folded that into "the caller said nothing" — which also
          // made a FILE field carrying a policy impossible to retype, because
          // the cleared config resolved back to the stale one and the non-FILE
          // guard refused it. There was no payload that succeeded.
          patchedValue(body.config, existing.config as FormFieldConfig | null),
        )
      : undefined;

  // The RESULTING range, merged over what is stored (#822) — a PATCH that
  // lowers only `maxLength` under a stored `minLength` is exactly the request a
  // check on the payload alone cannot see. Same posture as the content surface.
  assertRangePossible(
    body.minLength !== undefined ? body.minLength : existing.minLength,
    body.maxLength !== undefined ? body.maxLength : existing.maxLength,
    "content.field_length_range_impossible",
    ["minLength", "maxLength"],
  );

  try {
    const updated = await updateFieldDefinition(id, {
      key: body.key,
      label: body.label,
      type: body.type,
      placeholder: body.placeholder,
      helpText: body.helpText,
      options: options === undefined ? undefined : asJson(options),
      config: config === undefined ? undefined : (config as Prisma.InputJsonValue | null),
      requiredByDefault: body.requiredByDefault,
      minLength: body.minLength,
      maxLength: body.maxLength,
      isActive: body.isActive,
    });
    await recordAudit({
      actorId,
      action: AuditAction.FormFieldUpdate,
      targetType: AuditTargetType.FormField,
      targetId: id,
      metadata: {
        key: updated.key,
        changed: Object.keys(body).filter((k) => body[k as keyof UpdateFieldBody] !== undefined),
      },
    });
    return toFieldDefinitionDTO(updated);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "form.a_field_with_that_key_already" });
    }
    throw error;
  }
}

export async function removeField(
  id: string,
  reach: OrgReach,
  actorId: string | null = null,
): Promise<void> {
  assertSpeaksForTheInstance(reach, FORM_QUESTIONS_ARE_THE_INSTANCES);
  const existing = await findFieldDefinitionById(id);
  if (!existing) {
    throw new NotFoundError({ messageKey: "form.field_not_found" });
  }
  const inUse = await countAssignmentsForField(id);
  if (inUse > 0) {
    throw new ConflictError({ messageKey: "form.field_in_use" });
  }
  await deleteFieldDefinition(id);
  await recordAudit({
    actorId,
    action: AuditAction.FormFieldDelete,
    targetType: AuditTargetType.FormField,
    targetId: id,
    metadata: { key: existing.key },
  });
}

// ---- Forms ----

/**
 * Turns the admin's field-assignment payload into persistable rows: verifies
 * every fieldId exists and none is listed twice, and defaults order to the
 * array position when not given.
 */
async function buildAssignments(
  fields: FormFieldAssignmentInput[],
  alreadyOnForm: ReadonlySet<string> = new Set(),
): Promise<AssignmentRow[]> {
  if (fields.length === 0) {
    return [];
  }
  const ids = fields.map((f) => f.fieldId);
  if (new Set(ids).size !== ids.length) {
    throw new ValidationError(
      { fields: "form.a_field_can_only_be_added" },
      { messageKey: "form.a_field_can_only_be_added" },
    );
  }
  const found = await findFieldDefinitionsByIds(ids);
  if (found.length !== ids.length) {
    // A field id the caller NAMED that resolves to nothing — the same rule as
    // every other unknown reference in a body (`docs/api-contract-standards.md`
    // §1), and it was the one refusal on this surface with no field at all.
    throw new ValidationError(
      { fields: "form.one_or_more_field_ids_do" },
      { messageKey: "form.one_or_more_field_ids_do" },
    );
  }

  // F-229: a retired question is not offered for choosing and cannot be added.
  // One the form already has is allowed to stay: this payload REPLACES the
  // whole set, so refusing it would make a form unsaveable the day somebody
  // retires one of its questions.
  const inactive = found.find((d) => !d.isActive && !alreadyOnForm.has(d.id));
  if (inactive) {
    throw new ValidationError(
      { fields: "form.field_inactive" },
      { messageKey: "form.field_inactive", params: { key: inactive.key } },
    );
  }

  // 🔴 T58.2 AC 5 — the whole field set arrives in one payload here, so this is
  // the moment the condition graph can be checked at all: a condition naming a
  // field the form does not have, naming itself, or closing a cycle is refused
  // now rather than discovered by a visitor whose submission hangs or whose
  // field can never appear.
  const keyOf = new Map(found.map((definition) => [definition.id, definition.key]));
  assertConditionsResolvable(
    fields.map((f) => ({ key: keyOf.get(f.fieldId) ?? f.fieldId, visibleWhen: f.visibleWhen })),
    "fields",
  );

  // F-229: left unsaid, `required` is what the question itself says it is.
  const requiredByDefault = new Map(found.map((d) => [d.id, d.requiredByDefault]));
  return fields.map((f, index) => ({
    fieldId: f.fieldId,
    required: f.required ?? requiredByDefault.get(f.fieldId) ?? false,
    sortOrder: f.sortOrder ?? index,
    labelOverride: f.labelOverride ?? null,
    visibleWhen: f.visibleWhen ?? null,
  }));
}

export async function listAllForms(
  query: ListQueryInput & { slug?: string } = {},
  organizationId: string,
) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = formListContract.resolve(query, dateContext);
  const { rows, total } = await listFormsPage({
    filter: query.slug === undefined ? where : { AND: [where, { slug: query.slug }] },
    orderBy,
    skip: page.skip,
    take: page.take,
    organizationId,
  });
  return { forms: rows.map(toFormDTO), ...pageMeta(total, page) };
}

/**
 * One form, as its own organisation sees it (#846).
 *
 * `organizationId` is a required argument and that is the fix: the previous
 * signature could not narrow, so an operator holding `forms:manage` in one
 * tenant read another tenant's `notifyEmails` — the addresses its leads go to —
 * and its `honeypotKey`, which is the hidden field name that catches bots and
 * is therefore the one field a spammer needs to leave alone.
 *
 * A form belonging to somebody else answers 404 rather than 403. A 403 would
 * confirm the id exists, which turns the endpoint into a way to enumerate other
 * organisations' forms; a real operator has no legitimate way to know the id
 * either way, so the two answers carry the same information to them and
 * different information to somebody guessing.
 */
export async function getForm(id: string, organizationId: string): Promise<FormDTO> {
  const form = await findFormByIdForOrg(id, organizationId);
  if (!form) {
    throw new NotFoundError({ messageKey: "form.form_not_found" });
  }
  return { ...toFormDTO(form), usedBy: await usesOfForm(form) };
}

/** The setting naming, by id, the forms whose submissions open a helpdesk ticket. */
const INTAKE_FORMS_SETTING = "helpdesk_intake_forms";

/**
 * What this instance has stored that names a form: the content types whose
 * enquiry it is (by slug), and its own organisation's helpdesk intake (by id).
 * The intake value is one text, split as the intake itself splits it.
 */
async function usesOfForm(form: {
  id: string;
  slug: string;
  organizationId: string;
}): Promise<FormUse[]> {
  const [types, intake] = await Promise.all([
    findContentTypesUsingForm(form.slug),
    resolveSettingValue(INTAKE_FORMS_SETTING, organizationById(form.organizationId)),
  ]);
  const opensTickets = typeof intake === "string" && intake.split(/[\s,]+/).includes(form.id);
  return [
    ...types.map((type) => ({ kind: "content_type_case" as const, ...type })),
    ...(opensTickets
      ? [{ kind: "helpdesk_intake" as const, id: null, key: INTAKE_FORMS_SETTING, name: null }]
      : []),
  ];
}

/**
 * F-191: the trap's name is a hidden input a visitor never sees. When a question
 * has the same key the visitor's answer to it IS the trap: the submission is
 * accepted, told "thank you", and thrown away. Refused when the form is saved,
 * whichever half (the trap or the question) is being changed.
 */
async function assertTrapIsNoQuestion(
  honeypotKey: string | null | undefined,
  fieldIds: readonly string[],
): Promise<void> {
  if (!honeypotKey || fieldIds.length === 0) return;
  const definitions = await findFieldDefinitionsByIds([...fieldIds]);
  if (definitions.some((d) => d.key === honeypotKey)) {
    throw new ValidationError(
      { honeypotKey: "form.honeypot_is_a_question" },
      { messageKey: "form.honeypot_is_a_question", params: { key: honeypotKey } },
    );
  }
}

export async function createNewForm(
  body: CreateFormBody,
  organizationId: string,
  actorId: string | null = null,
): Promise<FormDTO> {
  const assignments = await buildAssignments(body.fields ?? []);
  await assertTrapIsNoQuestion(
    body.honeypotKey,
    assignments.map((a) => a.fieldId),
  );
  try {
    const created = await createForm(
      {
        organizationId,
        slug: body.slug,
        title: body.title,
        description: body.description ?? null,
        status: body.status,
        ackSubject: body.ackSubject ?? null,
        ackHeadline: body.ackHeadline ?? null,
        ackBody: body.ackBody ?? null,
        honeypotKey: body.honeypotKey ?? null,
        notifyEmails: normalizeNotifyEmails(body.notifyEmails),
      },
      assignments,
    );
    await recordAudit({
      actorId,
      action: AuditAction.FormCreate,
      targetType: AuditTargetType.Form,
      targetId: created.id,
      metadata: { slug: created.slug, status: created.status },
    });
    return toFormDTO(created);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "form.a_form_with_that_slug_already" });
    }
    throw error;
  }
}

export async function editForm(
  id: string,
  body: UpdateFormBody,
  organizationId: string,
  actorId: string | null = null,
): Promise<FormDTO> {
  // Scoped for the same reason as `getForm` (#846), and the stakes are higher
  // here: this path did not merely disclose another tenant's form, it rewrote
  // it.
  const existing = await findFormByIdForOrg(id, organizationId);
  if (!existing) {
    throw new NotFoundError({ messageKey: "form.form_not_found" });
  }
  const assignments =
    body.fields !== undefined
      ? await buildAssignments(body.fields, new Set(existing.fields.map((a) => a.fieldId)))
      : undefined;
  await assertTrapIsNoQuestion(
    body.honeypotKey !== undefined ? body.honeypotKey : existing.honeypotKey,
    (assignments !== undefined ? assignments : existing.fields).map((a) => a.fieldId),
  );
  try {
    const updated = await updateForm(
      id,
      {
        slug: body.slug,
        title: body.title,
        description: body.description,
        status: body.status,
        ackSubject: body.ackSubject,
        ackHeadline: body.ackHeadline,
        ackBody: body.ackBody,
        honeypotKey: body.honeypotKey,
        notifyEmails:
          body.notifyEmails !== undefined ? normalizeNotifyEmails(body.notifyEmails) : undefined,
      },
      assignments,
    );
    const publishing = body.status === "PUBLISHED" && existing.status !== "PUBLISHED";
    await recordAudit({
      actorId,
      action: publishing ? AuditAction.FormPublish : AuditAction.FormUpdate,
      targetType: AuditTargetType.Form,
      targetId: id,
      metadata: {
        slug: updated.slug,
        changed: Object.keys(body).filter((k) => body[k as keyof UpdateFormBody] !== undefined),
        ...(body.status !== undefined && body.status !== existing.status
          ? { from: existing.status, to: body.status }
          : {}),
      },
    });
    return toFormDTO(updated);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "form.a_form_with_that_slug_already" });
    }
    throw error;
  }
}

/**
 * Delete a form that never collected anything (#846, #847).
 *
 * Two defects met on this one function. It was unscoped, so another tenant's
 * form could be deleted; and `FormSubmission.form` is `onDelete: Cascade`, so
 * the delete took every submission with it — names, addresses, answers and
 * reply threads — answering 204 and reporting no count. Together they meant an
 * administrator of one organisation could destroy another's entire lead history
 * for a form.
 *
 * The refusal is modelled on `removeField` above, which counts its assignments
 * and answers 409. The contrast was the argument for it: `FormField.field` is
 * `onDelete: Restrict`, so the field VOCABULARY was protected by the database
 * while the customer's DATA was not.
 *
 * A soft delete was the alternative and was rejected: it needs a column, a
 * migration, and a new obligation on every read in this surface to remember to
 * exclude it. The retire path already exists — `FormStatus.DISABLED`, which
 * `submitForm` already honours by accepting only `PUBLISHED` — so a form that
 * should stop collecting is disabled, and deletion stays for forms that never
 * collected.
 */
export async function removeForm(
  id: string,
  organizationId: string,
  actorId: string | null = null,
): Promise<void> {
  const existing = await findFormByIdForOrg(id, organizationId);
  if (!existing) {
    throw new NotFoundError({ messageKey: "form.form_not_found" });
  }
  // Counted and deleted under one lock on the form (F-192), so a lead that
  // arrives in between is refused for, not deleted with the form.
  const outcome = await deleteFormIfEmpty(id);
  if (outcome === "has_submissions") {
    throw new ConflictError({ messageKey: "form.form_has_submissions" });
  }
  if (outcome === "gone") {
    throw new NotFoundError({ messageKey: "form.form_not_found" });
  }
  await recordAudit({
    actorId,
    action: AuditAction.FormDelete,
    targetType: AuditTargetType.Form,
    targetId: id,
    metadata: { slug: existing.slug },
  });
}
