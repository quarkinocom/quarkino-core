import { schedulesHolding } from "./schedule-access.js";
import { createHash } from "node:crypto";
import { decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";
import {
  createDestination,
  deleteDestination,
  findDestination,
  findDestinationSecret,
  listDestinations,
  updateDestination,
  type SafeDestination,
} from "../../repositories/export/export-destination.repository.js";
import { orgScopeFor, scopeFor } from "../authz/scope.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/app-error.js";
import { assertDeliverableEndpoint, type HostLookup } from "./destinations/endpoint.js";
import type { DestinationCredentials, ResolvedDestination } from "./destinations/types.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * Export destinations (M57 T57.10, #370).
 *
 * ## The credential is write-only, at every layer at once
 *
 * It arrives on a create or an update, is sealed immediately, and is never read
 * back by anything an operator can reach. The repository's ordinary reads do
 * not select the ciphertext at all, so there is no field to leak; the one read
 * that does is named `findDestinationSecret` and has exactly one caller, the
 * delivery path.
 *
 * What an operator sees instead is a FINGERPRINT — a truncated digest of the
 * ACCESS KEY ID, not of the secret. It answers "is this the key I think it is"
 * for somebody comparing two destinations, and it is derived from the half of
 * the pair that is already an identifier rather than from the half that is a
 * password. A digest of the secret would be a small oracle: cheap to confirm a
 * guess against, and there is no reason to build one.
 *
 * ## Where the endpoint is checked
 *
 * Once, here, on every write. Not in the driver — a driver that decided which
 * endpoints were allowed would mean the second driver gets to decide again, and
 * two answers to "may we send bytes there" is one more than is safe.
 */

export interface DestinationActor {
  id: string;
  organizationId: string;
  /**
   * Readonly, because the caller now hands over `AdminIdentity.grants` — the
   * set the plugin resolved once, scopes included (#989) — rather than a fresh
   * array it expanded locally. Everything here only reads it.
   */
  grants: ReadonlySet<string> | readonly string[];
}

const RESOURCE = "export_destinations";

function requirePermission(actor: DestinationActor, action: string): void {
  const wanted = `${RESOURCE}.${action}`;
  if (scopeFor(actor.grants, wanted) === null) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
}

function orgScope(actor: DestinationActor, action: string) {
  return orgScopeFor(actor.grants, `${RESOURCE}.${action}`);
}

/**
 * A stable, non-reversible label for a credential pair.
 *
 * Over the ACCESS KEY ID only — see the note above. Truncated because the whole
 * digest would be more precision than "are these two the same key" needs, and a
 * shorter string is one an operator can actually compare by eye.
 */
export function credentialFingerprint(credentials: DestinationCredentials): string {
  return createHash("sha256").update(credentials.accessKeyId).digest("base64url").slice(0, 12);
}

export interface DestinationInput {
  label: string;
  endpoint: string;
  region?: string;
  bucket: string;
  pathPrefix?: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export async function listExportDestinations(actor: DestinationActor) {
  requirePermission(actor, "list");
  return listDestinations(orgScope(actor, "list"), actor.organizationId);
}

/** One destination, or a 404 — never a 403, which would confirm it exists. */
export async function getExportDestination(
  id: string,
  actor: DestinationActor,
): Promise<SafeDestination> {
  requirePermission(actor, "view");
  const row = await findDestination(id, orgScope(actor, "view"), actor.organizationId);
  if (!row) throw new NotFoundError({ messageKey: "transfer.destination.not_found" });
  return row;
}

export async function createExportDestination(
  input: DestinationInput,
  actor: DestinationActor,
  lookup?: HostLookup,
): Promise<SafeDestination> {
  requirePermission(actor, "create");
  const endpoint = await assertDeliverableEndpoint(input.endpoint, lookup);
  const credentials = { accessKeyId: input.accessKeyId, secretAccessKey: input.secretAccessKey };

  try {
    return await createDestination({
      organizationId: actor.organizationId,
      kind: "S3",
      label: input.label,
      endpoint: endpoint.toString(),
      region: input.region ?? "auto",
      bucket: input.bucket,
      pathPrefix: input.pathPrefix ?? "",
      credentialsSealed: encryptSecret(JSON.stringify(credentials)),
      credentialsFingerprint: credentialFingerprint(credentials),
      createdById: actor.id,
    });
  } catch (error) {
    // Caught, never pre-read. A read-then-insert has a window between the two,
    // and two operators adding "Nightly archive" at the same moment both find
    // nothing and both proceed — the unique index is the only thing that can
    // actually decide, so it is what decides.
    throw asLabelConflict(error, input.label);
  }
}

/** A duplicate label, told as a 409 rather than as a 500 nobody can act on. */
function asLabelConflict(error: unknown, label: string): unknown {
  if (isUniqueViolation(error)) {
    return new ConflictError({
      messageKey: "transfer.destination.duplicate_label",
      params: { label },
    });
  }
  return error;
}

export interface DestinationPatch {
  label?: string;
  endpoint?: string;
  region?: string;
  bucket?: string;
  pathPrefix?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

/** What an edit changed, for the audit entry. Values, never the credential. */
export interface DestinationChange {
  field: string;
  from: string;
  to: string;
}

export async function updateExportDestination(
  id: string,
  patch: DestinationPatch,
  actor: DestinationActor,
  lookup?: HostLookup,
): Promise<{ destination: SafeDestination; changes: DestinationChange[] }> {
  requirePermission(actor, "edit");
  const scope = orgScope(actor, "edit");
  const before = await findDestination(id, scope, actor.organizationId);
  if (!before) throw new NotFoundError({ messageKey: "transfer.destination.not_found" });

  const data: Record<string, string> = {};
  const changes: DestinationChange[] = [];
  const note = (field: string, from: string, to: string) => {
    if (from !== to) changes.push({ field, from, to });
  };

  if (patch.label !== undefined) {
    data.label = patch.label;
    note("label", before.label, patch.label);
  }
  if (patch.endpoint !== undefined) {
    const endpoint = (await assertDeliverableEndpoint(patch.endpoint, lookup)).toString();
    data.endpoint = endpoint;
    note("endpoint", before.endpoint, endpoint);
  }
  if (patch.region !== undefined) {
    data.region = patch.region;
    note("region", before.region, patch.region);
  }
  if (patch.bucket !== undefined) {
    data.bucket = patch.bucket;
    note("bucket", before.bucket, patch.bucket);
  }
  if (patch.pathPrefix !== undefined) {
    data.pathPrefix = patch.pathPrefix;
    note("pathPrefix", before.pathPrefix, patch.pathPrefix);
  }

  // Both halves or neither. A credential is a PAIR, and accepting one of them
  // would leave a destination sealed with an id from today and a secret from
  // last year — which fails at two in the morning with an authentication error
  // nobody can explain.
  const half = (patch.accessKeyId === undefined) !== (patch.secretAccessKey === undefined);
  if (half) {
    throw new BadRequestError({ messageKey: "transfer.destination.credential_half" });
  }
  if (patch.accessKeyId !== undefined && patch.secretAccessKey !== undefined) {
    const credentials = {
      accessKeyId: patch.accessKeyId,
      secretAccessKey: patch.secretAccessKey,
    };
    data.credentialsSealed = encryptSecret(JSON.stringify(credentials));
    data.credentialsFingerprint = credentialFingerprint(credentials);
    // The FINGERPRINTS, never the values. An audit entry naming a credential
    // would put the thing this whole file protects into the one table designed
    // to be read by everybody who may read any of it.
    note("credentials", before.credentialsFingerprint, data.credentialsFingerprint);
  }

  let count: number;
  try {
    count = await updateDestination(id, scope, actor.organizationId, data);
  } catch (error) {
    throw asLabelConflict(error, patch.label ?? "");
  }
  if (count === 0) throw new NotFoundError({ messageKey: "transfer.destination.not_found" });
  return { destination: await getExportDestination(id, actor), changes };
}

export async function deleteExportDestination(id: string, actor: DestinationActor): Promise<void> {
  requirePermission(actor, "destroy");
  const scope = orgScope(actor, "destroy");
  const existing = await findDestination(id, scope, actor.organizationId);
  if (!existing) throw new NotFoundError({ messageKey: "transfer.destination.not_found" });

  // Refused rather than cascaded. `onDelete: Restrict` would raise a foreign-key
  // violation with no schedule named in it; this names the ones the operator may
  // delete, and counts the ones they may not see (#349).
  const holding = await schedulesHolding(id, { ...actor, grants: [...actor.grants], roleIds: [] });
  if (holding.total > 0) {
    throw new BadRequestError({
      messageKey: "transfer.destination.in_use",
      params: { count: String(holding.total) },
      details: { ...holding },
    });
  }
  await deleteDestination(id, scope, actor.organizationId);
}

/**
 * Open a destination for delivery — the only place a credential is decrypted.
 *
 * Called from the firing path, which runs in a worker with no actor. The
 * authority that reached it was checked when the schedule was written and is
 * re-checked at every firing against the SCHEDULE's creator; this function
 * decrypts and does not decide.
 */
export async function resolveDestinationForDelivery(id: string): Promise<ResolvedDestination> {
  const row = await findDestinationSecret(id);
  if (!row) throw new NotFoundError({ messageKey: "transfer.destination.not_found" });
  const credentials = JSON.parse(decryptSecret(row.credentialsSealed)) as DestinationCredentials;
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    endpoint: row.endpoint,
    region: row.region,
    bucket: row.bucket,
    pathPrefix: row.pathPrefix,
    credentials,
  };
}
