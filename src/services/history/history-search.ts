import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { BadRequestError, ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import { hasCapability } from "../authz/capabilities.js";
import { whereForOrg } from "../authz/scope.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { resolveAdminActors } from "../actor/actor.js";
import { fieldLabel, type HistoryReader } from "./history.service.js";
import {
  trackedModels,
  isTrackedType,
  type TrackedModelDefinition,
  type TrackedType,
} from "./registry.js";

/**
 * "Who changed this field to this value" — the reverse read (M56 T56.6, #226).
 *
 * ## Why it is a separate capability from reading a record's history
 *
 * The forward read is gated by the TARGET's own capability, which is right:
 * whoever may read an order may read what happened to it. This asks a different
 * question. It does not widen what an operator may SEE — the target capability
 * is still required and the organisation narrowing still applies — but it
 * changes what they can FIND, and finding is the whole of what somebody looking
 * for a particular person is short of. So `history:search` is required IN
 * ADDITION, and it is held by no seeded role.
 *
 * ## Why only `values` fields are searchable, and why the refusal is uniform
 *
 * A field whose sensitivity is `changed` never had its values recorded. A
 * search for one could only ever return nothing — and returning nothing would
 * read as "nobody ever set it to that", which is a false answer rather than an
 * absent one. The same refusal covers a field in the model's `excluded` map and
 * a field the registry does not list at all, on purpose: three distinguishable
 * refusals would let a caller map the columns of a table they cannot read.
 *
 * ## Why the narrowing costs two queries
 *
 * `change_records` carries no `organization_id` by design — it is polymorphic
 * over target types that are a mix of organisation-scoped and instance-owned.
 * So visibility is resolved on the TARGET's own table: gather the distinct
 * candidate target ids, ask that table which of them this caller can see, and
 * then run the page and the count against a predicate that already carries the
 * answer. Filtering the page AFTER counting would have made `total` describe a
 * set the caller cannot see — which is the oracle this endpoint most has to
 * avoid.
 */

/**
 * How many distinct targets the visibility resolution will consider.
 *
 * Disclosed in the endpoint's description rather than reported per response,
 * deliberately: a per-response truncation flag would differ between a search
 * that matched nothing and one whose matches are all invisible, which is the
 * distinction AC5 exists to remove. A search that reaches this bound is logged.
 */
export const SEARCH_CANDIDATE_CAP = 2_000;

/**
 * The searcher: a reader, plus who they are.
 *
 * `HistoryReader` deliberately carries no actor id — the forward read has no
 * need of one and adding a required field to it would touch every caller. The
 * search does need one, because the search is audited.
 */
export interface HistorySearcher extends HistoryReader {
  actorId: string;
}

export interface HistorySearchInput extends PageRequest {
  targetType: string;
  field: string;
  value: string;
}

export interface HistorySearchHit {
  changeRecordId: string;
  targetType: string;
  targetId: string;
  field: string;
  label: string;
  oldValue: string | null;
  newValue: string | null;
  truncated: boolean;
  valuesRecorded: boolean;
  occurredAt: string;
  actorId: string;
  actorKind: string;
  actor: { id: string; displayName: string; avatarUrl: string | null; deleted: boolean } | null;
}

export interface HistorySearchResult {
  hits: HistorySearchHit[];
  total: number;
  page: number;
  pageSize: number;
}

/** The tracked type, or a 404 that does not confirm what does exist. */
function trackedOr404(targetType: string): asserts targetType is TrackedType {
  if (!isTrackedType(targetType)) {
    throw new NotFoundError({ messageKey: "history.target_not_tracked", params: { targetType } });
  }
}

/**
 * May this field be searched by value at all?
 *
 * One refusal for three different reasons — never listed, excluded, or listed
 * without its values. From outside they are indistinguishable, which is the
 * point: the alternative is an endpoint that reports which columns a table has
 * to a caller who cannot read them.
 */
function assertSearchableField(targetType: TrackedType, field: string): void {
  // Read through the shared interface rather than the literal type: each
  // model's `fields` is a different exact object type, and indexing the union
  // by a runtime string is what this widening exists for.
  const definition: TrackedModelDefinition = trackedModels()[targetType];
  const refuse = () => {
    throw new BadRequestError({
      messageKey: "history.field_values_not_recorded",
      params: { field },
    });
  };
  if (field in definition.excluded) refuse();
  if (definition.fields[field] !== "values") refuse();
}

/**
 * Which of these candidate ids may this caller see?
 *
 * Answered on the TARGET's own table with its own organisation narrowing, the
 * same way the forward read answers it. `Order` and `Entry` are the two
 * organisation-scoped tracked models; the rest are instance-owned, which
 * `scoped-tables.ts` records with the reason, and for those visibility is
 * existence.
 */
async function visibleTargetIds(
  targetType: TrackedType,
  ids: string[],
  reader: HistorySearcher,
): Promise<string[]> {
  if (ids.length === 0) return [];
  const org = whereForOrg("own_org", reader.organizationId);

  switch (targetType) {
    case "order": {
      const rows = await prisma.order.findMany({
        where: { id: { in: ids }, ...org },
        select: { id: true },
      });
      return rows.map((row) => row.id);
    }
    case "entry": {
      const rows = await prisma.entry.findMany({
        where: { id: { in: ids }, ...org },
        select: { id: true },
      });
      return rows.map((row) => row.id);
    }
    case "user": {
      const rows = await prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true },
      });
      return rows.map((row) => row.id);
    }
    case "setting": {
      const rows = await prisma.setting.findMany({
        where: { key: { in: ids } },
        select: { key: true },
      });
      return rows.map((row) => row.key);
    }
    // A grant row can legitimately be GONE — that is what a revocation is, and
    // its history is the most interesting one there is. The forward read makes
    // the same exception, for the same reason: refusing the history of a
    // deleted assignment would hide exactly the act somebody is investigating.
    case "role_assignment":
    case "role_capability":
    case "claim_item":
    case "subscription":
      return ids;
  }
}

