import { prisma } from "../../database/prisma.js";
import { NotFoundError } from "../../utils/app-error.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import type { OrgReach } from "../authz/org-reach.js";
import { whereForOrg } from "../authz/scope.js";
import { AuditAction } from "../audit/audit.service.js";
import { auditActionLabel } from "../audit/labels.js";
import type { ActorRef } from "../actor/actor.js";
import { actorFromUser } from "../actor/actor.js";
import type { PageRequest } from "../../utils/pagination.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { supportVisitListContract } from "../../models/admin/support-visit.schemas.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * What support DID in one visit (M64 T64.2, #171).
 *
 * F3: the data has been here since M34. Every audited action taken inside a
 * support session already carries `impersonatorId` on an indexed column, so
 * "what did this operator do while acting as somebody" has been a query all
 * along. What did not exist was the question being ASKABLE — and, more to the
 * point, being askable about ONE visit rather than about an operator.
 *
 * ## A visit is the unit, and it needed a boundary (R64.1, AC 4)
 *
 * `impersonatorId` plus a timestamp separates two visits an hour apart and
 * cannot separate two five minutes apart. Since the second case is the one a
 * reviewer looks closely at, the boundary is a real id minted with the token
 * and written onto every row the visit produces — `AuditLog.impersonationVisitId`,
 * with its own index. That is a column and not a table: the rows already exist
 * and already say who did what, and a second store of the same facts would be a
 * second thing to keep true.
 *
 * ## 🔴 What this view may NOT be read as saying (AC 3)
 *
 * The audit log records ACTIONS. No read path writes an audit row, for the
 * obvious reason that it would multiply the log by the traffic — so a visit
 * with no rows means **no actions were recorded**, and it does not mean nothing
 * happened. An operator can enter an account, read every order and every
 * document in it, and leave a visit that looks empty here.
 *
 * The distinction is carried in the payload rather than left to the reader:
 * `actionCount: 0` sits beside an explicit statement of what is and is not
 * recorded. Until T64.3 decides what to do about reads, this view cannot make
 * the stronger claim, and a UI that rendered "nothing happened" over an empty
 * list would be making it on the system's behalf.
 */

/** What a caller may ask of the visit list. */
export interface ListSupportVisitsQuery extends ListQueryInput {
  /** Whose visits — the operator who went in. */
  operatorId?: string;
  /** Whose account was visited. */
  subjectId?: string;
}

/** One act inside a visit. */
export interface SupportVisitAction {
  id: string;
  action: string;
  /** Named as the audit log names it (`audit/labels.ts`). */
  actionLabel: string;
  actionLabelKey: string | null;
  targetType: string;
  targetId: string | null;
  at: string;
  metadata: unknown;
}

/** One visit, with or without its actions. */
export interface SupportVisitSummary {
  visitId: string;
  operator: ActorRef | null;
  subject: ActorRef | null;
  kind: "write" | "readonly";
  startedAt: string;
  /** Null while the visit is still running — see `live` (AC 7). */
  endedAt: string | null;
  live: boolean;
  actionCount: number;
  /**
   * 🔴 How much the visit TOUCHED (M64 T64.3 AC 1, AC 2).
   *
   * The question this whole feature exists for is "did this visit look like
   * support or like browsing", and it is answered by a number rather than by
   * reading a list. `actionCount` above is what support CHANGED; this is what
   * it saw, and the second is usually far the larger of the two.
   *
   * Null for a visit with no recorded reads — which is a real state, not a
   * zero: a visit that read nothing, and a visit whose recording failed, are
   * the same shape here (AC 8's corollary).
   */
  volume: {
    recordsRead: number;
    personalRecordsRead: number;
    distinctModels: number;
    requestCount: number;
    durationMs: number;
  } | null;
  /**
   * 🔴 What an empty list means, in the payload rather than in a comment.
   *
   * A client cannot render the difference between "support changed nothing" and
   * "we do not record what support read" unless it is told, and the first is
   * the claim everybody will make on the second's behalf.
   */
  recording: {
    actions: true;
    /** True where this visit's reads were COUNTED (records and models, never content). */
    reads: boolean;
    note: string;
  };
}

export interface SupportVisitDetail {
  visit: SupportVisitSummary;
  /**
   * The acts, PAGINATED like every other list in this API (#531).
   *
   * A visit is short — the token's TTL bounds it — so in practice this is one
   * page. It is paginated anyway rather than exempted: "in practice it is
   * small" is the argument `GET /catalog/brands` shipped with, and it returned
   * a hundred of a hundred and forty with a 200 and no way to tell.
   */
  actions: SupportVisitAction[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * What a visit's recording covers, in the request's language (F-587). Reads are
 * COUNTED — how many records, of which kinds — and never kept as content, so
 * `reads` is true where the counters exist and the note says exactly that.
 */
function recordingOf(stat: StatRow | undefined, locale: string): SupportVisitSummary["recording"] {
  const counted = stat !== undefined;
  return {
    actions: true,
    reads: counted,
    note: resolveMessage(
      counted
        ? "security.support_visit.recording_counted"
        : "security.support_visit.recording_none",
      locale,
    ),
  };
}

/**
 * The sorts that are answered by the counters rather than by the audit row.
 *
 * Declared as a map rather than checked inline, so the list of what inverts the
 * query is one thing a reader can see — and so the contract's declared aliases
 * and the code that honours them cannot drift apart silently.
 */
const VOLUME_SORTS: Readonly<Record<string, "recordsRead" | "personalRecordsRead" | undefined>> = {
  recordsRead: "recordsRead",
  personalRecordsRead: "personalRecordsRead",
};

/** The audit actions that BOUND a visit rather than happening inside it. */
const OPENS = AuditAction.ImpersonationStart;
const CLOSES = AuditAction.ImpersonationStop;

type AuditRow = {
  id: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: unknown;
  impersonatorId: string | null;
  impersonationVisitId: string | null;
  createdAt: Date;
};

/**
 * Name the two people in a visit, in one query rather than per row.
 *
 * The closed actor shape (#545), so this reads like every other place a person
 * is named — and it is the OPERATOR and the SUBJECT only. Nobody else's name
 * belongs in a review of a support session.
 */
async function actorsFor(ids: (string | null)[]): Promise<Map<string, ActorRef>> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === "string"))];
  if (wanted.length === 0) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: wanted } },
    select: { id: true, firstName: true, lastName: true, email: true },
  });
  return new Map(users.map((u) => [u.id, actorFromUser(u)]));
}

