import { emailsShownTo } from "../../user/person-reach.js";
import { countPendingDocuments } from "../../../repositories/case/case-document.repository.js";
import { listRecentCases } from "../../../repositories/case/case.repository.js";
import { countOpenCasesForBadge } from "../../case/case-admin.service.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

const RECENT_LIMIT = 8;

/**
 * Case-engine widgets (M22 T22.6). All require `cases:manage`, so an admin
 * without the capability never sees them (catalog filter) nor can resolve them
 * (compose skip) — the same three-point enforcement every widget uses.
 */
export const casesWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "cases.open",
    title: "Open cases",
    titleKey: "engagement_widget.cases_open.title",
    description: "Submitted cases not yet in a terminal status — the officer queue.",
    descriptionKey: "engagement_widget.cases_open.description",
    icon: "folder-open",
    category: "cases",
    capability: "cases:manage",
    answersFor: { kind: "organization" },
    feature: "cases",
    kind: "stat",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async ({ admin }) => ({
      kind: "stat",
      value: await countOpenCasesForBadge(admin.organizationId),
    }),
  }),

  defineDashboardWidget({
    key: "cases.pending_docs",
    title: "Documents to review",
    titleKey: "engagement_widget.cases_pending_docs.title",
    description: "Uploaded case documents awaiting approve / reject.",
    descriptionKey: "engagement_widget.cases_pending_docs.description",
    icon: "file-check",
    category: "cases",
    capability: "cases:manage",
    answersFor: { kind: "organization" },
    feature: "cases",
    kind: "stat",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async ({ admin }) => ({
      kind: "stat",
      value: await countPendingDocuments(admin.organizationId),
    }),
  }),

  defineDashboardWidget({
    key: "cases.recent",
    title: "Recent cases",
    titleKey: "engagement_widget.cases_recent.title",
    description: "The most recently opened cases, with tracking code and status.",
    descriptionKey: "engagement_widget.cases_recent.description",
    icon: "list",
    category: "cases",
    capability: "cases:manage",
    answersFor: { kind: "organization" },
    feature: "cases",
    kind: "list",
    sizes: ["M", "L"],
    configurable: false,
    cacheTtlSeconds: 60,
    resolve: async ({ admin, reach }) => {
      const rows = await listRecentCases(RECENT_LIMIT, admin.organizationId);
      const owners = await emailsShownTo(
        reach,
        rows.map((r) => r.user),
      );
      return {
        kind: "list",
        items: rows.map((r) => ({
          trackingCode: r.trackingCode,
          status: r.status,
          owner: owners.get(r.user.id) ?? null,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),
];