export async function searchChangeHistory(
  input: HistorySearchInput,
  reader: HistorySearcher,
  locale: string,
): Promise<HistorySearchResult> {
  trackedOr404(input.targetType);
  const targetType = input.targetType;
  const definition = trackedModels()[targetType];

  // BOTH capabilities, and the order matters only in that neither is optional.
  // `history:search` is the right to ask this shape of question; the target's
  // own capability is the right to know about that kind of record. Collapsing
  // them would make this endpoint a way around every gate the forward read was
  // built to preserve.
  if (!hasCapability(reader.capabilities, "history:search")) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  if (!hasCapability(reader.capabilities, definition.capability)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  assertSearchableField(targetType, input.field);

  // 🔒 The search is itself an act worth accounting for, and the entry names
  // the field and NOT the value. An audit log holding the search terms of a
  // forensic tool would be a second copy of the thing being investigated,
  // readable by everybody who may read the audit log.
  await recordAudit({
    actorId: reader.actorId,
    action: AuditAction.HistorySearched,
    targetType: AuditTargetType.History,
    targetId: targetType,
    organizationId: reader.organizationId,
    metadata: { targetType, field: input.field },
  });

  const match = {
    field: input.field,
    newValue: input.value,
    // A row whose values were withheld cannot match a value, but saying so in
    // the predicate keeps the query honest about what it is searching.
    valuesRecorded: true,
    record: { targetType },
  };

  const candidates = await prisma.changeField.findMany({
    where: match,
    select: { record: { select: { targetId: true } } },
    orderBy: { record: { occurredAt: "desc" } },
    take: SEARCH_CANDIDATE_CAP,
  });
  if (candidates.length === SEARCH_CANDIDATE_CAP) {
    // Never silently. The bound is disclosed in the endpoint's description, so
    // it is not a surprise; this is so an operator investigating a search that
    // felt incomplete can find out that it was.
    logger.warn(
      { targetType, field: input.field, cap: SEARCH_CANDIDATE_CAP },
      "history search reached the candidate cap; older matches were not considered",
    );
  }
  const candidateIds = [...new Set(candidates.map((row) => row.record.targetId))];
  const visible = await visibleTargetIds(targetType, candidateIds, reader);

  // ⚠️ Two reads over the same table, and this is NOT the "an id was checked
  // upstream, so the second read can skip the scope predicate" mistake (#692,
  // and M57 hit the same shape). The difference is what the second read
  // consumes. `visible` is not a list of ids somebody validated earlier and
  // passed along — it is the ANSWER the scope produced, one query ago, on the
  // target's own table. Provenance is not carried by a type or a call and no
  // test can see it; a value the scope returned is the scope, in hand.
  //
  // And there is no predicate to apply here in any case: `change_records`
  // carries no `organization_id`, deliberately, because it is polymorphic over
  // target types that are a mix of organisation-scoped and instance-owned. A
  // column on the history row would be a second, guessable source of truth
  // about an organisation the target already knows. So the narrowing happens
  // where the organisation actually lives — see `visibleTargetIds` — and this
  // read applies its result.

  // ONE predicate for the page and for the total, with visibility already in
  // it. A total taken before the filter would describe a set the caller cannot
  // see — and a search matching three invisible records would then answer
  // `total: 3, hits: []`, which is the oracle.
  const filter = { ...match, record: { targetType, targetId: { in: visible } } };
  const page = resolvePage(input);
  const [rows, total] = await prisma.$transaction([
    prisma.changeField.findMany({
      where: filter,
      include: { record: true },
      orderBy: { record: { occurredAt: "desc" } },
      skip: page.skip,
      take: page.take,
    }),
    prisma.changeField.count({ where: filter }),
  ]);

  const actors = await resolveAdminActors(rows.map((row) => row.record.actorId));
  return {
    hits: rows.map((row) => ({
      changeRecordId: row.changeRecordId,
      targetType: row.record.targetType,
      targetId: row.record.targetId,
      field: row.field,
      label: fieldLabel(row.record.targetType, row.field, locale),
      oldValue: row.oldValue,
      newValue: row.newValue,
      truncated: row.truncated,
      valuesRecorded: row.valuesRecorded,
      occurredAt: row.record.occurredAt.toISOString(),
      actorId: row.record.actorId,
      actorKind: row.record.actorKind,
      actor: actors.get(row.record.actorId) ?? null,
    })),
    ...pageMeta(total, page),
  };
}
