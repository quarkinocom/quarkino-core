import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { buildSearchQuery, tsQuerySql } from "../../repositories/content/search-sql.js";
import { sqlFor } from "../authz/visibility.js";
import { sqlForOrg } from "../authz/scope.js";
import { defineAdminSearchProvider } from "./define.js";
import type { AdminSearchHit } from "./types.js";
import { getEnabledLocales } from "../i18n/locale-settings.js";

/**
 * Content entries — reuses the M17 weighted `search_vector` (the same ranked FTS
 * the admin list uses), so it matches title/body/field text and, crucially,
 * includes **drafts** (the public `/search` never does). Locale-scoped so the
 * GIN index stays usable. Soft-deleted rows are excluded.
 */
export const entriesSearchProvider = defineAdminSearchProvider({
  key: "entries",
  order: 10,
  label: "Content",
  type: "entry",
  capability: "content:manage",
  narrowsByContentType: true,
  run: async (query, limit, ctx): Promise<AdminSearchHit[]> => {
    const tsquery = buildSearchQuery(query);
    if (!tsquery) return [];
    // Every language the instance has, each with its own text-search
    // configuration (F-257): entries in any other language than `en` were
    // never found.
    const locales = await getEnabledLocales();
    const matches = locales.map(
      (locale) =>
        Prisma.sql`(e.locale = ${locale} AND e.search_vector @@ ${tsQuerySql(locale, tsquery)})`,
    );
    const rank = Prisma.join(
      locales.map(
        (locale) =>
          Prisma.sql`WHEN e.locale = ${locale} THEN ts_rank(e.search_vector, ${tsQuerySql(locale, tsquery)})`,
      ),
      " ",
    );
    const ofType = ctx.contentTypes
      ? Prisma.sql`AND t.key IN (${Prisma.join([...ctx.contentTypes])})`
      : Prisma.empty;
    const rows = await prisma.$queryRaw<
      { id: string; title: string; status: string; type_key: string }[]
    >(Prisma.sql`
      SELECT e.id, e.title, e.status::text AS status, t.key AS type_key
      FROM entries e
      JOIN content_types t ON t.id = e.content_type_id
      WHERE e.deleted_at IS NULL AND (${Prisma.join(matches, " OR ")})
        ${ofType}
        AND ${sqlFor(ctx.viewer, Prisma.raw('e."visible_to_role_ids"'))}
        AND ${sqlForOrg("own_org", ctx.organizationId, Prisma.raw('e."organization_id"'))}
      ORDER BY CASE ${rank} ELSE 0 END DESC, e.created_at DESC
      LIMIT ${limit}
    `);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      subtitle: `${r.type_key} · ${r.status.toLowerCase()}`,
      type: "entry",
      adminPath: `/content/entries/${r.id}`,
    }));
  },
});
