import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { SubscriptionSource, SubscriptionStatus } from "../../generated/prisma/enums.js";
import { subscriptionListContract } from "../../models/membership/subscription-admin.schemas.js";
import { parseBoundary, type ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import type { OrgReach } from "../authz/org-reach.js";
import { whereForOrg } from "../authz/scope.js";
import { listDateContext } from "../settings/report-settings.js";
import { describeSubscription } from "./subscription.service.js";

/**
 * Every membership the acting organisation holds, across its customers
 * (#1470 D8).
 *
 * A subscription has no organisation column; it belongs to its PLAN's, and the
 * plan is where every read narrows (the same rule `listSubscriptionsFor`
 * follows for one customer). So a plan id of another organisation in `planId`
 * is not an error and not a leak: it matches nothing, as an unknown one does.
 */

export interface ListMembershipsQuery extends ListQueryInput {
  planId?: string;
  status?: SubscriptionStatus;
  source?: SubscriptionSource;
  userId?: string;
  expiringBefore?: string;
}

export async function listMemberships(query: ListMembershipsQuery, reach: OrgReach) {
  const { planId, status, source, userId, expiringBefore, ...listQuery } = query;
  const dateContext = listQuery.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = subscriptionListContract.resolve(listQuery, dateContext);
  const endsBefore = parseBoundary(expiringBefore, "expiringBefore");
  const filter: Prisma.SubscriptionWhereInput = {
    ...(where as Prisma.SubscriptionWhereInput),
    plan: whereForOrg(reach.orgScope, reach.organizationId),
    ...(planId ? { planId } : {}),
    ...(status ? { status } : {}),
    ...(source ? { source } : {}),
    ...(userId ? { userId } : {}),
    ...(endsBefore ? { endsAt: { not: null, lt: endsBefore } } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.subscription.findMany({
      where: filter,
      include: { plan: { select: { key: true, name: true, entitlements: true } } },
      orderBy: orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.subscription.count({ where: filter }),
  ]);
  return {
    subscriptions: rows.map((row) => ({ ...describeSubscription(row), userId: row.userId })),
    ...pageMeta(total, page),
  };
}
