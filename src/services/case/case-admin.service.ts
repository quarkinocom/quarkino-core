import { emailsShownTo } from "../user/person-reach.js";
import { listPendingDocumentsPage } from "../../repositories/case/case-document.repository.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { permissionGranted } from "../authz/catalog.js";
import { permissionsOverOrganization } from "../organization/organization-grants.js";
import type { OrgReach } from "../authz/org-reach.js";
import type { findCaseById } from "../../repositories/case/case.repository.js";
import {
  assignCase,
  countOpenCases,
  findCaseInOrganization,
  listCaseEvents,
  listCasesForAdmin,
  setCaseStatus,
  appendCaseEvent,
  type AdminCaseFilter,
} from "../../repositories/case/case.repository.js";
import { listCaseDocuments } from "../../repositories/case/case-document.repository.js";
import {
  findContentTypeById,
  listContentTypes,
} from "../../repositories/content/content-type.repository.js";
import { findFormNamesBySlug } from "../../repositories/form/form.repository.js";
import { findEntriesByIds } from "../../repositories/content/entry.repository.js";
import { findOperatorCandidates } from "../../repositories/authz/admin-reach.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { notify } from "../notifications/notify.js";
import { recordAudit, AuditAction } from "../audit/audit.service.js";
import { BadRequestError, ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { assertTransition, customerMayEdit, resolveCaseConfig } from "./case-config.service.js";
import { resolveAdminActors, type ActorRef } from "../actor/actor.js";
import type { CaseTypeConfig } from "../../models/content/content-relations.config.js";

/**
 * The officer-facing case CRM (M22 T22.6). Every function here runs behind
 * `cases:manage`; the customer's own-scoped read/write path lives in
 * `case.service.ts`. Status changes are **config-guarded** (the same
 * `assertTransition` the customer path uses) and shared by the single and bulk
 * routes, so the transition rules can never diverge.
 */

export interface CaseAdminActor {
  id: string;
  /** The acting organisation's reach (#1062). See `UgcAdminActor` for the shape's reason. */
  reach: OrgReach;
}

type CaseRow = NonNullable<Awaited<ReturnType<typeof findCaseById>>>;

async function accountLabel(userId: string): Promise<{ id: string; email: string | null } | null> {
  const u = await findUserById(userId);
  return u ? { id: u.id, email: u.email } : null;
}

/** The case's type config, or throw if the type is no longer a case type. */
async function configForCase(contentTypeId: string): Promise<CaseTypeConfig> {
  const type = await findContentTypeById(contentTypeId);
  const config = type ? resolveCaseConfig(type.config) : null;
  if (!config) throw new BadRequestError({ messageKey: "case.this_case_s_type_is_no" });
  return config;
}

/**
 * A case as every CRM surface returns it.
 *
 * 🔴 `assignedToId` travelled as a bare cuid (#545) — on the one column that
 * names an OFFICER working the case, and on a surface whose list already went
 * to the trouble of resolving two emails. The rule that forbids that reads
 * response schemas, and these routes had open roots, so it had nothing to read
 * until #922. `actors` is the caller's batch: one query per page.
 */
function toAdminSummary(row: CaseRow, actors?: ReadonlyMap<string, ActorRef>) {
  return {
    id: row.id,
    status: row.status,
    trackingCode: row.trackingCode,
    contentTypeId: row.contentTypeId,
    entryId: row.entryId,
    assignedToId: row.assignedToId,
    assignee: row.assignedToId ? (actors?.get(row.assignedToId) ?? null) : null,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The form each case type's answers are filled on, by the type's id: the one
 * its configuration names NOW, since a case records no form of its own. One
 * read for the page. 🔒 A form outside the caller's reach is absent, as its own
 * read refuses it.
 */
async function formsOfTypes(
  types: readonly (Awaited<ReturnType<typeof findContentTypeById>> | null)[],
  reach: OrgReach,
) {
  const slugs = new Map(
    types.flatMap((type) => {
      const slug = type ? resolveCaseConfig(type.config)?.formSlug : undefined;
      return type && slug ? [[type.id, slug] as const] : [];
    }),
  );
  if (slugs.size === 0) return new Map<string, { id: string; slug: string; title: string }>();
  const forms = await findFormNamesBySlug([...new Set(slugs.values())], reach);
  const bySlug = new Map(forms.map((form) => [form.slug, form]));
  return new Map(
    [...slugs].flatMap(([typeId, slug]) => {
      const form = bySlug.get(slug);
      return form ? [[typeId, form] as const] : [];
    }),
  );
}

/**
 * List cases for the CRM with optional filters, enriched with the owner email,
 * assignee email, resolved entry title, and type key. Lookups are batched over
 * the (bounded) page so the list stays index-backed and cheap.
 */
export async function listCasesForAdminView({
  waiting,
  reach,
  ...filter
}: Omit<AdminCaseFilter, "waitingUnless"> & { waiting?: boolean; reach?: OrgReach }) {
  const { items, total } = await listCasesForAdmin({
    ...filter,
    ...(waiting ? { waitingUnless: await allTerminalStatuses() } : {}),
  });

  const userIds = [
    ...new Set(items.flatMap((c) => [c.userId, c.assignedToId].filter(Boolean) as string[])),
  ];
  const entryIds = [...new Set(items.map((c) => c.entryId).filter(Boolean) as string[])];
  const typeIds = [...new Set(items.map((c) => c.contentTypeId))];

  const [users, entries, types, actors] = await Promise.all([
    Promise.all(userIds.map((id) => findUserById(id))),
    entryIds.length ? findEntriesByIds(entryIds) : Promise.resolve([]),
    Promise.all(typeIds.map((id) => findContentTypeById(id))),
    resolveAdminActors(items.map((c) => c.assignedToId)),
  ]);
  const userMap = new Map(users.filter(Boolean).map((u) => [u!.id, u!.email]));
  const reached: OrgReach = reach ?? {
    organizationId: filter.organizationId,
    orgScope: "own_org",
  };
  const forms = await formsOfTypes(types, reached);
  const owners = await emailsShownTo(
    reached,
    items.map((c) => ({ id: c.userId, email: userMap.get(c.userId) ?? null })),
  );
  const entryMap = new Map(entries.map((e) => [e.id, e.title]));
  const typeMap = new Map(types.filter(Boolean).map((t) => [t!.id, t!.key]));

  return {
    total,
    items: items.map((c) => ({
      ...toAdminSummary(c, actors),
      ownerEmail: owners.get(c.userId) ?? null,
      assigneeEmail: c.assignedToId ? (userMap.get(c.assignedToId) ?? null) : null,
      entryTitle: c.entryId ? (entryMap.get(c.entryId) ?? null) : null,
      typeKey: typeMap.get(c.contentTypeId) ?? null,
      form: forms.get(c.contentTypeId) ?? null,
    })),
  };
}

/** A full case detail for the CRM: `data`, timeline, documents, owner, entry title. */
export async function getCaseForAdminView(id: string, reach: OrgReach) {
  const row = await findCaseInOrganization(id, reach);
  if (!row) throw new NotFoundError({ messageKey: "case.case_not_found" });
  const [events, documents, owner, type, config] = await Promise.all([
    listCaseEvents(id),
    listCaseDocuments(id),
    accountLabel(row.userId),
    findContentTypeById(row.contentTypeId),
    configForCase(row.contentTypeId).catch(() => null),
  ]);
  const entry = row.entryId ? await findEntriesByIds([row.entryId]) : [];
  const assignee = row.assignedToId ? await accountLabel(row.assignedToId) : null;
  // The timeline's actors AND the assignee, in one query. The detail and the
  // list now answer `assignee` with the same shape; before this the list gave
  // `assigneeEmail` and the detail gave `{id, email}` under a different name,
  // which is the drift a shared representation exists to stop.
  const actors = await resolveAdminActors([...events.map((e) => e.actorId), row.assignedToId]);

  return {
    ...toAdminSummary(row, actors),
    typeKey: type?.key ?? null,
    form: (await formsOfTypes([type], reach)).get(row.contentTypeId) ?? null,
    entryTitle: entry[0]?.title ?? null,
    ownerEmail: owner ? ((await emailsShownTo(reach, [owner])).get(owner.id) ?? null) : null,
    ownerUserId: row.userId,
    assigneeEmail: assignee?.email ?? null,
    statuses: config?.statuses ?? [],
    // AC5 — ONE predicate, two readers. An operator looking at a case can see
    // whether the applicant is able to type into it, which is the question they
    // are actually asking when they move it backwards (#888).
    editableByCustomer: config ? customerMayEdit(config, row.status) : false,
    data: row.data,
    documents: documents.map((d) => ({
      id: d.id,
      type: d.type,
      status: d.status,
      reviewerNote: d.reviewerNote,
      reviewedAt: d.reviewedAt?.toISOString() ?? null,
      createdAt: d.createdAt.toISOString(),
    })),
    // 🔴 The timeline answered "who did this" with a bare cuid (#545). The
    // rule that forbids that reads RESPONSE SCHEMAS, and this response had an
    // open root — so there was no schema to read and the violation was
    // invisible until #922 closed it. Resolved in ONE query for the whole
    // timeline, as `resolveAdminActors` exists to be.
    timeline: events.map((e) => ({
      type: e.type,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      note: e.note,
      actorId: e.actorId,
      actor: e.actorId ? (actors.get(e.actorId) ?? null) : null,
      at: e.createdAt.toISOString(),
    })),
  };
}

/**
 * Change a case's status (officer). The move is validated against the type's
 * configured transitions; it appends a timeline event and notifies the owner
 * (in-app + email). `notifyOwner:false` suppresses the per-case email for the
 * bulk path (a batch sends one ops summary, not N emails — D1 posture).
 */
/**
 * Every refusal of moving a case to `status`, and nothing else. The real move
 * and a bulk rehearsal (F-296) both run it.
 */
export async function checkCaseStatusChange(actor: CaseAdminActor, id: string, status: string) {
  const row = await findCaseInOrganization(id, actor.reach);
  if (!row) throw new NotFoundError({ messageKey: "case.case_not_found" });
  const config = await configForCase(row.contentTypeId);
  if (row.status === status) {
    throw new BadRequestError({ messageKey: "case.the_case_is_already_in_that" });
  }
  assertTransition(config, row.status, status);
  return { row, config };
}

export async function changeCaseStatus(
  actor: CaseAdminActor,
  id: string,
  input: { status: string; note?: string },
  opts: { notifyOwner?: boolean } = {},
) {
  const { row, config } = await checkCaseStatusChange(actor, id, input.status);

  const updated = await setCaseStatus(id, input.status);
  const event = await appendCaseEvent({
    caseId: id,
    type: "status_changed",
    fromStatus: row.status,
    toStatus: input.status,
    note: input.note ?? null,
    actorId: actor.id,
  });

  const label = config.label ?? "case";
  // `notifyOwner: false` is the BULK path (M21 T21.5), and it means "do not
  // send a hundred emails" rather than "do not tell them". So the event still
  // fires; it is narrowed to the inbox, which is where a bulk change belongs
  // and which costs nothing. Before M41 the inbox row was written by a separate
  // direct call, so the suppression only ever reached the email — this keeps
  // that behaviour now that both are one path.
  {
    const owner = await findUserById(row.userId);
    if (owner) {
      await notify(
        "case.status_changed",
        {
          caseLabel: label,
          trackingCode: row.trackingCode,
          status: input.status,
          caseId: id,
          // What the officer wrote for the person (F-561); empty when nothing.
          note: input.note ?? "",
        },
        {
          user: contactAddressOf(owner),
          // One per MOVE, by its timeline event (F-254): a case that is sent
          // back for more information twice is told about it twice, and a
          // redelivered job of the same move is still one message.
          dedupeKey: `case-status-${event.id}`,
          ...(opts.notifyOwner === false ? { onlyKinds: ["inbox" as const] } : {}),
        },
      );
    }
  }
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CaseStatusChanged,
    targetType: "case",
    targetId: id,
    metadata: { from: row.status, to: input.status },
  });
  return toAdminSummary(updated, await resolveAdminActors([updated.assignedToId]));
}

/**
 * Whether somebody may be given a case of this organisation.
 *
 * The ASSIGNEE's rights, not the actor's — resolved from their own roles rather
 * than read off a column (M33 T33.1e), over the case's organisation: as one of
 * its own, or for the instance.
 */
async function mayWorkCasesOf(userId: string, organizationId: string): Promise<boolean> {
  return permissionGranted(
    await permissionsOverOrganization(userId, organizationId),
    "cases.process",
  );
}

/**
 * Who may be given this case (#349): whoever `assignCaseToAdmin` accepts, asked
 * with its own test, so the picker offers nobody the assignment refuses.
 */
export async function listCaseAssignees(
  actor: CaseAdminActor & { mayAssign: boolean },
  id: string,
  query: { page: number; pageSize: number },
) {
  // The route asks the read; naming whom to hand work to is handing it out.
  if (!actor.mayAssign) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  const row = await findCaseInOrganization(id, actor.reach);
  if (!row) throw new NotFoundError({ messageKey: "case.case_not_found" });
  const eligible: string[] = [];
  for (const userId of await findOperatorCandidates(row.organizationId)) {
    if (await mayWorkCasesOf(userId, row.organizationId)) eligible.push(userId);
  }
  const start = (query.page - 1) * query.pageSize;
  const page = eligible.slice(start, start + query.pageSize);
  const people = await resolveAdminActors(page);
  return {
    assignees: page.map((userId) => people.get(userId)!),
    total: eligible.length,
    page: query.page,
    pageSize: query.pageSize,
  };
}

/**
 * Assign (or unassign, with `assigneeId:null`) a case to a `cases:manage`
 * admin. A non-existent or non-capable assignee → 400 so a case can't be
 * routed to someone who can't work it.
 */
export async function assignCaseToAdmin(
  actor: CaseAdminActor,
  id: string,
  assigneeId: string | null,
) {
  const row = await findCaseInOrganization(id, actor.reach);
  if (!row) throw new NotFoundError({ messageKey: "case.case_not_found" });

  if (assigneeId) {
    const assignee = await findUserById(assigneeId);
    const works = assignee?.role === "ADMIN" && assignee.status === "ACTIVE" && !assignee.deletedAt;
    if (!works || !(await mayWorkCasesOf(assignee.id, row.organizationId))) {
      throw new BadRequestError({ messageKey: "case.the_assignee_must_be_an_admin" });
    }
  }

  const updated = await assignCase(id, assigneeId);
  await appendCaseEvent({
    caseId: id,
    type: "assigned",
    actorId: actor.id,
    metadata: { assignedToId: assigneeId },
  });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CaseAssigned,
    targetType: "case",
    targetId: id,
    metadata: { assignedToId: assigneeId },
  });
  return toAdminSummary(updated, await resolveAdminActors([updated.assignedToId]));
}

