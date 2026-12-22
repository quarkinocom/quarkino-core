import { prisma } from "../../database/prisma.js";

/**
 * Persistence for a user's TOTP 2FA state + single-use recovery codes (M20).
 * Secrets arrive already encrypted (secret-box blobs) and recovery codes already
 * hashed — this layer never sees plaintext. All operations are user-scoped.
 */

/** Stash a not-yet-verified enrolment secret (setup, before enable). */
export function setPendingSecret(userId: string, encryptedSecret: string): Promise<unknown> {
  return prisma.user.update({
    where: { id: userId },
    data: { twoFactorPendingSecret: encryptedSecret },
  });
}

/** Promote the pending secret to active, enabling 2FA and seeding the replay step. */
export function enableTwoFactor(
  userId: string,
  encryptedSecret: string,
  lastStep: number,
): Promise<unknown> {
  return prisma.user.update({
    where: { id: userId },
    data: {
      twoFactorSecret: encryptedSecret,
      twoFactorPendingSecret: null,
      twoFactorEnabledAt: new Date(),
      twoFactorLastStep: lastStep,
    },
  });
}

/** Advance the replay guard after a successful TOTP verification. */
export function bumpLastStep(userId: string, step: number): Promise<unknown> {
  return prisma.user.update({ where: { id: userId }, data: { twoFactorLastStep: step } });
}

/**
 * Fully disable TOTP — clears the secret, pending, step, and every recovery
 * code unless told to keep them (another factor still needs them, F-008).
 */
export function clearTwoFactor(
  userId: string,
  options: { keepRecoveryCodes?: boolean } = {},
): Promise<unknown> {
  return prisma.$transaction([
    ...(options.keepRecoveryCodes ? [] : [prisma.recoveryCode.deleteMany({ where: { userId } })]),
    prisma.user.update({
      where: { id: userId },
      data: {
        twoFactorSecret: null,
        twoFactorPendingSecret: null,
        twoFactorEnabledAt: null,
        twoFactorLastStep: null,
      },
    }),
  ]);
}

/** Replace the user's recovery-code set atomically (enable / regenerate). */
export function replaceRecoveryCodes(userId: string, codeHashes: string[]): Promise<unknown> {
  return prisma.$transaction([
    prisma.recoveryCode.deleteMany({ where: { userId } }),
    prisma.recoveryCode.createMany({
      data: codeHashes.map((codeHash) => ({ userId, codeHash })),
    }),
  ]);
}

/** How many unused recovery codes remain for the user. */
export function countActiveRecoveryCodes(userId: string): Promise<number> {
  return prisma.recoveryCode.count({ where: { userId, usedAt: null } });
}

/**
 * Atomically consume a recovery code — the single-use guarantee. Returns true
 * only for the ONE caller that flips `usedAt` from null (a concurrent replay
 * yields a single success; every later attempt returns false).
 */
export async function consumeRecoveryCode(userId: string, codeHash: string): Promise<boolean> {
  const res = await prisma.recoveryCode.updateMany({
    where: { userId, codeHash, usedAt: null },
    data: { usedAt: new Date() },
  });
  return res.count === 1;
}

/**
 * Take away every way of passing a second step an account has (F-277): the
 * authenticator, every passkey, every recovery code. One transaction, so an
 * account is never left with a passkey and no codes, or the reverse. Counts
 * what was there, for the notice and the audit row; nothing is written when
 * there was nothing.
 */
export async function removeAllSecondFactors(userId: string): Promise<{
  authenticator: boolean;
  passkeys: number;
  codes: number;
}> {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { twoFactorSecret: true, twoFactorPendingSecret: true, twoFactorEnabledAt: true },
    });
    const authenticator = Boolean(user?.twoFactorSecret ?? user?.twoFactorEnabledAt);
    const passkeys = await tx.webAuthnCredential.deleteMany({ where: { userId } });
    const codes = await tx.recoveryCode.deleteMany({ where: { userId } });
    if (authenticator || user?.twoFactorPendingSecret) {
      await tx.user.update({
        where: { id: userId },
        data: {
          twoFactorSecret: null,
          twoFactorPendingSecret: null,
          twoFactorEnabledAt: null,
          twoFactorLastStep: null,
        },
      });
    }
    return { authenticator, passkeys: passkeys.count, codes: codes.count };
  });
}