type StatRow = {
  visitId: string;
  recordsRead: number;
  personalRecordsRead: number;
  models: string[];
  requestCount: number;
  firstAt: Date;
  lastAt: Date;
};

/** The counters, in the shape the summary carries them. */
function volumeOf(stat: StatRow | undefined): SupportVisitSummary["volume"] {
  if (!stat) return null;
  return {
    recordsRead: stat.recordsRead,
    personalRecordsRead: stat.personalRecordsRead,
    // Distinct here rather than in the column: the models are APPENDED per
    // request so two concurrent requests cannot lose each other's, and the
    // duplicates that produces are collapsed at read time.
    distinctModels: new Set(stat.models).size,
    requestCount: stat.requestCount,
    durationMs: stat.lastAt.getTime() - stat.firstAt.getTime(),
  };
}

function summarise(
  open: AuditRow,
  close: AuditRow | undefined,
  actionCount: number,
  actors: Map<string, ActorRef>,
  stat: StatRow | undefined,
  locale: string,
): SupportVisitSummary {
  const meta = (open.metadata ?? {}) as { kind?: string; expiresAt?: unknown };
  // A visit with no stop row ended at the expiry its start row holds, once that
  // has passed (F-294); a token that lapsed leaves nothing else behind to say so.
  const expiry = typeof meta.expiresAt === "string" ? new Date(meta.expiresAt) : null;
  const expired =
    !close && expiry !== null && !Number.isNaN(expiry.getTime()) && expiry.getTime() <= Date.now();
  return {
    visitId: open.impersonationVisitId!,
    // The START row is the operator's OWN act, so its `actorId` is the
    // operator. Every other row in the visit has the customer as `actorId` and
    // the operator as `impersonatorId` — the M34 shape, unchanged.
    operator: actors.get(open.actorId ?? "") ?? null,
    subject: actors.get(open.targetId ?? "") ?? null,
    kind: meta.kind === "readonly" ? "readonly" : "write",
    startedAt: open.createdAt.toISOString(),
    endedAt: close ? close.createdAt.toISOString() : expired ? expiry.toISOString() : null,
    // AC 7 — a visit with no stop row is either still running or ended by
    // expiry. Both are "not explicitly ended", and the view says which it
    // knows: there is no stop record. It does not claim the session is alive,
    // because a stateless token that lapsed leaves nothing behind to say so.
    live: !close && !expired,
    actionCount,
    volume: volumeOf(stat),
    recording: recordingOf(stat, locale),
  };
}

