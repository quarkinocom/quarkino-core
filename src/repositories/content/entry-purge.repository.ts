import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";
import { captureChange } from "../../services/history/capture.js";
import { countGrantsForEntry } from "./download-grant.repository.js";

/**
 * Deleting an entry for good (M71 T71.8).
 *
 * An entry is soft-deleted by the admin API and waits in the trash, where an
 * operator can restore it. Removing a recipe takes back entries nobody is
 * waiting for, and they have to leave the trash too: a type with an entry in
 * it, even a deleted one, cannot be deleted (the foreign key is `Restrict`).
 *
 * A file of its own, rather than a pair of functions in `entry.repository.ts`,
 * because the rules about reads that sit beside a delete
 * (`survivor-sort-totality`) are about files, and nothing the entry
 * repository lists or sweeps decides what this removes.
 */

/**
 * What a person or a sale made that points at an entry, by kind, where there
 * is any. A purge would take each of these with it: every one of the foreign
 * keys cascades or nulls, so the database would never refuse. Counted across
 * organisations on purpose: the question is whether anything at all still
 * hangs off this row.
 */
export async function entryPurgeBlockers(id: string): Promise<Record<string, number>> {
  const [reviews, reactions, downloads, cartLines, reservations, orderLines, plans] =
    await Promise.all([
      // A post its author withdrew waits for nobody; the purge cascades it.
      prisma.ugcPost.count({ where: { entryId: id, deletedAt: null } }),
      prisma.ugcReaction.count({ where: { entryId: id } }),
      countGrantsForEntry(id),
      prisma.cartLine.count({ where: { productEntryId: id } }),
      prisma.reservation.count({ where: { productEntryId: id } }),
      prisma.orderLine.count({ where: { productEntryId: id } }),
      prisma.membershipPlan.count({ where: { productEntryId: id } }),
    ]);
  const counts = { reviews, reactions, downloads, cartLines, reservations, orderLines, plans };
  return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));
}

/**
 * Delete an entry that is already in the trash, for good. The short links
 * minted for it go too, and its translation group's unique-field claims when
 * it was the group's last member: a claim nobody holds would refuse the value
 * to the next entry forever. Answers false when the row is not a deleted
 * entry, including when it stopped being one after it was read.
 */
export async function purgeDeletedEntryRow(id: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const before = await tx.entry.findFirst({ where: { id, deletedAt: { not: null } } });
    if (!before) return false;
    await tx.shortLink.deleteMany({ where: { targetEntryId: id } });
    const { count } = await tx.entry.deleteMany({ where: { id, deletedAt: { not: null } } });
    if (count === 0) return false;
    const sisters = await tx.entry.count({
      where: { translationGroupId: before.translationGroupId },
    });
    if (sisters === 0) {
      await tx.entryFieldClaim.deleteMany({
        where: {
          translationGroupId: before.translationGroupId,
          ...whereForOrg("own_org", before.organizationId),
        },
      });
    }
    await captureChange(tx, "entry", { before, after: null });
    return true;
  });
}
