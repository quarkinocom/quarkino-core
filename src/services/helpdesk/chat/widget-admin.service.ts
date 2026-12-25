import { randomBytes } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { isUniqueViolationOn } from "../../../database/unique-violation.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
  widgetListContract,
  type WidgetIdentityMode,
  type WidgetOfflineMode,
} from "../../../models/helpdesk/admin-widget.schemas.js";
import type { WidgetConfig } from "../../../models/helpdesk/widget-config.schemas.js";
import {
  activeDepartmentIdsOf,
  findOrganizationWidget,
  insertWidget,
  listOrganizationWidgets,
  revokeOrganizationWidget,
  updateOrganizationWidget,
  type WidgetRow,
  type WidgetWrite,
} from "../../../repositories/helpdesk/widget.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../../../utils/app-error.js";
import type { ListQueryInput } from "../../../utils/list-query.js";
import { pageMeta } from "../../../utils/pagination.js";
import { AuditAction, recordAudit } from "../../audit/audit.service.js";
import { listDateContext } from "../../settings/report-settings.js";
import { normaliseWidgetOrigins } from "./widget-origins.js";
import { rotateWidgetJwtSecret } from "./widget-secret.js";

/**
 * An organisation's chat widgets, at the desk (#183 D2, livechat-technical
 * §2.2, §3.2): `/admin/helpdesk/widgets*`, guarded by `helpdesk:configure`.
 *
 * ## Whose widgets
 *
 * The acting organisation's, and only those: another organisation's widget is
 * the 404 of a missing one on every route, an overseer of every organisation
 * included. A seller configures its own chat; nobody configures it for them
 * from here.
 *
 * ## Deactivate, revoke
 *
 * `isActive: false` (PATCH) switches a widget off and back on: a page that
 * embeds it is told nobody is online. DELETE revokes it: switched off and
 * stamped for good, its key never issued again and refused as an unknown one.
 * The row stays, because its visitors and their conversations name it.
 *
 * ## The secret
 *
 * {@link rotateSecret} makes a new HS256 signing secret for the `jwt` identity
 * mode and answers it this once; the previous one stops verifying at once. The
 * design names no grace window (livechat-technical §3.2), so there is none: a
 * host application moves to the new secret before it signs another token. The
 * audit row says that it was rotated and when; never the secret.
 */

const notFound = () => new NotFoundError({ messageKey: "helpdesk.widget_not_found" });
const revoked = () => new ConflictError({ messageKey: "helpdesk.widget_revoked" });

/** A widget as the desk reads it: no secret, only whether there is one. */
export interface WidgetView {
  id: string;
  key: string;
  name: string;
  state: "active" | "inactive" | "revoked";
  isActive: boolean;
  departmentIds: string[];
  config: WidgetConfig;
  allowedOrigins: string[];
  identityMode: string;
  offlineMode: string;
  hasJwtSecret: boolean;
  jwtSecretRotatedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function widgetView(row: WidgetRow): WidgetView {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    state: row.revokedAt ? "revoked" : row.isActive ? "active" : "inactive",
    isActive: row.isActive,
    departmentIds: row.departmentIds,
    config: (row.config ?? {}) as WidgetConfig,
    allowedOrigins: row.allowedOrigins,
    identityMode: row.identityMode,
    offlineMode: row.offlineMode,
    hasJwtSecret: row.jwtSecretRotatedAt !== null,
    jwtSecretRotatedAt: row.jwtSecretRotatedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface WidgetInput {
  name?: string;
  isActive?: boolean;
  departmentIds?: string[];
  config?: WidgetConfig;
  allowedOrigins?: string[];
  identityMode?: WidgetIdentityMode;
  offlineMode?: WidgetOfflineMode;
}

/**
 * What the schema cannot say about a write: the teams are the organisation's
 * and active, every origin is one, and the pre-chat form is coherent. Each
 * refusal is a field of one 422 `helpdesk.widget_config_invalid`.
 */
async function checkedWrite(organizationId: string, input: WidgetInput): Promise<WidgetWrite> {
  const fields: Record<string, string> = {};
  const write: WidgetWrite = {};

  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name === "") fields.name = "helpdesk.widget_name_blank";
    write.name = name;
  }
  if (input.isActive !== undefined) write.isActive = input.isActive;
  if (input.identityMode !== undefined) write.identityMode = input.identityMode;
  if (input.offlineMode !== undefined) write.offlineMode = input.offlineMode;