/**
 * The union of every case-enabled type's terminal statuses. Used to count "open"
 * cases without hard-coding any status — a project's custom terminal statuses
 * are honored automatically.
 */
async function allTerminalStatuses(): Promise<string[]> {
  const types = await listContentTypes();
  const set = new Set<string>();
  for (const t of types) {
    const config = resolveCaseConfig(t.config);
    for (const s of config?.terminalStatuses ?? []) set.add(s);
  }
  return [...set];
}

/** Count cases awaiting officer attention (submitted, non-terminal) — the badge. */
export async function countOpenCasesForBadge(organizationId: string): Promise<number> {
  return countOpenCases(await allTerminalStatuses(), organizationId);
}

/**
 * The documents waiting for review, one page of them (F-246): what the
 * "Document reviews" menu item and its badge point at. Each row names its case
 * by the number the case list shows and its customer by the same email, so an
 * officer can open the case and review from there.
 */
export async function listPendingDocumentsForAdminView(
  reach: OrgReach,
  page: { skip: number; take: number },
  ids?: readonly string[],
  status?: "pending" | "approved" | "rejected" | "any",
) {
  const { rows, total } = await listPendingDocumentsPage(reach.organizationId, page, ids, status);
  const owners = await emailsShownTo(
    reach,
    rows.flatMap((row) => (row.case ? [row.case.user] : [])),
  );
  return {
    total,
    items: rows.map((row) => ({
      id: row.id,
      caseId: row.caseId,
      trackingCode: row.case?.trackingCode ?? null,
      ownerEmail: row.case ? (owners.get(row.case.user.id) ?? null) : null,
      type: row.type,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
