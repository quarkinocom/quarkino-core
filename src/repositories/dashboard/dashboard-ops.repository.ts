import { prisma } from "../../database/prisma.js";
import type { OrgReach } from "../../services/authz/org-reach.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * Bounded, read-only aggregates for the Content + System/Ops widgets (M19
 * T19.6). Content counts exclude soft-deleted entries; "scheduled" is derived
 * from a future `scheduled_publish_at` (there is no SCHEDULED status). The audit
 * feed exposes only the non-sensitive AuditLog fields (ids/flags), never secrets.
 *
 * The entry counts narrow by the acting organisation (M33 T33.5c). The audit
 * feed is read in the reach the audit list has (#1113). Notification deliveries
 * are the instance's outbox and carry no organisation to narrow by.
 */

export interface ContentStatusCounts {
  draft: number;
  published: number;
  scheduled: number;
  archived: number;
}

/** Draft / published / scheduled / archived entry counts (soft-deleted excluded). */
export async function contentByStatus(
  now: Date,
  organizationId: string,
): Promise<ContentStatusCounts> {
  const org = { deletedAt: null, ...whereForOrg("own_org", organizationId) };
  const [draft, published, archived, scheduled] = await Promise.all([
    prisma.entry.count({ where: { ...org, status: "DRAFT" } }),
    prisma.entry.count({ where: { ...org, status: "PUBLISHED" } }),
    prisma.entry.count({ where: { ...org, status: "ARCHIVED" } }),
    prisma.entry.count({ where: { ...org, scheduledPublishAt: { gt: now } } }),
  ]);
  return { draft, published, scheduled, archived };
}

export interface RecentPublished {
  title: string;
  type: string;
  publishedAt: Date | null;
}

/** The most recently published entries, capped, newest-first. */
export async function recentPublished(
  limit: number,
  organizationId: string,
): Promise<RecentPublished[]> {
  const rows = await prisma.entry.findMany({
    where: { deletedAt: null, status: "PUBLISHED", ...whereForOrg("own_org", organizationId) },
    orderBy: { publishedAt: "desc" },
    take: limit,
    select: { title: true, publishedAt: true, contentType: { select: { key: true } } },
  });
  return rows.map((r) => ({ title: r.title, type: r.contentType.key, publishedAt: r.publishedAt }));
}

/**
 * Failed (dead-letter) notification deliveries within the window.
 *
 * Test sends excluded (M51 T51.3b, #343 AC5). An operator checking whether an
 * SMS template renders is not the shop failing to reach a customer, and a
 * figure that mixes the two is one an operator learns to ignore.
 */
export function notificationFailures(since: Date, until: Date): Promise<number> {
  return prisma.notificationDelivery.count({
    where: { status: "FAILED", isTest: false, createdAt: { gte: since, lte: until } },
  });
}

export interface AuditEvent {
  at: Date;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
}

/** The most recent audit entries inside the reach, capped, newest-first. */
export async function auditFeed(limit: number, reach: OrgReach): Promise<AuditEvent[]> {
  const rows = await prisma.auditLog.findMany({
    where: whereForOrg(reach.orgScope, reach.organizationId),
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { createdAt: true, actorId: true, action: true, targetType: true, targetId: true },
  });
  return rows.map((r) => ({
    at: r.createdAt,
    actorId: r.actorId,
    action: r.action,
    targetType: r.targetType,
    targetId: r.targetId,
  }));
}

/** Which of these accounts are operators'. */
export async function operatorIdsAmong(ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const users = await prisma.user.findMany({
    where: { id: { in: [...ids] }, role: "ADMIN" },
    select: { id: true },
  });
  return users.map((user) => user.id);
}