  if (input.departmentIds !== undefined) {
    const ids = [...new Set(input.departmentIds)];
    const own = await activeDepartmentIdsOf(organizationId, ids);
    input.departmentIds.forEach((id, index) => {
      if (!own.has(id)) fields[`departmentIds.${index}`] = "helpdesk.widget_department_invalid";
    });
    write.departmentIds = ids;
  }

  if (input.allowedOrigins !== undefined) {
    const normalised = normaliseWidgetOrigins(input.allowedOrigins);
    if (normalised.ok) write.allowedOrigins = normalised.origins;
    else {
      for (const index of normalised.invalid) {
        fields[`allowedOrigins.${index}`] = "helpdesk.widget_origin_invalid";
      }
    }
  }

  if (input.config !== undefined) {
    const seen = new Set<string>();
    (input.config.preChat?.fields ?? []).forEach((field, index) => {
      const at = `config.preChat.fields.${index}`;
      if (seen.has(field.key)) fields[`${at}.key`] = "helpdesk.widget_field_duplicate";
      seen.add(field.key);
      const isSelect = field.type === "select";
      if (isSelect !== (field.options !== undefined)) {
        fields[`${at}.options`] = "helpdesk.widget_field_options";
      }
    });
    write.config = input.config as Prisma.InputJsonValue;
  }

  if (Object.keys(fields).length > 0) {
    throw new ValidationError(fields, { messageKey: "helpdesk.widget_config_invalid" });
  }
  return write;
}

/** Paginated like every admin list (#531); revoked widgets stay, as history. */
export async function listWidgets(
  organizationId: string,
  query: ListQueryInput & { state?: "active" | "inactive" | "revoked" },
) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = widgetListContract.resolve(query, dateContext);
  const state: Prisma.HelpdeskWidgetWhereInput =
    query.state === "revoked"
      ? { revokedAt: { not: null } }
      : query.state === "active"
        ? { revokedAt: null, isActive: true }
        : query.state === "inactive"
          ? { revokedAt: null, isActive: false }
          : {};
  const { rows, total } = await listOrganizationWidgets(
    organizationId,
    { AND: [where, state] },
    orderBy,
    page,
  );
  return { widgets: rows.map(widgetView), ...pageMeta(total, page) };
}

export async function getWidget(organizationId: string, id: string) {
  const row = await findOrganizationWidget(organizationId, id);
  if (!row) throw notFound();
  return { widget: widgetView(row) };
}

/** A widget's public key: a prefix and 24 URL-safe characters (18 random bytes). */
export function generateWidgetKey(): string {
  return `hw_${randomBytes(18).toString("base64url")}`;
}

/** How many keys to draw before a collision is treated as a fault, not chance. */
const MINT_ATTEMPTS = 3;

/**
 * Create a widget in the organisation. Its key is the server's to mint and
 * never a caller's to supply, so a collision on it draws another key (at 144
 * random bits, for the index's sake rather than the odds'). Audited.
 */
export async function createWidget(
  organizationId: string,
  actorId: string,
  input: WidgetInput & { name: string },
  logger?: FastifyBaseLogger,
) {
  const write = await checkedWrite(organizationId, input);
  let row: WidgetRow | undefined;
  for (let attempt = 1; !row; attempt += 1) {
    try {
      row = await insertWidget(organizationId, generateWidgetKey(), {
        ...write,
        name: write.name ?? input.name,
      });
    } catch (error) {
      if (attempt >= MINT_ATTEMPTS || !isUniqueViolationOn(error, "helpdesk_widgets_key_key")) {
        throw error;
      }
    }
  }
  await recordAudit(
    {
      actorId,
      action: AuditAction.HelpdeskWidgetCreated,
      targetType: "helpdesk_widget",
      targetId: row.id,
      organizationId,
      metadata: { name: row.name, identityMode: row.identityMode, origins: row.allowedOrigins },
    },
    logger,
  );
  return { widget: widgetView(row) };
}

