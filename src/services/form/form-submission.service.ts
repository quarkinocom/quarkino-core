import { randomBytes } from "node:crypto";
import type { Prisma } from "../../generated/prisma/client.js";
import { findPublicForm } from "../../repositories/form/form.repository.js";
import { createSubmission } from "../../repositories/form/form-submission.repository.js";
import {
  findAssetsByIds,
  markAssetIntentsUsed,
} from "../../repositories/media/asset.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { uploadFormFile } from "../media/media.service.js";
import { POLICY_KEY } from "../media/policy-defaults.js";
import { policyKeyFrom } from "../media/policy-resolution.js";
import { assetReferenceRefusal, formFieldIntent } from "../media/asset-intent.js";
import { toPublicFormDTO } from "./mappers.js";
import type { FormFieldConfig } from "../../models/form/form.types.js";
import { validateSubmission, type CleanedValue } from "./validation.js";
import { getGlobalLeadRecipients, parseEmailList } from "../settings/notification-settings.js";
import { organizationById } from "../settings/setting-resolution.js";
import { notify } from "../notifications/notify.js";
import { loadOneEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { mergeRecord } from "../../i18n/translatable.js";
import { formTranslatable } from "./form.translatables.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../utils/app-error.js";

/** A single label/value row rendered into the ops lead notification. */
interface LeadNotificationValue {
  label: string;
  value: string;
}

export interface SubmitFormParams {
  slug: string;
  /** The storefront's organisation, or null for the whole instance (#1106, F-056). */
  storefront?: string | null;
  values: Record<string, unknown>;
  /** Set when the submitter is authenticated (optional auth). */
  userId?: string;
  ipAddress?: string;
  userAgent?: string;
  /** The request locale — the ack email copy is resolved in it (M28 T28.8). */
  locale?: string;
}

export interface SubmitFormResult {
  id: string;
  message: string;
}

/**
 * An id shaped like a stored submission's (a cuid: `c` and 24 lowercase letters
 * and digits) for the honeypot's answer (F-624). It names nothing; it exists so
 * the trap and a real submission cannot be told apart by their answers.
 */
function plausibleSubmissionId(): string {
  return `c${BigInt(`0x${randomBytes(16).toString("hex")}`)
    .toString(36)
    .padStart(25, "0")
    .slice(-24)}`;
}

function firstString(
  cleaned: CleanedValue[],
  predicate: (c: CleanedValue) => boolean,
): string | null {
  const hit = cleaned.find((c) => predicate(c) && typeof c.value === "string" && c.value !== "");
  return hit ? (hit.value as string) : null;
}

const NAME_KEYS = new Set(["full_name", "name", "first_name"]);

/**
 * Resolves who to notify about a new lead: the form's own `notifyEmails` if set,
 * otherwise the `lead_notification_emails` setting. Both are validated; a
 * malformed configured address is dropped rather than failing the submission.
 *
 * The setting is read as the FORM's organisation sees it (#153), so a company's
 * leads reach that company's people. A form belonging to the instance, or an
 * organisation that has not named its own list, still reaches the instance's.
 */
async function resolveLeadRecipients(
  formNotifyEmails: string[],
  organizationId: string,
): Promise<string[]> {
  const perForm = parseEmailList(formNotifyEmails.join(","));
  if (perForm.length > 0) return perForm;
  return getGlobalLeadRecipients(organizationById(organizationId));
}

/** Flattens the cleaned values into printable label/value rows for the ops email. */
function toLeadValues(
  cleaned: CleanedValue[],
  honeypotKey: string | null,
): LeadNotificationValue[] {
  const rows: LeadNotificationValue[] = [];
  for (const c of cleaned) {
    if (c.key === honeypotKey || c.type === "FILE") continue;
    if (c.value === null || c.value === "") continue;
    const value = Array.isArray(c.value) ? c.value.join(", ") : String(c.value);
    if (value.trim() === "") continue;
    rows.push({ label: c.label, value });
  }
  return rows;
}

/**
 * Handles a public form submission (guest or authenticated).
 *
 * - Only PUBLISHED forms accept submissions.
 * - A filled honeypot field is silently accepted but never stored.
 * - Values are validated against the form's fields; failures raise a 422 with
 *   a per-field error map.
 * - For a logged-in user the contact email is taken from their account (never
 *   the payload) to prevent spoofing under someone else's account; the
 *   submission is linked to their user id.
 * - A branded acknowledgement email is enqueued (sent by the worker).
 */
export interface UploadFormFieldFileParams {
  slug: string;
  /** The storefront's organisation, or null for the whole instance (#1106, F-056). */
  storefront?: string | null;
  fieldKey: string;
  body: Buffer;
  contentType: string;
  originalName: string;
  userId?: string;
}

/**
 * Handles a file upload for a form FILE field (step one of a two-step submit).
 * Validates the form is published and the target field is a FILE field, stores
 * the file as an asset (images optimized, PDFs as-is), and returns the asset so
 * the caller can embed its id in the eventual submission.
 */
export async function uploadFormFieldFile(params: UploadFormFieldFileParams) {
  const form = await findPublicForm(params.slug, params.storefront ?? null);
  if (!form) throw new NotFoundError({ messageKey: "form.form_not_found" });
  const publicForm = toPublicFormDTO(form);
  const field = publicForm.fields.find((f) => f.key === params.fieldKey);
  if (!field || field.type !== "FILE") {
    throw new BadRequestError({ messageKey: "form.this_form_has_no_such_file" });
  }
  // WHICH field may be uploaded to is a question for the public descriptor —
  // that is the form as an anonymous caller sees it, and the refusal above must
  // keep answering it. WHICH POLICY governs the bytes is a different question,
  // and it is answered from the stored DEFINITION (#821): the key is operator
  // configuration, and widening the unauthenticated descriptor to carry it
  // would publish a field's whole configuration to reach one value the server
  // already holds. Two questions, two lookups over the same four fields.
  const definition = form.fields.find((a) => a.field.key === params.fieldKey)?.field;
  return uploadFormFile({
    // The form's organisation, matching the submission the file will be
    // embedded in (#707, #755).
    organizationId: form.organizationId,
    body: params.body,
    contentType: params.contentType,
    originalName: params.originalName,
    createdById: params.userId ?? null,
    // What this upload is FOR (#910). The FORM and the FIELD, so that the
    // per-field policy resolved just above is worth what it claims: without the
    // field in the intent a visitor uploads a PNG to an unrestricted `photo`
    // field and submits it as the `passport` value, and the policy that refused
    // the PNG a moment ago never sees it.
    uploadIntent: formFieldIntent(form.id, field.key),
    // The field's policy, falling back to `form_file` — NOT to the module's
    // `FALLBACK_POLICY_KEY` (`default`), which would widen every unconfigured
    // form field that has ever existed. See `policyKeyFrom`.
    policyKey: policyKeyFrom(
      (definition?.config ?? null) as FormFieldConfig | null,
      POLICY_KEY.FormFile,
    ),
  });
}

export async function submitForm(params: SubmitFormParams): Promise<SubmitFormResult> {
  const form = await findPublicForm(params.slug, params.storefront ?? null);
  if (!form) throw new NotFoundError({ messageKey: "form.form_not_found" });

  // What the sender reads, on the page and in the mail, in the language they asked in (#341).
  const defaultLocale = await getDefaultLocale();
  const locale = params.locale ?? defaultLocale;
  const thanks = resolveMessage("form.ack.thanks", locale);

  // Honeypot: a real user never fills the hidden field. Pretend success so a
  // bot gets no signal, but persist nothing.
  if (form.honeypotKey) {
    const trap = params.values[form.honeypotKey];
    if (typeof trap === "string" && trap.trim() !== "") {
      return { id: plausibleSubmissionId(), message: thanks };
    }
  }

  const publicForm = toPublicFormDTO(form);
  const { cleaned, errors } = validateSubmission(publicForm.fields, params.values, params.locale);

  // FILE fields carry an asset id (uploaded via the form upload endpoint).
  //
  // EXISTENCE was the whole check until #910, and existence is not a
  // permission: an unauthenticated submission could name any asset id in the
  // instance — a case document, a data export, another visitor's CV — and the
  // operator opening the lead was shown a file the submitter had no right to
  // attach. The asset must now have been uploaded FOR this form and this field,
  // by this submitter, and not already spent.
  //
  // 🔒 One message for every refusal, deliberately. "That file is not yours"
  // and "no such file" would together make this endpoint an oracle for which
  // asset ids exist, on a surface with no account behind it. The four reasons
  // are separable in `assetReferenceRefusal` and asserted there.
  const fileValues = cleaned.filter(
    (c): c is CleanedValue & { value: string } => c.type === "FILE" && typeof c.value === "string",
  );
  const referenced: string[] = [];
  if (fileValues.length > 0) {
    const assets = new Map(
      (await findAssetsByIds(fileValues.map((c) => c.value))).map((a) => [a.id, a]),
    );
    for (const c of fileValues) {
      const refusal = assetReferenceRefusal(
        assets.get(c.value),
        formFieldIntent(form.id, c.key),
        params.userId ?? null,
      );
      if (refusal) {
        errors[c.key] = "form.uploaded_file_not_found";
      } else {
        referenced.push(c.value);
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, { messageKey: "validation.failed" });
  }

  const account = params.userId ? await findUserById(params.userId) : null;
  const activeAccount = account && !account.deletedAt ? account : null;

  const emailFromValues = firstString(cleaned, (c) => c.type === "EMAIL");
  const contactEmail = activeAccount?.email ?? emailFromValues ?? null;
  const contactPhone =
    firstString(cleaned, (c) => c.type === "PHONE") ?? activeAccount?.phone ?? null;
  // A way to answer the sender: an email, or a phone where a shop's visitors
  // and accounts have only that. Neither is refused before anything is
  // written; the table holds the same rule (`form_submissions_contact_present`).
  if (!contactEmail && !contactPhone) {
    throw new BadRequestError({ messageKey: "form.contact_required" });
  }

  const nameFromValues = firstString(cleaned, (c) => NAME_KEYS.has(c.key));
  const accountName = activeAccount
    ? [activeAccount.firstName, activeAccount.lastName].filter(Boolean).join(" ").trim() || null
    : null;
  const contactName = nameFromValues ?? accountName;

  const submission = await createSubmission({
    formId: form.id,
    // The form's organisation, not the request's — a public submission has no
    // acting organisation, and the one it belongs to is the one that owns the
    // form (#707).
    organizationId: form.organizationId,
    userId: activeAccount?.id ?? null,
    contactName,
    contactEmail,
    contactPhone,
    valuesJson: cleaned as unknown as Prisma.InputJsonValue,
    ipAddress: params.ipAddress ?? null,
    userAgent: params.userAgent ?? null,
    locale: params.locale ?? null,
  });

  // The intents are spent (#910). AFTER the submission exists, not before: a
  // submission that fails on a later rule would otherwise leave the visitor
  // holding an asset they can no longer reference and cannot re-upload, because
  // identical bytes for the same intent dedupe back to the spent row. Spending
  // it here means the only way to lose an upload is to have used it.
  //
  // Single-use is what stops the one attack ownership cannot see: two anonymous
  // visitors of the same form are both `createdById: null`, so nothing tells
  // them apart, and without this the second could reference the first's file
  // for as long as it exists.
  if (referenced.length > 0) {
    await markAssetIntentsUsed(referenced);
  }

  // The submitter's acknowledgement. The form's own ack copy (subject/headline/
  // body) is resolved in the submission locale (fallback default→base; M28
  // T28.8) then passed as context with the same graceful fallbacks the old
  // template applied, so one event serves every form and every language.
  const formTr = await loadOneEntityTranslations("form", form.id);
  const ack = mergeRecord(form, formTr, formTranslatable.fields, locale, defaultLocale);
  const greeting = contactName
    ? resolveMessage("form.ack.greeting_named", locale, { params: { name: contactName } })
    : resolveMessage("form.ack.greeting", locale);
  // 🔒 F-059 — the thank-you goes only to an address the instance has PROVED:
  // the signed-in account's verified email. It used to go to whatever address
  // the payload typed, carrying the name it typed, so a public form was a way
  // to make the instance mail anybody anything at ten an hour per address. A
  // guest is thanked on the page (`message` below); the submission is stored
  // and the form's own recipients are told as before.
  const ackRecipient = activeAccount?.emailVerifiedAt ? activeAccount.email : null;
  if (ackRecipient)
    await notify(
      "form.submission_ack",
      {
        formTitle: ack.title,
        ackSubject: ack.ackSubject?.trim() || resolveMessage("form.ack.subject", locale),
        heading: ack.ackHeadline?.trim() || greeting,
        message:
          ack.ackBody?.trim() ||
          resolveMessage("form.ack.body", locale, { params: { form: ack.title } }),
        submitterName: contactName ?? resolveMessage("form.ack.no_name", locale),
      },
      { user: ackRecipient, dedupeKey: `form-ack-${submission.id}`, locale },
    );

  // Notify ops about the lead (in addition to the submitter's ack). Sent to the
  // form's resolved recipients only; if none are configured, this is skipped.
  const recipients = await resolveLeadRecipients(form.notifyEmails, form.organizationId);
  if (recipients.length > 0) {
    const fieldsText = toLeadValues(cleaned, form.honeypotKey)
      .map((v) => `${v.label}: ${v.value}`)
      .join("\n");
    await notify(
      "form.lead_notification",
      {
        formTitle: form.title,
        submitterName: contactName ?? "—",
        submitterEmail: contactEmail ?? "—",
        submitterPhone: contactPhone ?? "—",
        fieldsText,
      },
      { admin: recipients, dedupeKey: `form-lead-${submission.id}` },
    );
  }

  return { id: submission.id, message: thanks };
}