/**
 * One visit, with every act inside it in order (AC 1, AC 2).
 *
 * Two indexed reads and nothing else: the visit's own rows by
 * `(impersonationVisitId, createdAt)`, and the two people by id. No scan, and
 * no join across an operator's whole history.
 */
export async function supportVisit(
  visitId: string,
  reach: OrgReach,
  page: PageRequest = {},
  locale = "en",
): Promise<SupportVisitDetail> {
  // A visit belongs to the organisation its START was filed in, and is reached
  // by the audit log's own rule. One outside the reach is the 404 an unknown id
  // is. What happened inside is then read whole: the acts are the person's own
  // requests, which carry no operator's organisation to narrow by.
  const reached = await prisma.auditLog.findFirst({
    where: {
      impersonationVisitId: visitId,
      action: OPENS,
      ...whereForOrg(reach.orgScope, reach.organizationId),
    },
    select: { id: true },
  });
  if (!reached) throw new NotFoundError({ messageKey: "security.support_visit_not_found" });

  // The visit's own boundary markers, read whole: there are at most two of them
  // and the summary needs both.
  const bounds = (await prisma.auditLog.findMany({
    where: { impersonationVisitId: visitId, action: { in: [OPENS, CLOSES] } },
    orderBy: { createdAt: "asc" },
  })) as AuditRow[];

  const open = bounds.find((r) => r.action === OPENS);
  // A visit nobody started is a visit that does not exist. 404 rather than an
  // empty document, which would read as "this visit did nothing".
  if (!open) throw new NotFoundError({ messageKey: "security.support_visit_not_found" });
  const close = bounds.find((r) => r.action === CLOSES);

  // AC 6 — an act OUTSIDE any visit cannot appear here, and the reason is
  // structural rather than a filter: a row taken outside a visit carries no
  // visit id, so it is not in this range at all.
  const where = {
    impersonationVisitId: visitId,
    action: { notIn: [OPENS, CLOSES] },
  };
  const resolved = resolvePage(page);
  const [inside, total, actors, stat] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "asc" },
      skip: resolved.skip,
      take: resolved.take,
    }),
    prisma.auditLog.count({ where }),
    actorsFor([open.actorId, open.targetId]),
    prisma.supportVisitStat.findUnique({ where: { visitId } }),
  ]);

  return {
    visit: summarise(open, close, total, actors, stat ?? undefined, locale),
    actions: (inside as AuditRow[]).map((r) => ({
      id: r.id,
      action: r.action,
      ...auditActionLabel(r.action, locale),
      targetType: r.targetType,
      targetId: r.targetId,
      at: r.createdAt.toISOString(),
      metadata: r.metadata ?? null,
    })),
    ...pageMeta(total, resolved),
  };
}

