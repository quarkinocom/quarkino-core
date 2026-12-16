import type { Prisma } from "../../../generated/prisma/client.js";
import { captureChange } from "../../history/capture.js";
import { defineAccountMergeStep, type AccountMergeStep, type MergeContext } from "./define.js";
import { moveRowsWhereFree } from "./move.js";
import { GOOGLE_PROVIDER_KEY } from "../../../repositories/auth/google-identity.repository.js";

/**
 * The kernel's part of a merge of two accounts (M81 T81.12, D81.10): what the
 * person is reached by, their own choices and records, and 🔒 the end of
 * everything that proved the absorbed account.
 *
 * Each step is named by the models whose declaration points at it
 * (`kernel-models.ts`), which is where the reason for each is written.
 */

type Tx = Prisma.TransactionClient;

/**
 * Outside identities and Google's. An identity moves, so that signing in
 * through it reaches the survivor; where both accounts have one of a provider
 * the survivor keeps its own and the absorbed account's is dropped, and the
 * note says which, for the audit entry. A provider's key is not personal; a
 * subject is, and is never in the note.
 */
async function identities(tx: Tx, { fromUserId, intoUserId }: MergeContext) {
  const held = new Set(
    (
      await tx.externalIdentity.findMany({
        where: { userId: intoUserId },
        select: { provider: true },
      })
    ).map((row) => row.provider),
  );
  const theirs = await tx.externalIdentity.findMany({
    where: { userId: fromUserId },
    select: { id: true, provider: true },
    orderBy: { provider: "asc" },
  });
  const dropped = theirs.filter((row) => held.has(row.provider));
  const moved = theirs.filter((row) => !held.has(row.provider));
  if (dropped.length > 0) {
    await tx.externalIdentity.deleteMany({ where: { id: { in: dropped.map((row) => row.id) } } });
  }
  if (moved.length > 0) {
    await tx.externalIdentity.updateMany({
      where: { id: { in: moved.map((row) => row.id) } },
      data: { userId: intoUserId },
    });
  }
  const movedKeys = moved.map((row) => row.provider);
  const droppedKeys = dropped.map((row) => row.provider);

  // M81 T81.22: a Google link is one of the identities above. What follows is
  // its copy in `google_identities`, which the release before this one reads:
  // it goes where the link went, so a rollback reaches the survivor too. It is
  // reported only where the copy stood alone (a link that release made while
  // an instance was rolled back to it), since the link itself is named above.
  const reported = new Set([...movedKeys, ...droppedKeys]);
  const google = await tx.googleIdentity.findUnique({
    where: { userId: fromUserId },
    select: { id: true },
  });
  if (google) {
    const own = await tx.googleIdentity.findUnique({
      where: { userId: intoUserId },
      select: { id: true },
    });
    if (own) {
      await tx.googleIdentity.deleteMany({ where: { id: google.id } });
      if (!reported.has(GOOGLE_PROVIDER_KEY)) droppedKeys.push(GOOGLE_PROVIDER_KEY);
    } else {
      await tx.googleIdentity.update({ where: { id: google.id }, data: { userId: intoUserId } });
      if (!reported.has(GOOGLE_PROVIDER_KEY)) movedKeys.push(GOOGLE_PROVIDER_KEY);
    }
  }
  return { identitiesMoved: movedKeys, identitiesDropped: droppedKeys };
}

/**
 * The email address and the phone number. The survivor gains one it lacks and
 * the absorbed account has, and only one that was VERIFIED there.
 *
 * 🔒 An identifier is what a sign-in code is sent to. An address the absorbed
 * account merely typed, moved to the survivor, would let whoever reads that
 * mailbox sign in to an account they never held: acting on an identifier
 * nobody proved is how an account is taken over before its owner arrives
 * (Sudhodanan and Paverd, 2022). Nothing the survivor has is replaced.
 */
