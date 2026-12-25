import { leadCounts } from "../../repositories/dashboard/dashboard-commerce.repository.js";
import { countPendingDocuments } from "../../repositories/case/case-document.repository.js";
import { countOpenCasesForBadge } from "../case/case-admin.service.js";
import { countPendingForBadge, countReportedForBadge } from "../ugc/ugc-admin.service.js";
import { defineNavBadge, defineNavGroup } from "./define.js";

/**
 * Engagement's section of the sidebar (M21 T21.1), contributed by
 * engagement's manifest (M72 T72.2), with the counts its items show (M76
 * T76.2). Each reuses the M19 dashboard aggregate its widget shows.
 */

/** Form submissions nobody has opened. */
export const unreadLeadsBadge = defineNavBadge({
  key: "leads.unread",
  count: async (organizationId) => (await leadCounts(organizationId)).unread,
});

/** Submitted cases in no terminal status: the officer queue. */
export const openCasesBadge = defineNavBadge({
  key: "cases.open",
  count: (organizationId) => countOpenCasesForBadge(organizationId),
});

/** Uploaded case documents awaiting approve or reject. */
export const pendingDocumentsBadge = defineNavBadge({
  key: "cases.pending_docs",
  count: (organizationId) => countPendingDocuments(organizationId),
});

/** Posts awaiting moderation. */
export const pendingUgcBadge = defineNavBadge({
  key: "ugc.pending",
  count: (organizationId) => countPendingForBadge(organizationId),
});

/** Posts somebody reported. */
export const reportedUgcBadge = defineNavBadge({
  key: "ugc.reported",
  count: (organizationId) => countReportedForBadge(organizationId),
});

export const engagementNavGroup = defineNavGroup({
  key: "engagement",
  label: "Engagement",
  labelKey: "engagement_nav.group.engagement",
  icon: "inbox",
  order: 40,
  items: [
    {
      key: "engagement.leads",
      feature: "forms",
      label: "Leads",
      labelKey: "engagement_nav.item.engagement_leads",
      icon: "inbox",
      path: "/engagement/submissions",
      changes: "PATCH /admin/submissions/{id}",
      capability: null,
      permission: "submissions.list",
      badge: unreadLeadsBadge,
      order: 10,
    },
    {
      key: "engagement.forms",
      feature: "forms",
      label: "Forms",
      labelKey: "engagement_nav.item.engagement_forms",
      icon: "clipboard-list",
      path: "/engagement/forms",
      creates: "POST /admin/forms",
      capability: null,
      permission: "forms.list",
      creatable: true,
      createPermission: "forms.create",
      order: 20,
    },
    {
      key: "engagement.newsletter",
      feature: "newsletter",
      label: "Newsletter",
      labelKey: "engagement_nav.item.engagement_newsletter",
      icon: "mail",
      path: "/engagement/newsletter",
      capability: null,
      permission: "newsletter.list",
      instanceOnly: "newsletter.list",
      order: 30,
    },
    {
      key: "engagement.cases",
      feature: "cases",
      label: "Cases",
      labelKey: "engagement_nav.item.engagement_cases",
      icon: "folder-open",
      path: "/engagement/cases",
      changes: "PATCH /admin/cases/{id}/status",
      capability: null,
      permission: "cases.list",
      badge: openCasesBadge,
      order: 40,
    },
    {
      key: "engagement.case_documents",
      feature: "cases",
      label: "Document reviews",
      labelKey: "engagement_nav.item.engagement_case_documents",
      icon: "file-check",
      path: "/engagement/cases/documents",
      changes: "PATCH /admin/cases/{id}/documents/{docId}/review",
      capability: null,
      permission: "cases.list",
      badge: pendingDocumentsBadge,
      order: 50,
    },
    {
      key: "engagement.ugc",
      label: "Reviews & comments",
      labelKey: "engagement_nav.item.engagement_ugc",
      icon: "message-square",
      path: "/engagement/ugc",
      changes: "PATCH /admin/ugc/{id}/moderate",
      capability: null,
      permission: "ugc.list",
      badge: pendingUgcBadge,
      order: 60,
    },
    {
      key: "engagement.ugc_reported",
      label: "Reported UGC",
      labelKey: "engagement_nav.item.engagement_ugc_reported",
      icon: "flag",
      path: "/engagement/ugc?reportedOnly=true",
      changes: "PATCH /admin/ugc/{id}/moderate",
      capability: null,
      permission: "ugc.list",
      badge: reportedUgcBadge,
      order: 70,
    },
  ],
});
