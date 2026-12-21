import {
  ANONYMOUS_READER,
  findReadableEntry,
  type EntryReader,
} from "../../modules/content/public/readers.js";
import {
  readContentTypeConfig,
  type CaseTypeConfig,
} from "../../models/content/content-relations.config.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { findFormBySlug } from "../../repositories/form/form.repository.js";
import type { PublicFormFieldDTO } from "../../models/form/form.types.js";
import { toPublicFormDTO } from "../form/mappers.js";
import { validateSubmission } from "../form/validation.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/**
 * The generic case engine's configuration layer (M22 T22.2). A content type
 * becomes a "case type" purely via `config.case`; nothing here is
 * immigration-specific. Statuses/required-docs/guest-access are all read from
 * config, so a project customizes them with no migration.
 */

/** The active case config for a type's stored `config`, or null when not a case type. */
export function resolveCaseConfig(contentTypeConfig: unknown): CaseTypeConfig | null {
  const cfg = readContentTypeConfig(contentTypeConfig).case;
  return cfg && cfg.enabled ? cfg : null;
}

/** The form fields backing a case type's dynamic data (empty when no form is attached). */
export async function getCaseFormFields(
  config: CaseTypeConfig,
): Promise<PublicFormFieldDTO[] | null> {
  if (!config.formSlug) return [];
  const form = await findFormBySlug(config.formSlug, "public");
  /*
   * 🔴 #926, and THREE answers rather than two.
   *
   * `[]` means the type attaches no form. `null` means it attaches one the
   * public may not see — a draft, served here until now while `/forms/{slug}`
   * refused the same form. Conflating them would let a case be created, filled
   * and submitted with no dynamic data at all, silently, because the form
   * backing it was still a draft.
   *
   * 🔴 The refusal is NOT raised here, and that is deliberate. This helper has
   * two callers with two right answers — the public view owes the 404
   * `/forms/{slug}` gives, and the validator owes something a validator may
   * raise. #859's rule exists for exactly this: a function that builds field
   * errors must not have the status of one of its refusals decided by a lookup
   * helper. So the helper reports, and each caller decides.
   */
  return form ? toPublicFormDTO(form).fields : null;
}

/**
 * Validate a case's dynamic `data` against its type's form (reusing the M9
 * engine). Returns the cleaned, keyed object to persist; a 422 (per-field map)
 * on failure. With no attached form, no dynamic data is stored.
 */
export async function validateCaseData(
  config: CaseTypeConfig,
  data: unknown,
): Promise<Record<string, unknown>> {
  const fields = await getCaseFormFields(config);
  // The type names a form that is no longer public. Refused rather than
  // validated against nothing — a case whose form was unpublished mid-flight
  // must not be fillable, and must not quietly persist an empty `data`.
  if (fields === null) {
    throw new ConflictError({ messageKey: "case.case_form_not_available" });
  }
  if (fields.length === 0) return {};
  const raw = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const { cleaned, errors } = validateSubmission(fields, raw);
  if (Object.keys(errors).length > 0)
    throw new ValidationError(errors, { messageKey: "validation.failed" });
  const out: Record<string, unknown> = {};
  for (const c of cleaned) out[c.key] = c.value;
  return out;
}

export function assertStatusAllowed(config: CaseTypeConfig, status: string): void {
  if (!config.statuses.includes(status)) {
    throw new BadRequestError({ messageKey: "case.invalid_status", params: { status } });
  }
}

export function isTerminalStatus(config: CaseTypeConfig, status: string): boolean {
  return (config.terminalStatuses ?? []).includes(status);
}

/**
 * Assert a status transition is allowed. `to` must be a configured status; when
 * a `transitions` map is present it acts as a guided flow, otherwise any status
 * in the set is reachable.
 */
export function assertTransition(config: CaseTypeConfig, from: string, to: string): void {
  assertStatusAllowed(config, to);
  if (!config.transitions) return;
  const allowed = config.transitions[from] ?? [];
  if (!allowed.includes(to)) {
    throw new ConflictError({ messageKey: "case.invalid_transition", params: { from, to } });
  }
}