async function identifiers(tx: Tx, { fromUserId, intoUserId }: MergeContext) {
  const from = await tx.user.findUniqueOrThrow({ where: { id: fromUserId } });
  const into = await tx.user.findUniqueOrThrow({ where: { id: intoUserId } });

  const gained: string[] = [];
  const give: Prisma.UserUpdateInput = {};
  const take: Prisma.UserUpdateInput = {};
  if (into.email === null && from.email !== null && from.emailVerifiedAt !== null) {
    give.email = from.email;
    give.emailVerifiedAt = from.emailVerifiedAt;
    take.email = null;
    gained.push("email");
  }
  if (into.phone === null && from.phone !== null && from.phoneVerifiedAt !== null) {
    give.phone = from.phone;
    give.phoneVerifiedAt = from.phoneVerifiedAt;
    take.phone = null;
    gained.push("phone");
  }
  if (gained.length > 0) {
    // The absorbed account lets go first: both columns are unique.
    const gave = await tx.user.update({ where: { id: fromUserId }, data: take });
    const gainedBy = await tx.user.update({ where: { id: intoUserId }, data: give });
    // Both accounts' histories say an identifier changed, as any change of one does.
    await captureChange(tx, "user", { before: from, after: gave });
    await captureChange(tx, "user", { before: into, after: gainedBy });
  }
  return { identifiersGained: gained };
}

/**
 * Contact numbers and addresses. A number the survivor already lists is not
 * listed twice: the absorbed account's copy stays with it, and the addresses
 * that rang it ring the survivor's. The survivor's primary number and default
 * address stay what they were.
 */
async function contactDetails(tx: Tx, context: MergeContext) {
  const { fromUserId, intoUserId } = context;
  const mine = await tx.userPhone.findMany({
    where: { userId: intoUserId },
    select: { id: true, number: true, isPrimary: true },
  });
  const byNumber = new Map(mine.map((phone) => [phone.number, phone.id]));
  const theirs = await tx.userPhone.findMany({
    where: { userId: fromUserId },
    select: { id: true, number: true },
  });
  for (const phone of theirs) {
    const same = byNumber.get(phone.number);
    if (same === undefined) continue;
    await tx.address.updateMany({ where: { userPhoneId: phone.id }, data: { userPhoneId: same } });
  }
  const phones = await moveRowsWhereFree(
    tx,
    "UserPhone",
    {
      column: "userId",
      unique: [["number"]],
      ...(mine.some((phone) => phone.isPrimary) ? { set: { isPrimary: false } } : {}),
    },
    context,
  );

  const hasDefault =
    (await tx.address.count({ where: { userId: intoUserId, isDefault: true } })) > 0;
  const addresses = await tx.address.updateMany({
    where: { userId: fromUserId },
    data: { userId: intoUserId, ...(hasDefault ? { isDefault: false } : {}) },
  });
  return { phonesMoved: phones.moved, addressesMoved: addresses.count };
}

/**
 * The person's own choices. Wherever both accounts decided, the survivor's
 * decision stands; the absorbed account's fills only what the survivor never
 * answered.
 */
