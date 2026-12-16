import { prisma } from "../../database/prisma.js";

/**
 * Persistence for registered WebAuthn credentials (M20 T20.9). Only public
 * material is stored — the public key + the signature counter (clone-detection
 * anchor). All operations are user-scoped.
 */

export interface CreateWebAuthnCredentialData {
  userId: string;
  credentialId: string; // base64url
  publicKey: string; // base64 of the COSE public-key bytes
  counter: bigint;
  transports?: string | null;
  label?: string | null;
}

export function createWebAuthnCredential(data: CreateWebAuthnCredentialData) {
  return prisma.webAuthnCredential.create({
    data: {
      userId: data.userId,
      credentialId: data.credentialId,
      publicKey: data.publicKey,
      counter: data.counter,
      transports: data.transports ?? null,
      label: data.label ?? null,
    },
  });
}

export function listWebAuthnCredentialsForUser(userId: string) {
  return prisma.webAuthnCredential.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
  });
}

export function countWebAuthnCredentialsForUser(userId: string): Promise<number> {
  return prisma.webAuthnCredential.count({ where: { userId } });
}

/** Look up a credential by its (globally-unique) credentialId. */
export function findWebAuthnCredentialById(credentialId: string) {
  return prisma.webAuthnCredential.findUnique({ where: { credentialId } });
}

/** Advance the signature counter + touch lastUsedAt after a verified assertion. */
export function updateWebAuthnCredentialCounter(id: string, counter: bigint) {
  return prisma.webAuthnCredential.update({
    where: { id },
    data: { counter, lastUsedAt: new Date() },
  });
}

/** Delete one of the user's own credentials; count 0 ⇒ not theirs (→ 404). */
export function deleteWebAuthnCredentialForUser(id: string, userId: string) {
  return prisma.webAuthnCredential.deleteMany({ where: { id, userId } });
}
