import { requestSitemapRegeneration } from "../seo/sitemap/shards.js";
import { randomUUID } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { findEntryInOrganization } from "../../repositories/content/entry.repository.js";
import type { EntryDTO } from "../../models/content/content-entry.types.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { fieldAccessForActor } from "../authz/field-access.js";
import { captureChange } from "../history/capture.js";
import { syncEntryAttachments } from "./attachment-mirror.js";
import { syncEntryTerms } from "../taxonomy/entry-term.service.js";
import { bustContentPagesForEntry } from "./content-page.service.js";
import { getEntryForAdmin } from "./entry-admin.service.js";
import { ancestorIdsIn, hierarchyFor, pathFor } from "./entry-hierarchy.service.js";
import { snapshotEntry } from "./entry-version.service.js";
import { syncEntryReferences } from "./reference.service.js";
import { claimSharedValues, sharedFieldsOf } from "./shared-fields.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { resolveFields } from "./entry-mappers.js";

/**
 * Putting a soft-deleted entry back (#1103).
 *
 * #858 made both name indexes partial (`WHERE deleted_at IS NULL`), so a
 * deleted entry releases its `slug` and its `url_encode` the moment it goes,
 * and somebody else may take them. That fixed the reported harm and moved the
 * problem here: clearing `deleted_at` on a row whose name now belongs to a live
 * entry is a P2002. §6.12 wrote the rule down before anything restored, and
 * `soft-delete-name-release.test.ts` has been waiting for this file since.
 *
 * ## What comes back, and how
 *
 * - **As a DRAFT**, with its schedule cleared, on the `rollbackEntryForAdmin`
 *   precedent: a human decides when it is live again. WordPress made the same
 *   call in 5.6 — an untrashed post returns as a draft, not as whatever it was
 *   (core Trac #23022). A schedule left in place would publish it behind the
 *   operator's back at a date chosen before it was deleted.
 * - **Under its own names if they are free**, and `<name>-2`, `-3`, … if not,
 *   for the slug and the url key independently. No `-copy`: a restored entry is
 *   the same piece coming back. WordPress's `wp_unique_post_slug` answers the
 *   same collision the same way. The response says which name it came back
 *   under, because `about-us-2` is a link nobody knows to fix otherwise.
 * - **Without a redirect.** `updateEntry` mints one when a slug changes, and
 *   this deliberately does not go through it: the old name may belong to a
 *   live entry now, and a redirect from it would take that entry's address.
 * - **Where it can hang in the tree.** Its children were lifted to its parent
 *   when it was deleted and stay there — they may have been edited or moved
 *   since. Its own place is re-read: a delete or a move after it went leaves
 *   its `path` pointing at rows that are gone or have moved, so it hangs from
 *   its nearest live ancestor, or becomes a root.
 * - **Alone, if its place in a translation group was filled.** A sister in the
 *   same locale may have been created while it was deleted; two sisters in one
 *   locale is a group nobody can read, so it comes back in a group of its own.
 *
 * What the delete tore down and the entry's own data can rebuild — its
 * reference edges, its media attachments, its terms — is rebuilt from that
 * data. What belonged to other records is not taken back from them: a
 * collection the delete re-anchored onto a sister keeps the sister.
 */

