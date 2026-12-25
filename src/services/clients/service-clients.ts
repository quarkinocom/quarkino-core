import { prisma } from "../../database/prisma.js";
import { isUniqueViolationOn } from "../../database/unique-violation.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  liveKeyWhere,
  serviceClientListContract,
  type ServiceClientStatus,
} from "../../models/admin/service-client.schemas.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import { isValidCidr } from "../security/ip-address.js";
import { listDateContext } from "../settings/report-settings.js";
import type { ClientScope } from "./define.js";
import { mintKey } from "./keys.js";
import { clientScopeInLocale } from "./scope-labels.js";
import { FALLBACK_LOCALE } from "../../i18n/locales.js";
import { declaredClientScope, declaredClientScopes } from "./registry.js";

/**
 * Service clients as an operator manages them (M81 T81.13, D81.11).
 *
 * Nothing here returns a key's hash, and one function returns a key: `issueKey`,
 * once, to the response that asked for it. Everything else names a key by its
 * prefix.
 */

/**
 * How many keys of one client are accepted at once. Two, so a key is rotated
 * with an overlap: issue the second, move the partner to it, revoke the first.
 * One would make every rotation an outage; more than two would be keys nobody
 * remembers issuing.
 */
export const MAX_LIVE_KEYS = 2;

const KEY_SELECT = {
  id: true,
  prefix: true,
  label: true,
  expiresAt: true,
  revokedAt: true,
  lastUsedAt: true,
  createdAt: true,
} as const;

const CLIENT_SELECT = {
  id: true,
  key: true,
  name: true,
  description: true,
  status: true,
  scopes: true,
  allowedIps: true,
  ratePerMinute: true,
  createdAt: true,
  updatedAt: true,
} as const;

type KeyRow = Prisma.ServiceClientKeyGetPayload<{ select: typeof KEY_SELECT }>;
type ClientRow = Prisma.ServiceClientGetPayload<{ select: typeof CLIENT_SELECT }>;