async function preferences(tx: Tx, context: MergeContext) {
  const { fromUserId, intoUserId } = context;
  const notification = await moveRowsWhereFree(
    tx,
    "NotificationPreference",
    { column: "userId", unique: [["groupKey", "channelKind"]] },
    context,
  );
  const onboarding = await moveRowsWhereFree(
    tx,
    "OnboardingProgress",
    { column: "userId", unique: [["stepKey"]] },
    context,
  );
  const relations = await moveRowsWhereFree(
    tx,
    "UserRelation",
    { column: "userId", unique: [["targetType", "targetId", "type"]] },
    context,
  );

  const from = await tx.user.findUniqueOrThrow({
    where: { id: fromUserId },
    select: { preferences: true },
  });
  const theirs = asObject(from.preferences);
  if (Object.keys(theirs).length > 0) {
    const into = await tx.user.findUniqueOrThrow({
      where: { id: intoUserId },
      select: { preferences: true },
    });
    await tx.user.update({
      where: { id: intoUserId },
      data: { preferences: { ...theirs, ...asObject(into.preferences) } as Prisma.InputJsonObject },
    });
  }
  return {
    notificationPreferencesMoved: notification.moved,
    onboardingStepsMoved: onboarding.moved,
    relationsMoved: relations.moved,
  };
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Acceptances of the instance's documents. The survivor ends with every
 * version either account accepted, and where both accepted one version, with
 * the LATER acceptance of it: the earlier is the one a reader would otherwise
 * take for the date consent was last given.
 */
async function documentAcceptances(tx: Tx, { fromUserId, intoUserId }: MergeContext) {
  const theirs = await tx.termsAcceptance.findMany({
    where: { userId: fromUserId },
    select: { id: true, versionId: true, acceptedAt: true },
  });
  if (theirs.length === 0) return { acceptancesMoved: 0 };
  const mine = new Map(
    (
      await tx.termsAcceptance.findMany({
        where: { userId: intoUserId, versionId: { in: theirs.map((row) => row.versionId) } },
        select: { id: true, versionId: true, acceptedAt: true },
      })
    ).map((row) => [row.versionId, row]),
  );
  const move: string[] = [];
  const replaced: string[] = [];
  for (const row of theirs) {
    const own = mine.get(row.versionId);
    if (!own) move.push(row.id);
    else if (row.acceptedAt.getTime() > own.acceptedAt.getTime()) {
      replaced.push(own.id);
      move.push(row.id);
    }
  }
  if (replaced.length > 0) {
    await tx.termsAcceptance.deleteMany({ where: { id: { in: replaced } } });
  }
  if (move.length > 0) {
    await tx.termsAcceptance.updateMany({
      where: { id: { in: move } },
      data: { userId: intoUserId },
    });
  }
  return { acceptancesMoved: move.length };
}

/**
 * What the desk wrote ABOUT the absorbed account: a remark on it, a label put
 * on it. Both follow the person, so a merge is no way to shed either. Who
 * wrote a remark and who assigned a label are untouched.
 */
async function operatorRecords(tx: Tx, context: MergeContext) {
  const remarks = await tx.remark.updateMany({
    where: { targetType: "user", targetId: context.fromUserId },
    data: { targetId: context.intoUserId },
  });
  const labels = await moveRowsWhereFree(
    tx,
    "LabelAssignment",
    { column: "ownerId", unique: [["labelId"]], scope: { ownerType: "users" } },
    context,
  );
  return { remarksMoved: remarks.count, labelsMoved: labels.moved };
}

/**
 * 🔒 The end of everything that proved the absorbed account. Its sessions are
 * revoked, and its unspent hand-off codes, passkeys, recovery codes, trusted
 * devices and password hashes are destroyed. None is given to the survivor:
 * an account must not gain a way in that its holder did not set up on it. The
 * password and the second factor on the account's own row go when the row is
 * made a tombstone.
 */
async function credentials(tx: Tx, { fromUserId }: MergeContext) {
  const where = { userId: fromUserId };
  const sessions = await tx.refreshToken.updateMany({
    where: { ...where, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await tx.sessionHandoff.deleteMany({ where });
  await tx.recoveryCode.deleteMany({ where });
  await tx.webAuthnCredential.deleteMany({ where });
  await tx.trustedDevice.deleteMany({ where });
  await tx.passwordHistory.deleteMany({ where });
  return { sessionsRevoked: sessions.count };
}

export const KERNEL_MERGE_STEPS: readonly AccountMergeStep[] = Object.freeze([
  defineAccountMergeStep({ key: "kernel.identities", order: 100, run: identities }),
  defineAccountMergeStep({ key: "kernel.identifiers", order: 110, run: identifiers }),
  defineAccountMergeStep({ key: "kernel.contact_details", order: 120, run: contactDetails }),
  defineAccountMergeStep({ key: "kernel.preferences", order: 130, run: preferences }),
  defineAccountMergeStep({
    key: "kernel.document_acceptances",
    order: 140,
    run: documentAcceptances,
  }),
  defineAccountMergeStep({ key: "kernel.operator_records", order: 150, run: operatorRecords }),
  // Last of the kernel's, and after every module's: a step that refuses does
  // so before a session is touched (all of it is undone either way).
  defineAccountMergeStep({ key: "kernel.credentials", order: 9000, run: credentials }),
]);
