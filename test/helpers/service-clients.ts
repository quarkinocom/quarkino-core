import { mintKey } from "../../src/services/clients/keys.js";
import { prisma } from "./db.js";

/**
 * A service client and a key of its own, written straight to the tables (M81
 * T81.13), for a test whose subject is what the key reaches and not how an
 * operator issues one. The key is drawn here, per call: no test holds a
 * constant one, and none is in a snapshot.
 */
export interface ClientFixture {
  readonly id: string;
  readonly key: string;
  readonly keyId: string;
  readonly prefix: string;
  /** The whole key, as the client would hold it. */
  readonly secretKey: string;
  /** The header a request by this client sends. */
  readonly headers: { authorization: string };
}

let sequence = 0;

export async function aServiceClient(
  over: {
    key?: string;
    scopes?: readonly string[];
    allowedIps?: readonly string[];
    ratePerMinute?: number | null;
    status?: "ACTIVE" | "DISABLED";
    expiresAt?: Date | null;
    revokedAt?: Date | null;
  } = {},
): Promise<ClientFixture> {
  sequence += 1;
  const minted = mintKey();
  const client = await prisma.serviceClient.create({
    data: {
      key: over.key ?? `partner-${sequence}`,
      name: `Partner ${sequence}`,
      status: over.status ?? "ACTIVE",
      scopes: [...(over.scopes ?? [])],
      allowedIps: [...(over.allowedIps ?? [])],
      ratePerMinute: over.ratePerMinute ?? null,
      createdById: "fixture",
      keys: {
        create: {
          prefix: minted.prefix,
          secretHash: minted.secretHash,
          expiresAt: over.expiresAt ?? null,
          revokedAt: over.revokedAt ?? null,
        },
      },
    },
    include: { keys: true },
  });
  return {
    id: client.id,
    key: client.key,
    keyId: client.keys[0]!.id,
    prefix: minted.prefix,
    secretKey: minted.key,
    headers: { authorization: `Bearer ${minted.key}` },
  };
}