export interface ServiceClientKeyView {
  id: string;
  prefix: string;
  label: string | null;
  state: "LIVE" | "EXPIRED" | "REVOKED";
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

/** Whether a key is accepted at `now`, its client's status aside. */
function isLive(row: Pick<KeyRow, "revokedAt" | "expiresAt">, now: Date): boolean {
  return row.revokedAt === null && (row.expiresAt === null || row.expiresAt > now);
}

function keyView(row: KeyRow, now: Date): ServiceClientKeyView {
  return {
    id: row.id,
    prefix: row.prefix,
    label: row.label,
    state: row.revokedAt ? "REVOKED" : isLive(row, now) ? "LIVE" : "EXPIRED",
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function clientView(row: ClientRow) {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    status: row.status as ServiceClientStatus,
    scopes: row.scopes,
    allowedIps: row.allowedIps,
    ratePerMinute: row.ratePerMinute,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The live keys of a set of clients, counted in one query. */
/**
 * 🔒 A client is given scopes from the composed list only (AC10). A key no
 * composed unit declares would be a grant nobody can describe, waiting for a
 * module that might one day use the name for something else.
 */
function assertScopesDeclared(
  scopes: readonly string[],
  alreadyHeld: readonly string[] = [],
): void {
  // Only what is being ADDED is judged: a scope of a module that has since
  // been switched off stays on the client's row, and a form that sends the
  // list back unchanged must not be refused for it (F-309).
  const unknown = scopes.find(
    (scope) => !alreadyHeld.includes(scope) && !declaredClientScope(scope),
  );
  if (unknown !== undefined) {
    throw new ValidationError(
      { scopes: "service_client.scope_unknown" },
      { messageKey: "service_client.scope_unknown", params: { scope: unknown } },
    );
  }
}

/**
 * The scopes a change names are judged against what the client already holds
 * (F-309), so the stored list is read here, apart from the write: it only
 * decides which names are being added, and the write does not branch on it.
 */
async function assertScopesAddable(id: string, scopes: readonly string[]): Promise<void> {
  const stored = await prisma.serviceClient.findUnique({ where: { id }, select: { scopes: true } });
  if (!stored) throw notFound();
  assertScopesDeclared(scopes, stored.scopes);
}

function assertRanges(ranges: readonly string[]): void {
  const bad = ranges.find((range) => !isValidCidr(range));
  if (bad !== undefined) {
    throw new ValidationError(
      { allowedIps: "service_client.address_invalid" },
      { messageKey: "service_client.address_invalid", params: { value: bad } },
    );
  }
}

const notFound = () => new NotFoundError({ messageKey: "service_client.not_found" });

export function availableClientScopes(): readonly ClientScope[] {
  return declaredClientScopes();
}

export async function listServiceClients(
  query: ListQueryInput,
  locale: string = FALLBACK_LOCALE,
  now: Date = new Date(),
) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = serviceClientListContract.resolve(query, dateContext);
  const [rows, total] = await Promise.all([
    prisma.serviceClient.findMany({
      where,
      select: { ...CLIENT_SELECT, _count: { select: { keys: { where: liveKeyWhere(now) } } } },
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.serviceClient.count({ where }),
  ]);
  return {
    serviceClients: rows.map((row) => ({ ...clientView(row), liveKeys: row._count.keys })),
    availableScopes: availableClientScopes().map((scope) => clientScopeInLocale(scope, locale)),
    ...pageMeta(total, page),
  };
}

export async function getServiceClient(id: string, now: Date = new Date()) {
  const row = await prisma.serviceClient.findUnique({
    where: { id },
    select: { ...CLIENT_SELECT, keys: { select: KEY_SELECT, orderBy: { createdAt: "desc" } } },
  });
  if (!row) throw notFound();
  return {
    serviceClient: { ...clientView(row), keys: row.keys.map((key) => keyView(key, now)) },
  };
}

export interface CreateServiceClientInput {
  key: string;
  name: string;
  description?: string | null;
  scopes?: readonly string[];
  allowedIps?: readonly string[];
  ratePerMinute?: number | null;
}

export async function createServiceClient(input: CreateServiceClientInput, createdById: string) {
  const scopes = [...(input.scopes ?? [])];
  const allowedIps = [...(input.allowedIps ?? [])];
  assertScopesDeclared(scopes);
  assertRanges(allowedIps);
  try {
    const row = await prisma.serviceClient.create({
      data: {
        key: input.key,
        name: input.name.trim(),
        description: input.description?.trim() || null,
        scopes,
        allowedIps,
        ratePerMinute: input.ratePerMinute ?? null,
        createdById,
      },
      select: { id: true },
    });
    return await getServiceClient(row.id);
  } catch (error) {
    if (isUniqueViolationOn(error, "service_clients_key_key")) {
      throw new ConflictError({ messageKey: "service_client.key_taken" });
    }
    throw error;
  }
}

export interface UpdateServiceClientInput {
  name?: string;
  description?: string | null;
  scopes?: readonly string[];
  allowedIps?: readonly string[];
  ratePerMinute?: number | null;
  status?: ServiceClientStatus;
}

/** Change a client. Answers the client, and the names of the fields that were sent. */
export async function updateServiceClient(id: string, input: UpdateServiceClientInput) {
  if (input.scopes) await assertScopesAddable(id, input.scopes);
  if (input.allowedIps) assertRanges(input.allowedIps);
  const data: Prisma.ServiceClientUpdateManyMutationInput = {
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.description !== undefined ? { description: input.description?.trim() || null } : {}),
    ...(input.scopes !== undefined ? { scopes: [...input.scopes] } : {}),
    ...(input.allowedIps !== undefined ? { allowedIps: [...input.allowedIps] } : {}),
    ...(input.ratePerMinute !== undefined ? { ratePerMinute: input.ratePerMinute } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
  };
  const changed = await prisma.serviceClient.updateMany({ where: { id }, data });
  if (changed.count === 0) throw notFound();
  return { ...(await getServiceClient(id)), changed: Object.keys(data).sort() };
}

export interface IssueKeyInput {
  label?: string | null;
  expiresAt?: string | null;
}

const MINT_ATTEMPTS = 3;

/**
 * Issue a key. The whole key is in the value this returns and nowhere else:
 * the row holds its prefix and the hash of its secret.
 *
 * The limit is counted and the key inserted under a lock on the client's row,
 * so two operators issuing at once cannot leave a client with three live keys:
 * the second waits, counts the first's, and is refused.
 */
export async function issueKey(clientId: string, input: IssueKeyInput, now: Date = new Date()) {
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
  if (expiresAt !== null && expiresAt.getTime() <= now.getTime()) {
    throw new ValidationError(
      { expiresAt: "service_client.expiry_in_past" },
      { messageKey: "service_client.expiry_in_past" },
    );
  }
  // The prefix is the server's to mint, so a collision on it is not a refusal
  // to report: another is drawn. The retry is for the index's sake, not the odds'.
  for (let attempt = 1; ; attempt += 1) {
    const minted = mintKey();
    try {
      const row = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "service_clients" WHERE "id" = ${clientId} FOR UPDATE`;
        if (locked.length === 0) throw notFound();
        const live = await tx.serviceClientKey.count({
          where: { clientId, ...liveKeyWhere(now) },
        });
        if (live >= MAX_LIVE_KEYS) {
          throw new ConflictError({
            messageKey: "service_client.key_limit",
            params: { max: MAX_LIVE_KEYS },
          });
        }
        return tx.serviceClientKey.create({
          data: {
            clientId,
            prefix: minted.prefix,
            secretHash: minted.secretHash,
            label: input.label?.trim() || null,
            expiresAt,
          },
          select: KEY_SELECT,
        });
      });
      return { key: minted.key, serviceClientKey: keyView(row, now) };
    } catch (error) {
      if (attempt >= MINT_ATTEMPTS || !isUniqueViolationOn(error, "service_client_keys_prefix_key"))
        throw error;
    }
  }
}

/**
 * Revoke a key. It is refused from the next request, and the row is kept: its
 * prefix is never issued again and the list says the client once had it.
 * Asked again, it answers the key as it stands and changes nothing.
 */
export async function revokeKey(clientId: string, keyId: string, now: Date = new Date()) {
  const row = await prisma.serviceClientKey.findFirst({
    where: { id: keyId, clientId },
    select: { id: true },
  });
  // A key of another client is a 404: a question about the address.
  if (!row) throw new NotFoundError({ messageKey: "service_client.key_not_found" });
  const revoked = await prisma.serviceClientKey.updateMany({
    where: { id: row.id, revokedAt: null },
    data: { revokedAt: now },
  });
  const current = await prisma.serviceClientKey.findUniqueOrThrow({
    where: { id: row.id },
    select: KEY_SELECT,
  });
  return { serviceClientKey: keyView(current, now), revoked: revoked.count === 1 };
}
