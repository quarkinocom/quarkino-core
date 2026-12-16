import type { Prisma } from "../../generated/prisma/client.js";

/**
 * `google_identities`, the table Google's sign-in had to itself until M81
 * T81.22.
 *
 * A Google link is an outside identity now (`external_identities`, provider
 * {@link GOOGLE_PROVIDER_KEY}), and that is the only place it is READ. This
 * table is kept for one reason: the release before this one reads it and
 * nothing else, so an instance rolled back to it must still find every link,
 * the ones made after the upgrade included. So, for this release:
 *
 * - a new link is written here as well as there ({@link mirrorGoogleIdentity});
 * - a link a person removes is removed here too ({@link removeGoogleIdentityMirror}),
 *   so the release before does not sign them in through a link they took away;
 * - a merge moves it and an erasure deletes it, as the registries say
 *   (`kernel-models.ts`, `personal-data.ts`).
 *
 * Nothing here is a second answer to "which account is this Google person":
 * no function reads a row back. The release after this one stops writing the
 * table, and the one after that drops it (`docs/migrations.md`, expand and
 * contract).
 */

/** The provider key Google's identities are kept under. */
export const GOOGLE_PROVIDER_KEY = "google";

/** Both writes run inside the transaction that makes or removes the link. */
type Db = Prisma.TransactionClient;

export interface GoogleIdentityMirror {
  userId: string;
  googleSub: string;
  /** What Google said of the person: the old row's two snapshot columns. */
  profile?: Prisma.InputJsonValue;
}

/**
 * Write the previous release's copy of a link, inside the transaction that
 * makes the link.
 *
 * `skipDuplicates`, because the copy must never be what refuses a sign-in: a
 * row the previous release left for this account or this subject stays as it
 * is. A link whose profile carries no address (a module's, not the door's) has
 * no copy, since the old column is required and an invented value would be a
 * false one.
 */
export async function mirrorGoogleIdentity(db: Db, link: GoogleIdentityMirror): Promise<void> {
  const profile =
    link.profile !== null && typeof link.profile === "object" && !Array.isArray(link.profile)
      ? (link.profile as Record<string, unknown>)
      : {};
  if (typeof profile.email !== "string") return;
  await db.googleIdentity.createMany({
    data: [
      {
        userId: link.userId,
        googleSub: link.googleSub,
        email: profile.email,
        ...(typeof profile.picture === "string" ? { picture: profile.picture } : {}),
      },
    ],
    skipDuplicates: true,
  });
}

/** Remove the previous release's copy of an account's link, with the link. */
export async function removeGoogleIdentityMirror(db: Db, userId: string): Promise<void> {
  await db.googleIdentity.deleteMany({ where: { userId } });
}
