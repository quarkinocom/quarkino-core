import { prisma } from "../../database/prisma.js";
import { ForbiddenError, UnauthorizedError } from "../../utils/app-error.js";
import { addressInCidr, normaliseAddress } from "../security/ip-address.js";
import { parseKey, secretMatches } from "./keys.js";

/**
 * Who a `service` request is made by (M81 T81.13, D81.11).
 *
 * One answer for every key that is not good: unknown, revoked, expired and
 * malformed are all 401 `client.key_invalid`, with the same body, after the
 * same work. A caller that could tell "no such key" from "revoked" would be
 * told which prefixes exist, and a prefix is half of what it takes to be
 * believed by an operator on the phone.
 *
 * What a caller is told beyond that, it is told only after it has proved the
 * secret: that its client is switched off, or that it is calling from an
 * address it was not given. Those two are the partner's own misconfiguration,
 * and a 401 would send them looking for a key that is fine.
 */

/** The client a request resolved as. What `request.client` carries. */
export interface AuthenticatedClient {
  readonly id: string;
  /** The slug an operator chose: what a log line and an audit entry name it by. */
  readonly key: string;
  readonly scopes: readonly string[];
  /** Requests a minute, or null for the tier's. */
  readonly ratePerMinute: number | null;
  /** The public prefix of the key it presented. */
  readonly keyPrefix: string;
}

/** How stale `lastUsedAt` may be: the column says "in use", not "when exactly". */
export const LAST_USED_RESOLUTION_MS = 60_000;

/** Why a key was refused. For the log line and never for the caller. */
export type KeyRefusal =
  | "malformed"
  | "unknown"
  | "wrong_secret"
  | "revoked"
  | "expired"
  | "client_disabled"
  | "address_not_allowed";

export type KeyVerdict =
  | { readonly ok: true; readonly client: AuthenticatedClient }
  | {
      readonly ok: false;
      readonly refusal: KeyRefusal;
      /** The prefix presented, where what was presented was shaped as a key. Public. */
      readonly keyPrefix: string | null;
    };

/** The key in an `Authorization: Bearer …` header, or undefined. */
export function bearerOf(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const match = /^Bearer +(\S+)$/i.exec(header.trim());
  return match?.[1];
}

/**
 * Judge a presented key.
 *
 * The row is found by the prefix, and the secret is compared in constant time
 * against its hash. Where no row was found, or nothing shaped as a key was
 * presented, the same hash and the same comparison run against a value that
 * matches nothing: the time taken does not say which of the four it was.
 */
export async function judgeClientKey(
  presented: string | undefined,
  address: string,
  now: Date = new Date(),
): Promise<KeyVerdict> {
  const parsed = presented === undefined ? null : parseKey(presented);
  const keyPrefix = parsed?.prefix ?? null;
  const refused = (refusal: KeyRefusal): KeyVerdict => ({ ok: false, refusal, keyPrefix });
  const row = await prisma.serviceClientKey.findUnique({
    // A prefix nothing was issued under, for a key that is not shaped as one:
    // the lookup still runs, and finds nothing.
    where: { prefix: parsed?.prefix ?? "" },
    select: {
      id: true,
      prefix: true,
      secretHash: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      client: {
        select: {
          id: true,
          key: true,
          status: true,
          scopes: true,
          allowedIps: true,
          ratePerMinute: true,
        },
      },
    },
  });

  const proved = secretMatches(parsed?.secret ?? presented ?? "", row?.secretHash);
  if (!parsed) return refused("malformed");
  if (!row) return refused("unknown");
  if (!proved) return refused("wrong_secret");
  if (row.revokedAt !== null) return refused("revoked");
  if (row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime()) return refused("expired");

  const client = row.client;
  if (client.status !== "ACTIVE") return refused("client_disabled");

  if (client.allowedIps.length > 0) {
    const from = normaliseAddress(address);
    if (!client.allowedIps.some((range) => addressInCidr(from, range))) {
      return refused("address_not_allowed");
    }
  }

  // At most one write a minute per key. Conditional on the value read, so of
  // the requests that arrive together one moves the clock and the rest write
  // nothing; and its failure is swallowed, because a key that was good is
  // good whether or not its last use could be noted.
  if (
    row.lastUsedAt === null ||
    now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS
  ) {
    await prisma.serviceClientKey
      .updateMany({ where: { id: row.id, lastUsedAt: row.lastUsedAt }, data: { lastUsedAt: now } })
      .catch(() => undefined);
  }

  return {
    ok: true,
    client: {
      id: client.id,
      key: client.key,
      scopes: client.scopes,
      ratePerMinute: client.ratePerMinute,
      keyPrefix: row.prefix,
    },
  };
}

/**
 * What a refusal is answered. Four of them are one answer; the two that are
 * not are reached only by a caller that proved the secret.
 */
export function refusalError(refusal: KeyRefusal): UnauthorizedError | ForbiddenError {
  if (refusal === "client_disabled") return new ForbiddenError({ messageKey: "client.disabled" });
  if (refusal === "address_not_allowed") {
    return new ForbiddenError({ messageKey: "client.address_not_allowed" });
  }
  return new UnauthorizedError({ messageKey: "client.key_invalid" });
}
