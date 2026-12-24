import { emit } from "../../services/events/emit.js";
import { FORM_SUBMITTED } from "../../modules/engagement/public/events.js";
import { FORM_SUBMITTED as KERNEL_FORM_SUBMITTED } from "../../modules/kernel/public/events.js";
import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type {
  FormSubmissionStatus,
  NotificationDeliveryStatus,
} from "../../generated/prisma/enums.js";

/**
 * What a form reply's deliveries are stamped with (#915).
 *
 * One constant shared by the writer (`replyToSubmission` hands it to
 * `notify({ origin })`) and the reader (`findReplyDeliveries`), because two
 * string literals that must agree are one typo from a reader that silently
 * finds nothing and reports "never delivered" about a message that arrived.
 */
export const REPLY_ORIGIN_TYPE = "form_reply";

export interface CreateSubmissionData {
  formId: string;
  /**
   * The organisation of the FORM that was submitted (#707).
   *
   * Not of the request, and that distinction is the whole fix. A public
   * submission carries no acting organisation — there is no header, no
   * membership, nothing to read — so the site pinned root and every tenant's
   * submissions pooled there while `listSubmissionsPage` narrowed by the
   * acting organisation. The organisation of a submission is not a fact about
   * who sent it; it is a fact about WHAT they submitted to, and the form is
   * already loaded by the time we get here.
   *
   * Required rather than optional even though the column defaults to
   * `org_root`: with a default, omitting the field compiles and writes root,
   * so the bug returns as an absence instead of a constant.
   */
  organizationId: string;
  userId: string | null;
  contactName: string | null;
  /** Null when the sender gave only a phone; one of the two is always there. */
  contactEmail: string | null;
  contactPhone: string | null;
  valuesJson: Prisma.InputJsonValue;
  ipAddress: string | null;
  userAgent: string | null;
  /** The language the submitter wrote in, so a reply is mailed in it (F-448). */
  locale?: string | null;
}

/**
 * The submission, and the fact of it, together: `engagement.form.submitted`
 * (M76 T76.3), the published webhook, and `kernel.form.submitted` (#182 C7),
 * which a module reacts to without depending on engagement. One fact, two
 * keys, one payload.
 */
export function createSubmission(data: CreateSubmissionData) {
  return prisma.$transaction(async (tx) => {
    const submission = await tx.formSubmission.create({ data });
    const payload = {
      submissionId: submission.id,
      formId: submission.formId,
      organizationId: submission.organizationId,
    };
    await emit(tx, FORM_SUBMITTED, payload);
    await emit(tx, KERNEL_FORM_SUBMITTED, payload);
    return submission;
  });
}

const submissionDetailInclude = {
  form: { select: { slug: true, title: true } },
  replies: {
    orderBy: { createdAt: "asc" },
    include: { admin: { select: { id: true, email: true, firstName: true, lastName: true } } },
  },
} satisfies Prisma.FormSubmissionInclude;

export type SubmissionWithDetail = Prisma.FormSubmissionGetPayload<{
  include: typeof submissionDetailInclude;
}>;

const submissionListInclude = {
  form: { select: { slug: true, title: true } },
  _count: { select: { replies: true } },
} satisfies Prisma.FormSubmissionInclude;

export type SubmissionListRow = Prisma.FormSubmissionGetPayload<{
  include: typeof submissionListInclude;
}>;

export interface SubmissionFilter {
  /** The acting organisation (M33 T33.5b). */
  organizationId: string;
  formId?: string;
  isRead?: boolean;
  status?: FormSubmissionStatus;
}

function toWhere(filter: SubmissionFilter): Prisma.FormSubmissionWhereInput {
  return {
    ...(filter.formId !== undefined ? { formId: filter.formId } : {}),
    ...(filter.isRead !== undefined ? { isRead: filter.isRead } : {}),
    ...(filter.status !== undefined ? { status: filter.status } : {}),
  };
}

export async function listSubmissions(
  filter: SubmissionFilter,
  skip: number,
  take: number,
  /** The list contract's date-range predicate and sort (#544 T544.3). */
  list?: {
    where?: Prisma.FormSubmissionWhereInput;
    orderBy?: Prisma.FormSubmissionOrderByWithRelationInput[];
  },
): Promise<{ rows: SubmissionListRow[]; total: number }> {
  const where = {
    ...(list?.where ?? {}),
    ...toWhere(filter),
    ...whereForOrg("own_org", filter.organizationId),
  };
  const [rows, total] = await Promise.all([
    prisma.formSubmission.findMany({
      where,
      include: submissionListInclude,
      // From the list contract; its default is newest-first.
      orderBy: list?.orderBy ?? { createdAt: "desc" },
      skip,
      take,
    }),
    prisma.formSubmission.count({ where }),
  ]);
  return { rows, total };
}

export function findSubmissionById(
  id: string,
  organizationId: string,
): Promise<SubmissionWithDetail | null> {
  // `findFirst`, not `findUnique`: a unique lookup cannot take a second
  // condition, and a caller must not learn another organisation's submission
  // exists by getting a row back for a real id.
  return prisma.formSubmission.findFirst({
    where: { id, ...whereForOrg("own_org", organizationId) },
    include: submissionDetailInclude,
  });
}

