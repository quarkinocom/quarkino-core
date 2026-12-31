import { phoneSearchDigits } from "../../utils/phone.js";
import { otpPolicy } from "../settings/auth-settings.js";
import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";

/** Form submissions (leads) — matches the submitter's email or name. */
export const submissionsSearchProvider = defineAdminSearchProvider({
  key: "submissions",
  order: 60,
  label: "Submissions",
  labelKey: "engagement_nav.search.submissions",
  type: "submission",
  capability: "submissions:manage",
  feature: "forms",
  run: async (query, limit, ctx): Promise<AdminSearchHit[]> => {
    // As it was typed in the form, so a local one is looked for too.
    const digits = phoneSearchDigits(query, (await otpPolicy()).defaultCallingCode);
    const rows = await prisma.formSubmission.findMany({
      where: {
        ...whereForOrg("own_org", ctx.organizationId),
        OR: [
          { contactEmail: { contains: query, mode: "insensitive" } },
          { contactName: { contains: query, mode: "insensitive" } },
          // A sender who gave only a phone is found by it.
          { contactPhone: { contains: query } },
          ...digits.map((part) => ({ contactPhone: { contains: part } })),
        ],
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        contactEmail: true,
        contactPhone: true,
        contactName: true,
        status: true,
        form: { select: { title: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      title: r.contactName ?? r.contactEmail ?? r.contactPhone ?? r.form.title,
      subtitle: `${r.form.title} · ${r.status.toLowerCase()}`,
      type: "submission",
      adminPath: `/engagement/submissions/${r.id}`,
    }));
  },
});