/** The fields a change names, before and after: what the audit row records of it. */
const AUDITED = [
  "name",
  "isActive",
  "departmentIds",
  "allowedOrigins",
  "identityMode",
  "offlineMode",
] as const;

/**
 * Change the organisation's widget. A revoked one is 409
 * `helpdesk.widget_revoked`: it is final. `config` and `allowedOrigins`
 * replace what was there. Audited with what changed; a write that changes
 * nothing records nothing.
 */
export async function updateWidget(
  organizationId: string,
  actorId: string,
  id: string,
  input: WidgetInput,
  logger?: FastifyBaseLogger,
) {
  const before = await findOrganizationWidget(organizationId, id);
  if (!before) throw notFound();
  if (before.revokedAt) throw revoked();
  const write = await checkedWrite(organizationId, input);
  const after = await updateOrganizationWidget(organizationId, id, write);
  // Revoked between the read and the write.
  if (!after) throw revoked();

  const changes: Record<string, { from: Prisma.InputJsonValue; to: Prisma.InputJsonValue }> = {};
  for (const field of AUDITED) {
    if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) {
      changes[field] = { from: before[field], to: after[field] };
    }
  }
  const configChanged = JSON.stringify(before.config) !== JSON.stringify(after.config);
  if (Object.keys(changes).length > 0 || configChanged) {
    await recordAudit(
      {
        actorId,
        action: AuditAction.HelpdeskWidgetUpdated,
        targetType: "helpdesk_widget",
        targetId: id,
        organizationId,
        // The config is the organisation's copy and layout: that it changed is
        // recorded, and the widget's own row holds what it now says.
        metadata: { changes, ...(configChanged ? { configChanged: true } : {}) },
      },
      logger,
    );
  }
  return { widget: widgetView(after) };
}

/**
 * Revoke the organisation's widget, for good. Idempotent: a revoked widget is
 * answered as it stands, and only the call that revoked it is audited.
 */
export async function revokeWidget(
  organizationId: string,
  actorId: string,
  id: string,
  logger?: FastifyBaseLogger,
  now: Date = new Date(),
) {
  const before = await findOrganizationWidget(organizationId, id);
  if (!before) throw notFound();
  if (await revokeOrganizationWidget(organizationId, id, now)) {
    await recordAudit(
      {
        actorId,
        action: AuditAction.HelpdeskWidgetRevoked,
        targetType: "helpdesk_widget",
        targetId: id,
        organizationId,
        metadata: { key: before.key },
      },
      logger,
    );
  }
  const after = await findOrganizationWidget(organizationId, id);
  return { widget: widgetView(after!) };
}

/**
 * A new signing secret for the widget, answered this once; the previous one
 * stops verifying at once. A revoked widget is 409 `helpdesk.widget_revoked`.
 * The audit row records the rotation and its moment, never the secret.
 */
export async function rotateSecret(
  organizationId: string,
  actorId: string,
  id: string,
  logger?: FastifyBaseLogger,
  now: Date = new Date(),
) {
  const before = await findOrganizationWidget(organizationId, id);
  if (!before) throw notFound();
  if (before.revokedAt) throw revoked();
  const secret = await rotateWidgetJwtSecret(organizationId, id, now);
  if (secret === null) throw revoked();
  await recordAudit(
    {
      actorId,
      action: AuditAction.HelpdeskWidgetSecretRotated,
      targetType: "helpdesk_widget",
      targetId: id,
      organizationId,
      metadata: { hadSecret: before.jwtSecretRotatedAt !== null },
    },
    logger,
  );
  const after = await findOrganizationWidget(organizationId, id);
  return { widget: widgetView(after!), secret };
}