/**
 * The visits themselves, newest first.
 *
 * Driven by the START rows — one per visit, by construction, because the id is
 * minted with the token. Counting each visit's acts is one grouped query rather
 * than one per row.
 */
export async function listSupportVisits(
  query: ListSupportVisitsQuery,
  reach: OrgReach,
  locale = "en",
): Promise<{ visits: SupportVisitSummary[]; total: number; page: number; pageSize: number }> {
  // The WHOLE query reaches the contract, never a subset the handler chose:
  // a declared `sort` or date bound that a destructuring handler dropped is a
  // parameter the API advertises and silently ignores.
  //
  // 🔴 And the volume sorts are routed AFTER the contract resolves, not before
  // (#951). They used to be taken first, so `listByVolume` received only a
  // column, a direction and a page — no `where` at all — and
  // `?sort=-recordsRead&operatorId=A` answered with operator B's visits,
  // ordered correctly, with a plausible total counting every row in
  // `support_visit_stats`. Nothing in the response suggested the filter had
  // been ignored, and the caller is a reviewer.
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const {
    where: contractWhere,
    orderBy,
    page: resolved,
  } = supportVisitListContract.resolve(query, dateContext);
  const where = {
    ...contractWhere,
    ...whereForOrg(reach.orgScope, reach.organizationId),
    action: OPENS,
    impersonationVisitId: { not: null },
    ...(query.operatorId ? { actorId: query.operatorId } : {}),
    ...(query.subjectId ? { targetId: query.subjectId } : {}),
  };

  const volume = VOLUME_SORTS[(query.sort ?? "").replace(/^-/, "")];
  if (volume) {
    return listByVolume(
      volume,
      (query.sort ?? "").startsWith("-") ? "desc" : "asc",
      where,
      resolved,
      locale,
    );
  }

  const [opens, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy,
      skip: resolved.skip,
      take: resolved.take,
    }),
    prisma.auditLog.count({ where }),
  ]);

  return { visits: await hydrate(opens, locale), ...pageMeta(total, resolved) };
}

/**
 * 🔴 The busiest visits first, within whatever the caller narrowed to
 * (M64 T64.3 AC 2, #951).
 *
 * "Did this visit look like support or like browsing" is answered by a NUMBER,
 * and the number lives on `SupportVisitStat` rather than on the audit row — so
 * this ordering cannot be a clause added to the query above. The query is
 * INVERTED instead: the counters decide the order, and the visits are hydrated
 * from the audit rows the ids name.
 *
 * Sorting the page in memory would have been the cheap alternative and it is a
 * lie — it orders the twenty rows somebody was already going to see, which
 * makes "show me the heaviest visits" return whichever heavy visits happened to
 * be recent. What is sorted here is the whole FILTERED set, which is the
 * difference between an ordering and a re-arrangement.
 *
 * ## 🔴 The filtered set leads, and a visit with no counter row is IN it
 *
 * The previous version queried `SupportVisitStat` with no `where` and counted
 * with a bare `count()`. Two consequences, and the second is the worse one:
 * every narrowing was discarded, and every visit with **no counter row**
 * vanished from the page and from the total. That is precisely the set where
 * read-recording FAILED — a state this feature treats as real and renders as
 * `volume: null` — so "show me the heaviest visits", which is how somebody goes
 * looking for a visit that looks wrong, was the one query that could not see
 * them.
 *
 * They now sort **last in both directions**, and that is a decision rather than
 * a default: an unknown volume is not an extreme of volume, and letting
 * Postgres' own null ordering decide would put them first on `-recordsRead` and
 * last on `recordsRead`, which is two answers to one question.
 *
 * ## The bound, stated
 *
 * The filtered visit ids are read in full, because the ordering column is on
 * another table and there is no way to push it into the page query without a
 * join this ORM does not express. That is affordable HERE and would not be on
 * `entries`: a row is one operator impersonation session, an instance has
 * thousands rather than millions of them, and the set is narrowed by whatever
 * the reviewer asked for first. If that ever stops being true, the answer is a
 * raw join — not a re-arranged page, which is the thing this function exists
 * not to do.
 */