/**
 * May the CUSTOMER still write to a case in this status? (#888)
 *
 * 🔴 Derived from the STATUS, never from `submittedAt`. Editability used to be
 * `!row.submittedAt`, which is a proxy for "the customer has finished" and
 * stops being one the moment an operator moves the case backwards to ask a
 * question: the stamp stays, the case stays locked, and the applicant cannot
 * answer what they were just asked. Clearing the stamp instead would lose when
 * the case was first submitted — a fact the timeline and every downstream
 * report are entitled to.
 *
 * Two ways in, and both are configured rather than inferred:
 *
 *  - the initial status, which is what a draft is;
 *  - any status the type lists in `awaitsCustomerStatuses` (§6.17 A).
 *
 * One predicate, and both readers call it — the customer's own view and the
 * admin's — so the two surfaces cannot disagree about whether the applicant can
 * type into the case the operator is looking at.
 */
export function customerMayEdit(config: CaseTypeConfig, status: string): boolean {
  if (status === config.initialStatus) return true;
  return config.awaitsCustomerStatuses?.includes(status) ?? false;
}

/**
 * The status a case moves to on submit — the first transition out of the status
 * it is in, else the next in the list.
 *
 * 🔴 Relative to `from`, not always to `initialStatus` (#888). A case an
 * operator sent back to `needs_info` is re-submitted by the same path, and a
 * fixed answer would have sent it to `submitted` — behind where it already was,
 * past the review it had already had, and through a transition the type's own
 * `transitions` map forbids. `from` defaults to the initial status, so a draft
 * submits exactly where it always did.
 */
export function statusAfterSubmit(config: CaseTypeConfig, from = config.initialStatus): string {
  const onward = config.transitions?.[from];
  if (onward && onward.length > 0) return onward[0]!;
  const idx = config.statuses.indexOf(from);
  return config.statuses[idx + 1] ?? from;
}

export interface CaseFormView {
  type: string;
  slug: string;
  label: string | null;
  statuses: string[];
  initialStatus: string;
  guestTracking: boolean;
  requiredDocTypes: { key: string; label: string; required: boolean }[];
  fields: PublicFormFieldDTO[];
}

/**
 * The public case-form view for a program entry (T22.2): the dynamic form's
 * fields + statuses + required-doc checklist, so the frontend can render the
 * "start a case" form. 404 when the type isn't a case type or the entry isn't a
 * published entry of it.
 */
export async function getCaseFormView(
  typeKey: string,
  slug: string,
  opts: { locale?: string; reader?: EntryReader } = {},
): Promise<CaseFormView> {
  const type = await findContentTypeByKey(typeKey);
  if (!type || !type.isActive) throw new NotFoundError({ messageKey: "content.type_not_found" });
  const config = resolveCaseConfig(type.config);
  if (!config) throw new NotFoundError({ messageKey: "case.this_content_type_is_not_a" });
  // 🔒 Through the reader's gate (F-054), the narrowest reader when none is named.
  const entry = await findReadableEntry(
    type.id,
    slug,
    await localeOrDefault(opts.locale),
    opts.reader ?? ANONYMOUS_READER,
  );
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });

  // The same refusal `/forms/{slug}` gives for the same form (#926 AC1). Owned
  // by this surface rather than by the lookup, so the validator beside it can
  // answer differently without either of them inheriting the other's status.
  const fieldsForView = await getCaseFormFields(config);
  if (fieldsForView === null) throw new NotFoundError({ messageKey: "form.form_not_found" });

  return {
    type: typeKey,
    slug,
    label: config.label ?? null,
    statuses: config.statuses,
    initialStatus: config.initialStatus,
    guestTracking: config.guestTracking ?? false,
    requiredDocTypes: (config.requiredDocTypes ?? []).map((d) => ({
      key: d.key,
      label: d.label,
      required: d.required ?? false,
    })),
    fields: fieldsForView,
  };
}
