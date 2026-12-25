import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * An organisation's chat widgets (#183 D2): the operator's reads and writes,
 * each in the acting organisation only (`whereForOrg("own_org")`), and the one
 * public read by key a widget page starts from.
 *
 * 🔒 No select here names `jwtSecret`. Whether a widget has a secret is read
 * from `jwtSecretRotatedAt`, which is written with it; the sealed secret is
 * written by {@link storeWidgetJwtSecret} in `chat.repository.ts` and read by
 * nobody until the `jwt` identity mode verifies a signature with it.
 */

export const WIDGET_SELECT = {
  id: true,
  organizationId: true,
  key: true,
  name: true,
  isActive: true,
  departmentIds: true,
  config: true,
  allowedOrigins: true,
  identityMode: true,
  offlineMode: true,
  jwtSecretRotatedAt: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.HelpdeskWidgetSelect;

export type WidgetRow = Prisma.HelpdeskWidgetGetPayload<{ select: typeof WIDGET_SELECT }>;

/** One page of the organisation's widgets, and how many the same `where` holds. */
export async function listOrganizationWidgets(
  organizationId: string,
  bounds: Prisma.HelpdeskWidgetWhereInput,
  orderBy: Prisma.HelpdeskWidgetOrderByWithRelationInput[],
  page: { skip: number; take: number },
): Promise<{ rows: WidgetRow[]; total: number }> {
  const where = { ...bounds, ...whereForOrg("own_org", organizationId) };
  const [rows, total] = await Promise.all([
    prisma.helpdeskWidget.findMany({
      where,
      select: WIDGET_SELECT,
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.helpdeskWidget.count({ where }),
  ]);
  return { rows, total };
}

/** The organisation's widget, or null: another organisation's is the same null. */
export function findOrganizationWidget(
  organizationId: string,
  id: string,
): Promise<WidgetRow | null> {
  return prisma.helpdeskWidget.findFirst({
    where: { id, ...whereForOrg("own_org", organizationId) },
    select: WIDGET_SELECT,
  });
}

export interface WidgetWrite {
  name?: string;
  isActive?: boolean;
  departmentIds?: string[];
  config?: Prisma.InputJsonValue;
  allowedOrigins?: string[];
  identityMode?: string;
  offlineMode?: string;
}

/** Insert a widget under a key the caller minted. A taken key is the caller's unique violation. */
export function insertWidget(
  organizationId: string,
  key: string,
  data: WidgetWrite & { name: string },
): Promise<WidgetRow> {
  return prisma.helpdeskWidget.create({
    data: { ...data, organizationId, key },
    select: WIDGET_SELECT,
  });
}

/**
 * Change the organisation's widget, unless it is revoked: a revoked widget is
 * final. Null when no such widget of the organisation is left unrevoked.
 */
export async function updateOrganizationWidget(
  organizationId: string,
  id: string,
  data: WidgetWrite,
): Promise<WidgetRow | null> {
  const { count } = await prisma.helpdeskWidget.updateMany({
    where: { id, revokedAt: null, ...whereForOrg("own_org", organizationId) },
    data,
  });
  return count === 0 ? null : findOrganizationWidget(organizationId, id);
}

/**
 * Revoke the organisation's widget: switched off and stamped, for good. Claimed
 * on `revokedAt IS NULL`, so two revokes at once record one moment; true when
 * this call was the one.
 */
export async function revokeOrganizationWidget(
  organizationId: string,
  id: string,
  at: Date,
): Promise<boolean> {
  const { count } = await prisma.helpdeskWidget.updateMany({
    where: { id, revokedAt: null, ...whereForOrg("own_org", organizationId) },
    data: { revokedAt: at, isActive: false },
  });
  return count === 1;
}

/** Which of these ids are the organisation's ACTIVE departments. */
export async function activeDepartmentIdsOf(
  organizationId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.department.findMany({
    where: { id: { in: [...ids] }, isActive: true, ...whereForOrg("own_org", organizationId) },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}

/** What a widget page's request is decided on, found by the public key it names. */
export const PUBLIC_WIDGET_SELECT = {
  id: true,
  key: true,
  organizationId: true,
  isActive: true,
  revokedAt: true,
  identityMode: true,
  allowedOrigins: true,
  organization: { select: { status: true } },
} as const satisfies Prisma.HelpdeskWidgetSelect;

export type PublicWidgetRow = Prisma.HelpdeskWidgetGetPayload<{
  select: typeof PUBLIC_WIDGET_SELECT;
}>;

/**
 * The widget a public key names, whatever its state: the caller refuses a
 * revoked, inactive or suspended one exactly as an unknown one. Unscoped by
 * design, as a storefront key's lookup is: the key IS how a page that belongs
 * to no session names its organisation.
 */
export function findWidgetByKey(key: string): Promise<PublicWidgetRow | null> {
  return prisma.helpdeskWidget.findUnique({ where: { key }, select: PUBLIC_WIDGET_SELECT });
}
