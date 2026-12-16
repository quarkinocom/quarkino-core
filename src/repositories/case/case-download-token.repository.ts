import { prisma } from "../../database/prisma.js";

/** Persistence for single-use case-document download tokens (M22 T22.4). */

export function createCaseDownloadToken(data: {
  documentId: string;
  tokenHash: string;
  /** Who minted it — the caller redemption must match (#894). */
  mintedById: string;
  requestIp: string | null;
  expiresAt: Date;
}) {
  return prisma.caseDownloadToken.create({ data });
}

export function findCaseDownloadTokenByHash(tokenHash: string) {
  return prisma.caseDownloadToken.findUnique({ where: { tokenHash } });
}

/**
 * Atomically consume a token: flips `usedAt` only if it is still unused, so two
 * concurrent requests can never both succeed. Returns true when THIS call
 * consumed it.
 */
export async function consumeCaseDownloadToken(
  id: string,
  usedIp: string | null,
  /** Who spent it, so the download's audit row can name an actor (#894). */
  usedById: string,
): Promise<boolean> {
  const res = await prisma.caseDownloadToken.updateMany({
    where: { id, usedAt: null },
    data: { usedAt: new Date(), usedIp, usedById },
  });
  return res.count === 1;
}
