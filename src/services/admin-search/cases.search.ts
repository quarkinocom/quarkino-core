import { emailsShownTo, peopleWithContact } from "../user/person-reach.js";
import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";

/**
 * Cases — matches a tracking code or the owner's email, either one anywhere in the text (the email
 * the organisation's own records hold, for a reader who may not open an account). Gated by
 * `cases:manage` so only a case officer can locate a case (which links a person
 * to a legally-sensitive record). The answer payload never surfaces here — this
 * only deep-links into the CRM detail screen.
 */
export const casesSearchProvider = defineAdminSearchProvider({
  key: "cases",
  order: 90,
  label: "Cases",
  labelKey: "engagement_nav.search.cases",
  type: "case",
  capability: "cases:manage",
  feature: "cases",
  run: async (query, limit, ctx): Promise<AdminSearchHit[]> => {
    const owners = ctx.opensAccounts
      ? { user: { email: { contains: query, mode: "insensitive" as const } } }
      : { userId: { in: await peopleWithContact(ctx.organizationId, query) } };
    const rows = await prisma.case.findMany({
      where: {
        ...whereForOrg("own_org", ctx.organizationId),
        OR: [{ trackingCode: { contains: query, mode: "insensitive" } }, owners],
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        trackingCode: true,
        status: true,
        user: { select: { id: true, email: true } },
      },
    });
    const emails = await emailsShownTo(
      { organizationId: ctx.organizationId, orgScope: ctx.opensAccounts ? "all_orgs" : "own_org" },
      rows.map((r) => r.user),
    );
    return rows.map((r) => {
      const email = emails.get(r.user.id);
      return {
        id: r.id,
        title: r.trackingCode,
        subtitle: email ? `${email} · ${r.status}` : r.status,
        type: "case",
        adminPath: `/engagement/cases/${r.id}`,
      };
    });
  },
});