/** The ORIGINAL if free, else `<name>-2`, `-3`, … — §6.12's rule, no `-copy`. */
export function nextFreeEntryName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${name}-${n}`)) n += 1;
  return `${name}-${n}`;
}

export interface RestoreEntryResult {
  entry: EntryDTO;
  /** Only the names that were taken meanwhile. */
  renamed: { slug?: { from: string; to: string }; urlEncode?: { from: string; to: string } };
  /** Set when it came back under a different parent than the one it left. */
  reparented: { from: string | null; to: string | null } | null;
  translationDetached: boolean;
}

/** How many times a name taken between reading and writing is retried. */
const NAME_RACE_ATTEMPTS = 3;

export async function restoreEntryForAdmin(
  id: string,
  access: AdminAccess,
  actorId: string | null,
): Promise<RestoreEntryResult> {
  const existing = await findEntryInOrganization(id, { ...access, includeDeleted: true });
  if (!existing) throw new NotFoundError({ messageKey: "entry.not_found" });
  if (existing.deletedAt === null) throw new ConflictError({ messageKey: "entry.not_deleted" });
  const { maxDepth } = await hierarchyFor(existing.contentTypeId);

  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      const outcome = await prisma.$transaction(async (tx) => {
        // Re-read inside the transaction: a second restore that got here first
        // has already brought it back, and this one must not run twice.
        const before = await tx.entry.findFirst({ where: { id, deletedAt: { not: null } } });
        if (!before) throw new ConflictError({ messageKey: "entry.not_deleted" });

        const live = {
          contentTypeId: before.contentTypeId,
          locale: before.locale,
          deletedAt: null,
          NOT: { id },
        };
        const [slugs, keys] = await Promise.all([
          tx.entry.findMany({
            where: { ...live, slug: { startsWith: before.slug } },
            select: { slug: true },
          }),
          tx.entry.findMany({
            where: { ...live, urlEncode: { startsWith: before.urlEncode } },
            select: { urlEncode: true },
          }),
        ]);
        const slug = nextFreeEntryName(before.slug, new Set(slugs.map((row) => row.slug)));
        const urlEncode = nextFreeEntryName(
          before.urlEncode,
          new Set(keys.map((row) => row.urlEncode)),
        );

        // Its nearest ancestor that is still live, in this type, locale and
        // organisation, and shallow enough to hang a child from — nearest first.
        const ancestorIds = ancestorIdsIn(before.path, id);
        const candidates =
          ancestorIds.length === 0
            ? []
            : await tx.entry.findMany({
                where: {
                  id: { in: ancestorIds },
                  deletedAt: null,
                  contentTypeId: before.contentTypeId,
                  locale: before.locale,
                  organizationId: before.organizationId,
                },
                select: { id: true, path: true, depth: true },
              });
        const byId = new Map(candidates.map((node) => [node.id, node]));
        const parent =
          [...ancestorIds]
            .reverse()
            .map((ancestorId) => byId.get(ancestorId))
            .find((node) => node !== undefined && node.depth + 2 <= maxDepth) ?? null;

        const sister = await tx.entry.findFirst({
          where: {
            translationGroupId: before.translationGroupId,
            organizationId: before.organizationId,
            locale: before.locale,
            deletedAt: null,
            NOT: { id },
          },
          select: { id: true },
        });

        const restoredGroupId = sister ? randomUUID() : before.translationGroupId;
        // The codes this piece wore are claimed again for the group it comes back in (F-403): the
        // trash released them, and somebody may hold one now, which is a 409 and nothing restored.
        const type = await findContentTypeById(before.contentTypeId);
        if (type) {
          await claimSharedValues(tx, {
            organizationId: before.organizationId,
            fields: sharedFieldsOf(resolveFields(type)),
            data: (before.data ?? {}) as Record<string, unknown>,
            translationGroupId: restoredGroupId,
          });
        }

        // The precondition is in the WRITE (idiom A, `docs/concurrency-contract.md`).
        // The re-read above is the ordinary answer to a restore that already
        // happened; this is the answer to one happening NOW — two restores that
        // both read the row deleted would otherwise both write it, and the second
        // would stamp a second RESTORE version and audit row on one act.
        const { count } = await tx.entry.updateMany({
          where: { id, deletedAt: { not: null } },
          data: {
            deletedAt: null,
            slug,
            urlEncode,
            status: "DRAFT",
            publishedAt: null,
            scheduledPublishAt: null,
            scheduledUnpublishAt: null,
            parentId: parent?.id ?? null,
            path: pathFor(parent?.path ?? null, id),
            depth: parent ? parent.depth + 1 : 0,
            ...(sister ? { translationGroupId: restoredGroupId } : {}),
          },
        });
        if (count === 0) throw new ConflictError({ messageKey: "entry.not_deleted" });
        const after = await tx.entry.findUniqueOrThrow({ where: { id } });
        // The same change record the delete wrote, in the other direction, so
        // "who brought this back, and under what name" has an answer.
        await captureChange(tx, "entry", { before, after });
        return { before, after, detached: sister !== null };
      });

      // A restored page is back in the sitemap (F-417).
      requestSitemapRegeneration();
      const { before, after, detached } = outcome;
      await syncEntryReferences(id);
      await syncEntryAttachments(id);
      await syncEntryTerms(id);
      await snapshotEntry(after, "RESTORE", actorId);
      await bustContentPagesForEntry(id);

      const renamed: RestoreEntryResult["renamed"] = {};
      if (after.slug !== before.slug) renamed.slug = { from: before.slug, to: after.slug };
      if (after.urlEncode !== before.urlEncode) {
        renamed.urlEncode = { from: before.urlEncode, to: after.urlEncode };
      }
      return {
        entry: await getEntryForAdmin(
          id,
          access,
          await fieldAccessForActor(actorId, access.organizationId),
        ),
        renamed,
        reparented:
          after.parentId === before.parentId ? null : { from: before.parentId, to: after.parentId },
        translationDetached: detached,
      };
    } catch (error) {
      // Somebody took a name between the read and the write. Read again: the
      // next free one is further along. Past the bound it is a real conflict.
      if (isUniqueViolation(error) && attempt < NAME_RACE_ATTEMPTS) continue;
      if (isUniqueViolation(error)) throw new ConflictError({ messageKey: "entry.slug_exists" });
      throw error;
    }
  }
}
