import { withdrawConsent } from "./newsletter.service.js";
import { NotFoundError } from "../../../../utils/app-error.js";
import {
  findNewsletterSubscriberById,
  listSubscribers,
  listSubscribersForExport,
  type SubscriberFilter,
} from "../repositories/newsletter-subscriber.repository.js";
import { toCsvDocument } from "../../../../lib/spreadsheet/index.js";
import type { NewsletterSubscriber } from "../../../../generated/prisma/client.js";
import { subscriberListContract } from "../schemas/newsletter.schemas.js";
import { pageMeta } from "../../../../utils/pagination.js";
import type { ListQueryInput } from "../../../../utils/list-query.js";
import {
  resolveAdminActors,
  unknownActor,
  type ActorRef,
} from "../../../../services/actor/actor.js";
import { listDateContext } from "../../../../services/settings/report-settings.js";

export interface AdminSubscriberDTO {
  id: string;
  email: string;
  source: string;
  consentStatus: string;
  userId: string | null;
  /** The linked account, resolved (#545); null for an unlinked subscriber. */
  user: ActorRef | null;
  confirmedAt: string | null;
  unsubscribedAt: string | null;
  createdAt: string;
}

/**
 * The admin view of a subscriber — safe columns only. It NEVER exposes the
 * confirmation/unsubscribe token hashes (secrets), just the lifecycle state.
 */
function toSubscriberDTO(
  s: NewsletterSubscriber,
  actors: ReadonlyMap<string, ActorRef>,
): AdminSubscriberDTO {
  return {
    id: s.id,
    email: s.email,
    source: s.source,
    consentStatus: s.consentStatus,
    userId: s.userId,
    user: s.userId ? (actors.get(s.userId) ?? unknownActor(s.userId)) : null,
    confirmedAt: s.confirmedAt?.toISOString() ?? null,
    unsubscribedAt: s.unsubscribedAt?.toISOString() ?? null,
    createdAt: s.createdAt.toISOString(),
  };
}

export interface ListSubscribersQuery extends SubscriberFilter, ListQueryInput {
  page?: number;
  pageSize?: number;
}

export interface AdminSubscriberListResult {
  subscribers: AdminSubscriberDTO[];
  total: number;
  page: number;
  pageSize: number;
}

export async function listSubscribersForAdmin(
  query: ListSubscribersQuery,
): Promise<AdminSubscriberListResult> {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = subscriberListContract.resolve(query, dateContext);
  const { rows, total } = await listSubscribers({
    source: query.source,
    consentStatus: query.consentStatus,
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  const actors = await resolveAdminActors(rows.map((row) => row.userId));
  return {
    subscribers: rows.map((row) => toSubscriberDTO(row, actors)),
    ...pageMeta(total, page),
  };
}

/**
 * One subscriber, in the shape of its list row (#20). The list is the instance's (one list for
 * the whole instance), so the read has no organisation to narrow by: it answers to the same
 * permission and nothing else.
 */
export async function getSubscriberForAdmin(id: string): Promise<AdminSubscriberDTO> {
  const row = await findNewsletterSubscriberById(id);
  if (!row) throw new NotFoundError({ messageKey: "newsletter.subscriber_not_found" });
  const actors = await resolveAdminActors([row.userId]);
  return toSubscriberDTO(row, actors);
}

/**
 * CSV of the filtered subscriber set — safe columns only, never token hashes —
 * with its row count for the audit (#814).
 *
 * "Filtered" means the grid's filters, all of them (#1127): the contract's date
 * bounds and id set as well as `source` and `consentStatus`, so the file holds
 * what the operator was looking at. Oldest first unless they sorted — the
 * export's querystring states that default, and a direct caller gets the same.
 */
export async function exportSubscribersCsv(
  query: ListSubscribersQuery,
): Promise<{ csv: string; rowCount: number }> {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy } = subscriberListContract.resolve(
    {
      ...query,
      sort: query.sort ?? "createdAt",
    },
    dateContext,
  );
  const rows = await listSubscribersForExport({
    source: query.source,
    consentStatus: query.consentStatus,
    filter: where,
    orderBy: orderBy,
  });
  const header = ["email", "source", "consentStatus", "confirmedAt", "unsubscribedAt", "createdAt"];
  const body = rows.map((s) => [
    s.email,
    s.source,
    s.consentStatus,
    s.confirmedAt?.toISOString() ?? "",
    s.unsubscribedAt?.toISOString() ?? "",
    s.createdAt.toISOString(),
  ]);
  return { csv: toCsvDocument([header, ...body]), rowCount: body.length };
}

/**
 * Unsubscribe somebody who asked for it by another way than their link (a call,
 * a letter): what the link does, no more. There is no way here to subscribe
 * anybody. `changed` is false for one who had already left.
 */
export async function unsubscribeOnRequest(
  id: string,
): Promise<{ subscriber: AdminSubscriberDTO; changed: boolean }> {
  const row = await findNewsletterSubscriberById(id);
  if (!row) throw new NotFoundError({ messageKey: "newsletter.subscriber_not_found" });
  const changed = await withdrawConsent(row);
  return { subscriber: await getSubscriberForAdmin(id), changed };
}
