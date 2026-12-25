import type { FastifyBaseLogger } from "fastify";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
  ADDRESS_BAN_MAX_DAYS,
  banListContract,
  type BanCovers,
} from "../../../models/helpdesk/admin-ban.schemas.js";
import {
  banStateWhere,
  deleteOrganizationBan,
  findOrganizationVisitorDigests,
  insertBan,
  listOrganizationBans,
  type BanRow,
} from "../../../repositories/helpdesk/ban.repository.js";
import { NotFoundError, ValidationError } from "../../../utils/app-error.js";
import type { ListQueryInput } from "../../../utils/list-query.js";
import { pageMeta } from "../../../utils/pagination.js";
import { AuditAction, recordAudit } from "../../audit/audit.service.js";
import { listDateContext } from "../../settings/report-settings.js";

/**
 * An organisation's visitor bans, at the desk (#183 D9): `/admin/helpdesk/bans*`,
 * guarded by `helpdesk:moderate` (`helpdesk_moderation.list` to read, `.block` to ban and lift).
 *
 * ## Whose bans
 *
 * The acting organisation's, and only those: another organisation's ban, and a
 * ban of another organisation's visitor, are the 404 of a missing one on every
 * route, an overseer of every organisation included. A seller bans the
 * visitors of its own chat.
 *
 * ## What a ban covers
 *
 * Always the visitor. With `covers: "address"` also the one address it last
 * came from, and with `"bucket"` every address of that address's bucket (an
 * IPv6 /64, an IPv4 address). The ban copies the keyed digest the visitor row
 * holds; it never sees, keeps or answers the address. A visitor started before
 * buckets were digested has no bucket to copy, and is 422.
 *
 * ## Lifting
 *
 * DELETE lifts a ban by deleting it: a lifted ban refuses nothing, and the
 * audit log is its record (who banned whom, what it covered, until when, and
 * who lifted it). An expired ban refuses nothing either and stays listed until
 * retention takes it, 30 days after its expiry.
 */

const notFound = () => new NotFoundError({ messageKey: "helpdesk.ban_not_found" });
const visitorNotFound = () => new NotFoundError({ messageKey: "helpdesk.visitor_not_found" });

export interface BanView {
  id: string;
  visitor: {
    id: string;
    widgetId: string | null;
    name: string | null;
    externalId: string | null;
    userId: string | null;
    /** The site vouched for it with a signed token (#183 D9): `externalId` and `name` are the site's word. */
    identified: boolean;
  };
  covers: string;
  reason: string | null;
  expiresAt: string | null;
  active: boolean;
  createdAt: string;
}

export function banView(row: BanRow, now: Date = new Date()): BanView {
  return {
    id: row.id,
    visitor: { ...row.visitor, identified: row.visitor.externalId !== null },
    covers: row.covers,
    reason: row.reason,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    active: row.expiresAt === null || row.expiresAt.getTime() > now.getTime(),
    createdAt: row.createdAt.toISOString(),
  };
}

export interface BanListQuery extends ListQueryInput {
  state?: "active" | "expired";
  visitorId?: string;
}

/** Paginated like every admin list (#531); expired bans stay until retention takes them. */
export async function listBans(organizationId: string, query: BanListQuery, now = new Date()) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = banListContract.resolve(query, dateContext);
  const bounds: Prisma.HelpdeskBanWhereInput[] = [where];
  if (query.state) bounds.push(banStateWhere(query.state, now));
  if (query.visitorId) bounds.push({ visitorId: query.visitorId });
  const { rows, total } = await listOrganizationBans(
    organizationId,
    { AND: bounds },
    orderBy,
    page,
  );
  return { bans: rows.map((row) => banView(row, now)), ...pageMeta(total, page) };
}

export interface BanInput {
  visitorId: string;
  covers?: BanCovers;
  reason?: string;
  expiresAt?: string;
}

/**
 * Ban one of the organisation's visitors, and what else `covers` names. Another
 * organisation's visitor is 404 `helpdesk.visitor_not_found`, as a missing
 * one. What the schema cannot check is one 422 `helpdesk.ban_invalid`: an
 * expiry not in the future, an address or bucket the visitor has no digest
 * of. Audited, without a digest.
 */
export async function createBan(
  organizationId: string,
  actorId: string,
  input: BanInput,
  logger?: FastifyBaseLogger,
  now: Date = new Date(),
) {
  const visitor = await findOrganizationVisitorDigests(organizationId, input.visitorId);
  if (!visitor) throw visitorNotFound();

  const covers: BanCovers = input.covers ?? "visitor";
  const fields: Record<string, string> = {};
  const expiresAt = input.expiresAt !== undefined ? new Date(input.expiresAt) : null;
  if (expiresAt !== null && !(expiresAt.getTime() > now.getTime())) {
    fields.expiresAt = "helpdesk.ban_expiry_past";
  } else if (
    covers !== "visitor" &&
    (expiresAt === null ||
      expiresAt.getTime() > now.getTime() + ADDRESS_BAN_MAX_DAYS * 24 * 60 * 60 * 1000)
  ) {
    // An address is shared (a carrier's NAT puts thousands behind one) and moves on:
    // a ban of one, or of its /64, always ends, and within 30 days.
    fields.expiresAt = "helpdesk.ban_address_needs_end";
  }
  const addressHash = covers === "address" ? visitor.ipHash : null;
  const bucketHash = covers === "bucket" ? visitor.bucketHash : null;
  if ((covers === "address" && !addressHash) || (covers === "bucket" && !bucketHash)) {
    fields.covers = "helpdesk.ban_address_unknown";
  }
  if (Object.keys(fields).length > 0) {
    throw new ValidationError(fields, { messageKey: "helpdesk.ban_invalid" });
  }

  const reason = input.reason?.trim() ? input.reason.trim() : null;
  const row = await insertBan({
    organizationId,
    visitorId: visitor.id,
    covers,
    addressHash,
    bucketHash,
    reason,
    expiresAt,
  });
  await recordAudit(
    {
      actorId,
      action: AuditAction.HelpdeskVisitorBanned,
      targetType: "helpdesk_visitor",
      targetId: visitor.id,
      organizationId,
      metadata: {
        banId: row.id,
        covers,
        expiresAt: expiresAt?.toISOString() ?? null,
        hasReason: reason !== null,
      },
    },
    logger,
  );
  return { ban: banView(row, now) };
}

/**
 * Lift the organisation's ban: it refuses nothing from the next request.
 * Another organisation's, and one already lifted, are 404
 * `helpdesk.ban_not_found`. Audited.
 */
export async function liftBan(
  organizationId: string,
  actorId: string,
  id: string,
  logger?: FastifyBaseLogger,
) {
  const row = await deleteOrganizationBan(organizationId, id);
  if (!row) throw notFound();
  await recordAudit(
    {
      actorId,
      action: AuditAction.HelpdeskVisitorUnbanned,
      targetType: "helpdesk_visitor",
      targetId: row.visitorId,
      organizationId,
      metadata: { banId: row.id, covers: row.covers },
    },
    logger,
  );
}