/**
 * What the kernel's form store answers for a submission (#182 C7): the
 * submitter, their answers and the form's title, in the organisation the
 * caller names, and nothing an admin added since (status, replies).
 */
export function findSubmissionForStore(id: string, organizationId: string) {
  return prisma.formSubmission.findFirst({
    where: { id, ...whereForOrg("own_org", organizationId) },
    select: {
      id: true,
      formId: true,
      organizationId: true,
      userId: true,
      contactName: true,
      contactEmail: true,
      contactPhone: true,
      locale: true,
      valuesJson: true,
      form: { select: { title: true } },
    },
  });
}

/** All submissions for one form (oldest first) — the CSV export source. */
export function findAllSubmissionsByForm(formId: string, organizationId: string) {
  return prisma.formSubmission.findMany({
    where: { formId, ...whereForOrg("own_org", organizationId) },
    orderBy: { createdAt: "asc" },
  });
}

export function setSubmissionRead(id: string, isRead: boolean) {
  return prisma.formSubmission.update({ where: { id }, data: { isRead } });
}

/**
 * Set a submission's status and return the one it REPLACED (#907), or null
 * when there is no such row.
 *
 * The origin is read under the row's lock, in the same transaction as the
 * write. A read beside the write would let two operators moving one lead at
 * once each record the same origin — one of them a status the lead was no
 * longer in — and the audit is the only record that a transition happened at
 * all: nothing on `FormSubmission` says who moved it, or from where.
 */
export function transitionSubmissionStatus(
  id: string,
  to: FormSubmissionStatus,
): Promise<{ from: FormSubmissionStatus } | null> {
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ status: FormSubmissionStatus }[]>`
      SELECT "status" FROM "form_submissions" WHERE "id" = ${id} FOR UPDATE`;
    if (!row) return null;
    await tx.formSubmission.update({ where: { id }, data: { status: to } });
    return { from: row.status };
  });
}

export function createReply(data: { submissionId: string; adminUserId: string; body: string }) {
  return prisma.formSubmissionReply.create({ data });
}

/**
 * Stamp the moment the notifier was handed this reply (#915).
 *
 * Named for what it records. It used to be `stampReplyEmailed`, writing a
 * column called `emailedAt`, and both names claimed a delivery neither could
 * observe: `notify()` returns `Promise<void>` and swallows every failure by
 * design, so the stamp went on whether or not a provider ever accepted the
 * message. What actually arrived is read from the delivery log — see
 * {@link findReplyDeliveries}.
 */
export function stampReplyQueued(replyId: string) {
  return prisma.formSubmissionReply.update({
    where: { id: replyId },
    data: { queuedAt: new Date() },
  });
}

/** What the delivery log says happened to one reply's notification (#915). */
export interface ReplyDelivery {
  status: NotificationDeliveryStatus;
  sentAt: Date | null;
  error: string | null;
}

/**
 * The delivery outcome for each of a thread's replies (#915).
 *
 * One query for the whole thread, keyed on `originType`/`originId` — which
 * `replyToSubmission` stamps through `notify({ origin })`, and which
 * `@@index([originType, originId])` makes an index hit rather than the
 * sequential scan a `dedupeKey` suffix match would be.
 *
 * A reply can hold more than one row: a resend, or a route that fans out to two
 * kinds. The one kept is the best outcome, because "it was delivered" is true
 * as soon as any attempt succeeded, and an operator looking at a failure beside
 * a success should be told the message got through.
 */
export async function findReplyDeliveries(replyIds: string[]): Promise<Map<string, ReplyDelivery>> {
  if (replyIds.length === 0) return new Map();
  const rows = await prisma.notificationDelivery.findMany({
    where: { originType: REPLY_ORIGIN_TYPE, originId: { in: replyIds } },
    select: { originId: true, status: true, sentAt: true, error: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  const RANK: Record<NotificationDeliveryStatus, number> = {
    SENT: 3,
    QUEUED: 2,
    FAILED: 1,
    SKIPPED: 0,
  };
  const best = new Map<string, ReplyDelivery>();
  for (const row of rows) {
    if (!row.originId) continue;
    const held = best.get(row.originId);
    if (held && RANK[held.status] >= RANK[row.status]) continue;
    best.set(row.originId, { status: row.status, sentAt: row.sentAt, error: row.error });
  }
  return best;
}

/**
 * How many submissions one form is holding (#847).
 *
 * Deleting a form used to take them with it: `FormSubmission.form` is
 * `onDelete: Cascade`, so a 204 removed every name, address, answer and reply
 * thread the form had ever collected, with nothing in the response saying how
 * many. The count is what lets `removeForm` refuse instead — the same shape
 * `removeField` uses one function over, where `onDelete: Restrict` protects the
 * field vocabulary. The vocabulary was guarded by the database and the
 * customer's data was not.
 *
 * Deliberately not narrowed by organisation: the caller has already resolved
 * the form within its own tenant, and a count that narrowed again could report
 * zero for rows that the cascade would still delete.
 */
export function countSubmissionsForForm(
  formId: string,
  /** The transaction that holds the form's row, when the count must see what is being written (F-192). */
  db: Pick<typeof prisma, "formSubmission"> = prisma,
): Promise<number> {
  return db.formSubmission.count({ where: { formId } });
}