async function listByVolume(
  column: "recordsRead" | "personalRecordsRead",
  direction: "asc" | "desc",
  where: Record<string, unknown>,
  resolved: ReturnType<typeof resolvePage>,
  locale: string,
): Promise<{ visits: SupportVisitSummary[]; total: number; page: number; pageSize: number }> {
  // The same `where` the default branch uses, so "A's heaviest visits" narrows
  // to A before it orders.
  const filtered = await prisma.auditLog.findMany({
    where,
    select: { impersonationVisitId: true },
  });
  const ids = filtered.map((row) => row.impersonationVisitId!).filter(Boolean);
  const total = ids.length;

  // Both counters selected and one read, rather than a computed `select` key:
  // the dynamic form types as a union of two shapes and collapses the map's
  // value to `undefined`, which is a silent "every visit has no volume".
  const stats = await prisma.supportVisitStat.findMany({
    where: { visitId: { in: ids } },
    select: { visitId: true, recordsRead: true, personalRecordsRead: true },
  });
  const volumeOf = new Map<string, number>(stats.map((stat) => [stat.visitId, stat[column]]));

  const ordered = [...ids].sort((left, right) => {
    const a = volumeOf.get(left);
    const b = volumeOf.get(right);
    // Nulls last in BOTH directions — see the note above.
    if (a === undefined && b === undefined) return left < right ? -1 : left > right ? 1 : 0;
    if (a === undefined) return 1;
    if (b === undefined) return -1;
    if (a !== b) return direction === "desc" ? b - a : a - b;
    return left < right ? -1 : left > right ? 1 : 0;
  });

  const pageIds = ordered.slice(resolved.skip, resolved.skip + resolved.take);
  const opens = (await prisma.auditLog.findMany({
    where: { ...where, impersonationVisitId: { in: pageIds } },
  })) as AuditRow[];
  // The counters' order is the answer, so the visits are re-ordered onto it
  // rather than the other way round.
  const openOf = new Map(opens.map((row) => [row.impersonationVisitId!, row]));
  const page = pageIds.map((id) => openOf.get(id)).filter((row): row is AuditRow => !!row);
  return { visits: await hydrate(page, locale), ...pageMeta(total, resolved) };
}

/** Everything a page of visits needs beyond its own start rows. */
async function hydrate(opens: AuditRow[], locale: string): Promise<SupportVisitSummary[]> {
  const ids = opens.map((r) => r.impersonationVisitId!).filter(Boolean);
  const [closes, counts, actors, stats] = await Promise.all([
    prisma.auditLog.findMany({
      where: { impersonationVisitId: { in: ids }, action: CLOSES },
    }),
    prisma.auditLog.groupBy({
      by: ["impersonationVisitId"],
      where: { impersonationVisitId: { in: ids }, action: { notIn: [OPENS, CLOSES] } },
      _count: { _all: true },
    }),
    actorsFor(opens.flatMap((r) => [r.actorId, r.targetId])),
    prisma.supportVisitStat.findMany({ where: { visitId: { in: ids } } }),
  ]);

  const closeOf = new Map(closes.map((r) => [r.impersonationVisitId!, r as AuditRow]));
  const countOf = new Map(counts.map((c) => [c.impersonationVisitId!, c._count._all]));
  const statOf = new Map(stats.map((s) => [s.visitId, s]));

  return opens.map((open) =>
    summarise(
      open,
      closeOf.get(open.impersonationVisitId!),
      countOf.get(open.impersonationVisitId!) ?? 0,
      actors,
      statOf.get(open.impersonationVisitId!),
      locale,
    ),
  );
}
