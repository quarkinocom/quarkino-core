import { findReadableEntry } from "../../modules/content/public/readers.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { organizationById } from "../settings/setting-resolution.js";
import {
  findContentTypeById,
  findContentTypeByKey,
} from "../../repositories/content/content-type.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import {
  appendCaseEvent,
  createCase,
  findCaseByTrackingCode,
  findCaseForUser,
  listCaseEvents,
  listCasesForUserPage,
  setCaseStatus,
  updateCaseData,
} from "../../repositories/case/case.repository.js";
import { listCaseDocuments } from "../../repositories/case/case-document.repository.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { notify } from "../notifications/notify.js";
import {
  customerMayEdit,
  resolveCaseConfig,
  statusAfterSubmit,
  validateCaseData,
} from "./case-config.service.js";
import { getCaseTrackingPrefix } from "../settings/case-settings.js";
import type { CaseTypeConfig } from "../../models/content/content-relations.config.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { pageMeta } from "../../utils/pagination.js";
import { defaultListContract, type ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

export interface CaseActor {
  id: string;
}

type CaseRow = Awaited<ReturnType<typeof findCaseForUser>>;

/** Load the case's type config, or throw if it's somehow no longer a case type. */
async function configForCase(contentTypeId: string): Promise<CaseTypeConfig> {
  const type = await findContentTypeById(contentTypeId);
  const config = type ? resolveCaseConfig(type.config) : null;
  if (!config) throw new ConflictError({ messageKey: "case.this_case_s_type_is_no" });
  return config;
}

function toCaseSummary(row: NonNullable<CaseRow>) {
  return {
    id: row.id,
    status: row.status,
    trackingCode: row.trackingCode,
    entryId: row.entryId,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Open a case for a case-enabled entry: validate the dynamic data, create a DRAFT. */
export async function createCaseForUser(
  actor: CaseActor,
  input: { type: string; slug: string; data?: unknown; locale?: string },
) {
  const type = await findContentTypeByKey(input.type);
  if (!type || !type.isActive) throw new NotFoundError({ messageKey: "content.type_not_found" });
  const config = resolveCaseConfig(type.config);
  if (!config) throw new BadRequestError({ messageKey: "case.this_content_type_does_not_accept" });
  // 🔒 A case is opened on an entry its author may read (F-054). An account is
  // a person's across every shop, so no storefront narrows it.
  const entry = await findReadableEntry(type.id, input.slug, await localeOrDefault(input.locale), {
    userId: actor.id,
    storefront: null,
  });
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });

  const data = await validateCaseData(config, input.data);
  const created = await createCase({
    // The entry's organisation (F-253): its officers are the ones who work the
    // case, and the ops inbox is resolved as that organisation sees it.
    organizationId: entry.organizationId,
    userId: actor.id,
    contentTypeId: type.id,
    entryId: entry.id,
    status: config.initialStatus,
    data: data as Prisma.InputJsonValue,
    trackingPrefix: await getCaseTrackingPrefix(),
  });
  await appendCaseEvent({
    caseId: created.id,
    type: "created",
    toStatus: config.initialStatus,
    actorId: actor.id,
  });
  return { ...toCaseSummary(created), data: created.data };
}

/** Edit the dynamic data of a not-yet-submitted case (own only). */
export async function updateCaseDataForUser(actor: CaseActor, id: string, data: unknown) {
  const row = await findCaseForUser(id, actor.id);
  if (!row) throw new NotFoundError({ messageKey: "case.case_not_found" });
  const config = await configForCase(row.contentTypeId);
  // Status, not `submittedAt` (#888) — see `customerMayEdit`.
  if (!customerMayEdit(config, row.status))
    throw new ConflictError({ messageKey: "case.a_submitted_case_can_no_longer" });
  const clean = await validateCaseData(config, data);
  const updated = await updateCaseData(id, clean as Prisma.InputJsonValue);
  return { ...toCaseSummary(updated), data: updated.data };
}

/** Submit a draft case: advance its status, stamp `submittedAt`, notify. */
export async function submitCaseForUser(actor: CaseActor, id: string) {
  const row = await findCaseForUser(id, actor.id);
  if (!row) throw new NotFoundError({ messageKey: "case.case_not_found" });
  const config = await configForCase(row.contentTypeId);
  if (!customerMayEdit(config, row.status))
    throw new ConflictError({ messageKey: "case.this_case_has_already_been_submitted" });
  // Re-validate so an incomplete draft can't be submitted.
  await validateCaseData(config, row.data);

  const nextStatus = statusAfterSubmit(config, row.status);
  /*
   * 🔴 `submittedAt` is stamped ONCE and never rewritten (#888 AC1). A case an
   * operator sent back for more information is re-submitted by this same path,
   * and overwriting the stamp would make "when did this applicant first
   * submit" unanswerable — silently, and differently for every case that ever
   * went round twice. The timeline carries the second move; the column carries
   * the first submission, which is what it has always meant.
   */
  const updated = await setCaseStatus(id, nextStatus, row.submittedAt ? undefined : new Date());
  const event = await appendCaseEvent({
    caseId: id,
    type: row.submittedAt ? "resubmitted" : "submitted",
    fromStatus: row.status,
    toStatus: nextStatus,
    actorId: actor.id,
  });

  const owner = await findUserById(actor.id);
  const label = config.label ?? "case";
  // The inbox row is written by `notify()` like every other channel since M41
  // T41.3b — routed to the `inbox` kind rather than written here.
  if (owner) {
    await notify(
      "case.submitted",
      // `caseId` is in the context for the INBOX row's `data`, which the event
      // declares via `inboxData`. It is a declared variable, so a template may
      // use it too.
      { caseLabel: label, trackingCode: updated.trackingCode, caseId: id },
      { user: contactAddressOf(owner), dedupeKey: `case-submitted-${event.id}` },
    );
    await notify(
      "case.submitted.ops",
      {
        caseLabel: label,
        trackingCode: updated.trackingCode,
        // What staff reach the person by: their email, else their phone.
        email: owner.email ?? owner.phone ?? "",
      },
      {
        // By the timeline event, so a case sent back and answered again notifies
        // the owner and the officers again (F-254).
        dedupeKey: `case-submitted-ops-${event.id}`,
        // The ops inbox is resolved as the CASE's organisation sees it (#153):
        // a company's cases reach that company's staff, and one that has not
        // named its own inbox still reaches the instance's.
        organization: organizationById(updated.organizationId),
      },
    );
  }
  return toCaseSummary(updated);
}

export async function listUserCases(actor: CaseActor, query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = defaultListContract.resolve(query, dateContext);
  const { rows, total } = await listCasesForUserPage(actor.id, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { cases: rows.map(toCaseSummary), ...pageMeta(total, page) };
}

/** A case detail with its timeline + a per-status document summary (own only). */
export async function getUserCase(actor: CaseActor, id: string) {
  const row = await findCaseForUser(id, actor.id);
  if (!row) throw new NotFoundError({ messageKey: "case.case_not_found" });
  const [events, documents, type] = await Promise.all([
    listCaseEvents(id),
    listCaseDocuments(id),
    // `resolveCaseConfig`, not `configForCase`: the pure resolver returns null
    // where the wrapper throws a 409, and a READ of a case whose type stopped
    // being a case type should still answer with the case. Catching the throw
    // would do the same thing and leave `GET /me/cases/{id}` declaring a status
    // it cannot produce — the status-coverage rule reads the chain, not the
    // `.catch`, and a contract padded with unreachable statuses is worth less.
    findContentTypeById(row.contentTypeId),
  ]);
  const config = resolveCaseConfig(type?.config ?? null);
  const docCounts = documents.reduce<Record<string, number>>((acc, d) => {
    acc[d.status] = (acc[d.status] ?? 0) + 1;
    return acc;
  }, {});
  return {
    ...toCaseSummary(row),
    // AC5 — said out loud rather than left for the client to infer from
    // `submittedAt`, which is exactly the inference #888 was. The admin view
    // answers the same question from the same predicate.
    editableByCustomer: config ? customerMayEdit(config, row.status) : false,
    data: row.data,
    timeline: events.map((e) => ({
      type: e.type,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      note: e.note,
      at: e.createdAt.toISOString(),
    })),
    documents: { total: documents.length, byStatus: docCounts },
  };
}

/**
 * Public case tracking (T22.3) — only when the type enables `guestTracking`. The
 * (trackingCode, email) pair must match the owner; any mismatch is a 404 so a
 * code alone reveals nothing.
 */
export async function trackCase(input: { trackingCode: string; email: string }) {
  const row = await findCaseByTrackingCode(input.trackingCode.trim());
  if (!row) throw new NotFoundError({ messageKey: "case.case_not_found" });
  const config = await configForCase(row.contentTypeId).catch(() => null);
  if (!config || !config.guestTracking)
    throw new NotFoundError({ messageKey: "case.case_not_found" });
  const owner = await findUserById(row.userId);
  // Tracking a case as a guest proves an email address. A case whose owner has
  // none (M80 T80.16) is not tracked this way: the same answer.
  if (!owner?.email || owner.email.toLowerCase() !== input.email.trim().toLowerCase()) {
    throw new NotFoundError({ messageKey: "case.case_not_found" });
  }
  const events = await listCaseEvents(row.id);
  return {
    trackingCode: row.trackingCode,
    status: row.status,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    timeline: events.map((e) => ({
      type: e.type,
      toStatus: e.toStatus,
      at: e.createdAt.toISOString(),
    })),
  };
}
