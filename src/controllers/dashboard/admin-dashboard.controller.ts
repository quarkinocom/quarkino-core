import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { BadRequestError } from "../../utils/app-error.js";
import {} from "../../services/authz/capabilities.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { widgetCategories } from "../../services/dashboard/widgets/categories.js";
import { categoryHeading } from "../../services/dashboard/widgets/labels.js";
import { getFeatureStates } from "../../services/features/feature-flags.service.js";
import { toCatalogItem, widgetsForAdmin } from "../../services/dashboard/widgets/registry.js";
import { resolveRange } from "../../services/dashboard/range.js";
import {
  composeDashboard,
  resolveSingleWidget,
  type RefreshMode,
} from "../../services/dashboard/dashboard.service.js";
import { getReportTimeZone } from "../../services/settings/report-settings.js";
import {
  getLayout,
  saveLayout,
  type ActingAdmin,
} from "../../services/dashboard/layout.service.js";

function actingAdmin(request: FastifyRequest): ActingAdmin {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    capabilities: admin.capabilities,
    organizationId: admin.organization.id,
    grants: admin.grants,
  };
}

function etagOf(payload: string): string {
  return `"${createHash("sha256").update(payload).digest("hex").slice(0, 32)}"`;
}

interface DashboardQuery {
  range?: number;
  refresh?: RefreshMode;
}

/**
 * GET /admin/dashboard/widgets — the capability- and feature-filtered catalog
 * (picker), with the headings its widgets stand under, in the picker's order.
 * Titles, descriptions and headings are in the request's language (#20 D14).
 */
export async function getWidgetCatalog(request: FastifyRequest, reply: FastifyReply) {
  const admin = actingAdmin(request);
  const locale = await resolveRequestLocale(request);
  const widgets = widgetsForAdmin([...admin.capabilities], await getFeatureStates()).map((def) =>
    toCatalogItem(def, locale),
  );
  const used = new Set<string>(widgets.map((widget) => widget.category));
  const categories = widgetCategories()
    .filter((category) => used.has(category.key))
    .map((category) => categoryHeading(category, locale));
  reply.header("cache-control", "private, no-store");
  return reply.code(200).send({ widgets, categories });
}

/** GET /admin/dashboard — the admin's layout with each widget's resolved data. */
export async function getDashboard(
  request: FastifyRequest<{ Querystring: DashboardQuery }>,
  reply: FastifyReply,
) {
  const admin = actingAdmin(request);
  const now = new Date();
  const range = resolveRange(request.query.range, now, await getReportTimeZone());
  const refresh: RefreshMode = request.query.refresh === "hard" ? "hard" : "soft";

  const { widgets, unavailable } = await composeDashboard(
    admin,
    range,
    refresh,
    now,
    await resolveRequestLocale(request),
  );
  const body = { range: range.days, refresh, widgets, unavailable };

  reply.header("cache-control", "private, max-age=0, must-revalidate");
  // ETag excludes the volatile cache stamps so an unchanged dashboard still 304s.
  const etag = etagOf(
    JSON.stringify({
      widgets: widgets.map((w) => ({ ...w, cachedAt: undefined, stale: undefined })),
      unavailable,
    }),
  );
  reply.header("etag", etag);
  if (request.headers["if-none-match"] === etag) return reply.code(304).send();
  return reply.code(200).send(body);
}

interface SingleWidgetQuery extends DashboardQuery {
  config?: string;
}

/** GET /admin/dashboard/widgets/:key — resolve one widget (the card refresh). */
export async function getSingleWidget(
  request: FastifyRequest<{ Params: { key: string }; Querystring: SingleWidgetQuery }>,
  reply: FastifyReply,
) {
  const admin = actingAdmin(request);
  const now = new Date();
  const range = resolveRange(request.query.range, now, await getReportTimeZone());
  const refresh: RefreshMode = request.query.refresh === "hard" ? "hard" : "soft";

  let config: Record<string, unknown> | null = null;
  if (request.query.config) {
    try {
      config = JSON.parse(request.query.config) as Record<string, unknown>;
    } catch {
      throw new BadRequestError({ messageKey: "dashboard.invalid_config_expected_a_json_object" });
    }
  }

  const widget = await resolveSingleWidget(
    admin,
    request.params.key,
    config,
    range,
    refresh,
    now,
    await resolveRequestLocale(request),
  );
  reply.header("cache-control", "private, no-store");
  return reply.code(200).send(widget);
}

/** PUT /admin/dashboard/layout — save the arrangement (validated in the service). */
export async function putDashboardLayout(
  request: FastifyRequest<{ Body: { widgets: unknown[] } }>,
  reply: FastifyReply,
) {
  const admin = actingAdmin(request);
  await saveLayout(admin, request.body.widgets as Parameters<typeof saveLayout>[1]);
  const saved = await getLayout(admin);
  reply.header("cache-control", "private, no-store");
  return reply.code(200).send({
    widgets: saved.map((p) => ({
      key: p.definition.key,
      size: p.size,
      title: p.title,
      color: p.color,
      config: p.config,
    })),
  });
}
