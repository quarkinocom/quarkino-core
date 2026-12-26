import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { FALLBACK_LOCALE } from "../../i18n/locales.js";
import { AppError, ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { ERROR_CODES } from "../../i18n/error-codes.js";
import { pageMeta } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { termsDocumentListContract } from "../../models/documents/terms.schemas.js";
import { listDateContext } from "../settings/report-settings.js";
import { DOCUMENT_BODY_MAX_LENGTH } from "./terms.constants.js";

/**
 * Documents a person accepts, and the record that they did (M80 T80.15).
 *
 * A document is a key. A version is its text per locale and the moment it
 * takes effect. The **current** version is the published one whose effective
 * date is the latest that has passed; a version published for next month is
 * not current until next month, and from that moment the one before it is not.
 * An acceptance is always of the current version, by the person themselves.
 *
 * A published version never changes. That is the whole value of the record:
 * "accepted version 3" means a text somebody can still produce.
 */

const LOCALE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/** The text of a version, per locale. */
export type DocumentBodies = Record<string, string>;

/**
 * A guarded route was called by somebody who has not accepted the current
 * version. 403, with the document and the version to accept: the client shows
 * that text and calls `POST /me/documents/{key}/accept`.
 */
export class AcceptanceRequiredError extends AppError {
  constructor(required: { key: string; version: number }, init: { messageKey: string }) {
    super(
      403,
      ERROR_CODES.FORBIDDEN,
      "This action needs you to accept a document first.",
      { key: required.key, version: required.version },
      init.messageKey,
    );
  }
}

/**
 * A first sign-in would create an account without the acceptance a document
 * required at registration asks for (#1377). 422, as a door answers a new
 * account it may not make for another reason (`account.email_required`): the
 * request lacks something it can carry. `details.documents` names each
 * document owed with the version to accept; the client shows them and sends
 * the same request again with `acceptedDocuments`.
 */
export class RegistrationAcceptanceRequiredError extends AppError {
  constructor(owed: readonly { key: string; version: number }[], init: { messageKey: string }) {
    super(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      "Accept the documents this instance asks a new account to accept.",
      {
        fields: { acceptedDocuments: init.messageKey },
        documents: owed.map(({ key, version }) => ({ key, version })),
      },
      init.messageKey,
    );
  }
}

function bodiesOf(value: Prisma.JsonValue): DocumentBodies {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const out: DocumentBodies = {};
  for (const [locale, text] of Object.entries(value)) {
    if (typeof text === "string") out[locale] = text;
  }
  return out;
}

function assertBodies(bodies: DocumentBodies): void {
  const fields: Record<string, string> = {};
  const locales = Object.keys(bodies);
  if (locales.length === 0) fields.bodies = "documents.body_required";
  for (const locale of locales) {
    const text = bodies[locale];
    if (!LOCALE.test(locale)) fields[`bodies.${locale}`] = "documents.locale_invalid";
    else if (typeof text !== "string" || text.trim() === "") {
      fields[`bodies.${locale}`] = "documents.body_required";
    } else if (text.length > DOCUMENT_BODY_MAX_LENGTH) {
      fields[`bodies.${locale}`] = "documents.body_too_long";
    }
  }
  if (Object.keys(fields).length > 0) {
    throw new ValidationError(fields, { messageKey: "documents.invalid_version" });
  }
}

type VersionRow = {
  id: string;
  version: number;
  bodies: Prisma.JsonValue;
  effectiveAt: Date | null;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function versionState(row: VersionRow, now: Date): "draft" | "scheduled" | "effective" {
  if (!row.publishedAt) return "draft";
  return row.effectiveAt && row.effectiveAt.getTime() <= now.getTime() ? "effective" : "scheduled";
}

function toVersionDto(row: VersionRow, currentId: string | null, now: Date) {
  return {
    // What an order's `agreedTerms.versionId` names, so the panel can open the
    // text an order was placed under (F-522).
    id: row.id,
    version: row.version,
    state: versionState(row, now),
    isCurrent: row.id === currentId,
    bodies: bodiesOf(row.bodies),
    effectiveAt: row.effectiveAt?.toISOString() ?? null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The version in force at `now`: published, effective, and the latest such. */
function currentOf<T extends VersionRow>(versions: readonly T[], now: Date): T | null {
  let current: T | null = null;
  for (const row of versions) {
    if (!row.publishedAt || !row.effectiveAt || row.effectiveAt.getTime() > now.getTime()) continue;
    if (
      current === null ||
      row.effectiveAt.getTime() > current.effectiveAt!.getTime() ||
      (row.effectiveAt.getTime() === current.effectiveAt!.getTime() &&
        row.version > current.version)
    ) {
      current = row;
    }
  }
  return current;
}

async function loadDocument(key: string) {
  const document = await prisma.termsDocument.findUnique({
    where: { key },
    include: { versions: { orderBy: { version: "desc" } } },
  });
  if (!document) throw new NotFoundError({ messageKey: "documents.not_found" });
  return document;
}

function toDocumentDto(
  document: Awaited<ReturnType<typeof loadDocument>>,
  now: Date,
  withVersions: boolean,
) {
  const current = currentOf(document.versions, now);
  return {
    key: document.key,
    title: document.title,
    isRequired: document.isRequired,
    requiredAtRegistration: document.requiredAtRegistration,
    currentVersion: current?.version ?? null,
    versionCount: document.versions.length,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    ...(withVersions
      ? { versions: document.versions.map((row) => toVersionDto(row, current?.id ?? null, now)) }
      : {}),
  };
}

// ── The panel ────────────────────────────────────────────────────────────────

export async function listDocumentsForAdmin(query: ListQueryInput, now: Date = new Date()) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = termsDocumentListContract.resolve(query, dateContext);
  const [rows, total] = await prisma.$transaction([
    prisma.termsDocument.findMany({
      where,
      orderBy,
      include: { versions: { orderBy: { version: "desc" } } },
      skip: page.skip,
      take: page.take,
    }),
    prisma.termsDocument.count({ where }),
  ]);
  return {
    documents: rows.map((row) => toDocumentDto(row, now, false)),
    ...pageMeta(total, page),
  };
}

export async function getDocumentForAdmin(key: string, now: Date = new Date()) {
  return toDocumentDto(await loadDocument(key), now, true);
}

/**
 * Make a document exist: the panel's create, and what a module calls to
 * declare one of its own (`src/modules/kernel/public/documents.ts`).
 */
export async function createDocument(input: {
  key: string;
  title: string;
  isRequired?: boolean;
  requiredAtRegistration?: boolean;
}) {
  // The insert decides, not a read before it: two creates of one key cannot both pass.
  const created = await prisma.termsDocument.createMany({
    data: [
      {
        key: input.key,
        title: input.title,
        isRequired: input.isRequired ?? true,
        requiredAtRegistration: input.requiredAtRegistration ?? false,
      },
    ],
    skipDuplicates: true,
  });
  if (created.count === 0) throw new ConflictError({ messageKey: "documents.key_taken" });
  return getDocumentForAdmin(input.key);
}

export async function updateDocumentForAdmin(
  key: string,
  patch: { title?: string; isRequired?: boolean; requiredAtRegistration?: boolean },
) {
  await loadDocument(key);
  await prisma.termsDocument.update({
    where: { key },
    data: {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.isRequired !== undefined ? { isRequired: patch.isRequired } : {}),
      ...(patch.requiredAtRegistration !== undefined
        ? { requiredAtRegistration: patch.requiredAtRegistration }
        : {}),
    },
  });
  return getDocumentForAdmin(key);
}

/** Add a draft version: the next number, editable until it is published. */
export async function addVersionForAdmin(
  key: string,
  input: { bodies: DocumentBodies; effectiveAt?: string | null },
) {
  assertBodies(input.bodies);
  const document = await loadDocument(key);
  const version = (document.versions[0]?.version ?? 0) + 1;
  // Two drafts added together both compute the same number; the unique index
  // lets one in, and the other is told rather than given a 500.
  const created = await prisma.termsDocumentVersion.createMany({
    data: [
      {
        documentId: document.id,
        version,
        bodies: input.bodies,
        effectiveAt: input.effectiveAt ? new Date(input.effectiveAt) : null,
      },
    ],
    skipDuplicates: true,
  });
  if (created.count === 0) throw new ConflictError({ messageKey: "documents.version_conflict" });
  return versionForAdmin(key, version);
}

async function versionForAdmin(key: string, version: number, now: Date = new Date()) {
  const document = await loadDocument(key);
  const row = document.versions.find((candidate) => candidate.version === version);
  if (!row) throw new NotFoundError({ messageKey: "documents.version_not_found" });
  return toVersionDto(row, currentOf(document.versions, now)?.id ?? null, now);
}

export async function updateVersionForAdmin(
  key: string,
  version: number,
  patch: { bodies?: DocumentBodies; effectiveAt?: string | null },
) {
  if (patch.bodies !== undefined) assertBodies(patch.bodies);
  const document = await loadDocument(key);
  const row = document.versions.find((candidate) => candidate.version === version);
  if (!row) throw new NotFoundError({ messageKey: "documents.version_not_found" });
  // Conditional on still being a draft: a publish that lands between the read
  // and this write must win, or a published text would have been edited.
  const updated = await prisma.termsDocumentVersion.updateMany({
    where: { id: row.id, publishedAt: null },
    data: {
      ...(patch.bodies !== undefined ? { bodies: patch.bodies } : {}),
      ...(patch.effectiveAt !== undefined
        ? { effectiveAt: patch.effectiveAt === null ? null : new Date(patch.effectiveAt) }
        : {}),
    },
  });
  if (updated.count === 0) throw new ConflictError({ messageKey: "documents.version_published" });
  return versionForAdmin(key, version);
}

/**
 * Publish a draft. From here its text and its date are fixed; with no date it
 * takes effect now.
 *
 * A date already past is taken, the day a first text was agreed on paper, say,
 * unless another version took effect after it (#349): this one would never be in
 * force, nobody would be asked, and publishing cannot be undone. The document's
 * row is held, so two publications are decided one after the other.
 */
export async function publishVersionForAdmin(key: string, version: number, now: Date = new Date()) {
  const document = await loadDocument(key);
  const row = document.versions.find((candidate) => candidate.version === version);
  if (!row) throw new NotFoundError({ messageKey: "documents.version_not_found" });
  assertBodies(bodiesOf(row.bodies));
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "terms_documents" WHERE "id" = ${document.id} FOR UPDATE`;
    const versions = await tx.termsDocumentVersion.findMany({ where: { documentId: document.id } });
    const draft = versions.find((candidate) => candidate.id === row.id);
    if (!draft || draft.publishedAt) {
      throw new ConflictError({ messageKey: "documents.version_published" });
    }
    const effectiveAt = draft.effectiveAt ?? now;
    const after = versions.map((candidate) =>
      candidate.id === draft.id ? { ...candidate, publishedAt: now, effectiveAt } : candidate,
    );
    const inForce = currentOf(after, now);
    if (effectiveAt.getTime() <= now.getTime() && inForce && inForce.id !== draft.id) {
      throw new ConflictError({
        messageKey: "documents.version_never_in_force",
        params: { version: inForce.version },
      });
    }
    // Still conditional: an edit of the draft does not take the document's row.
    const { count } = await tx.termsDocumentVersion.updateMany({
      where: { id: draft.id, publishedAt: null, updatedAt: draft.updatedAt },
      data: { publishedAt: now, effectiveAt },
    });
    if (count === 0) throw new ConflictError({ messageKey: "documents.version_conflict" });
  });
  return versionForAdmin(key, version, now);
}

// ── Everybody ────────────────────────────────────────────────────────────────

/** The current version of a document, in the reader's language where it has one. */
export async function getCurrentDocument(key: string, locale: string, now: Date = new Date()) {
  const document = await prisma.termsDocument.findUnique({
    where: { key },
    include: { versions: { where: { publishedAt: { not: null } } } },
  });
  const current = document ? currentOf(document.versions, now) : null;
  // One answer for "no such document" and "nothing published yet": a draft is
  // not something a visitor may learn exists.
  if (!document || !current) throw new NotFoundError({ messageKey: "documents.not_found" });

  const bodies = bodiesOf(current.bodies);
  const available = Object.keys(bodies).sort();
  const served =
    bodies[locale] !== undefined
      ? locale
      : bodies[FALLBACK_LOCALE] !== undefined
        ? FALLBACK_LOCALE
        : available[0]!;
  return {
    key: document.key,
    title: document.title,
    isRequired: document.isRequired,
    requiredAtRegistration: document.requiredAtRegistration,
    version: current.version,
    effectiveAt: current.effectiveAt!.toISOString(),
    locale: served,
    availableLocales: available,
    body: bodies[served]!,
  };
}

// ── The person ───────────────────────────────────────────────────────────────

/**
 * Each document that has a current version, and where this person stands on
 * it: the version in force, the one they last accepted, and whether anything
 * is owed.
 */
export async function listDocumentsForUser(userId: string, now: Date = new Date()) {
  const [documents, acceptances] = await Promise.all([
    prisma.termsDocument.findMany({
      orderBy: { key: "asc" },
      include: { versions: { where: { publishedAt: { not: null } } } },
    }),
    prisma.termsAcceptance.findMany({
      where: { userId },
      orderBy: { acceptedAt: "desc" },
      select: {
        documentId: true,
        versionId: true,
        acceptedAt: true,
        version: { select: { version: true } },
      },
    }),
  ]);

  const out = [];
  for (const document of documents) {
    const current = currentOf(document.versions, now);
    if (!current) continue;
    const mine = acceptances.filter((row) => row.documentId === document.id);
    const latest = mine[0] ?? null;
    const acceptedCurrent = mine.some((row) => row.versionId === current.id);
    out.push({
      key: document.key,
      title: document.title,
      isRequired: document.isRequired,
      currentVersion: current.version,
      effectiveAt: current.effectiveAt!.toISOString(),
      acceptedVersion: latest?.version.version ?? null,
      acceptedAt: latest?.acceptedAt.toISOString() ?? null,
      accepted: acceptedCurrent,
      acceptanceRequired: document.isRequired && !acceptedCurrent,
    });
  }
  return { documents: out };
}

/**
 * Record that this person accepts `version` of a document.
 *
 * Only the current version can be accepted: an acceptance of a text that is
 * no longer in force, or not yet, proves nothing anybody needs proved. Saying
 * it twice is saying it once.
 */
export async function acceptDocument(
  userId: string,
  key: string,
  version: number,
  meta: { ipAddress?: string | null; deviceId?: string | null },
  now: Date = new Date(),
) {
  const document = await prisma.termsDocument.findUnique({
    where: { key },
    include: { versions: { where: { publishedAt: { not: null } } } },
  });
  const current = document ? currentOf(document.versions, now) : null;
  if (!document || !current) throw new NotFoundError({ messageKey: "documents.not_found" });
  if (current.version !== version) {
    throw new ConflictError({
      messageKey: "documents.version_not_current",
      params: { version: current.version },
    });
  }

  await prisma.termsAcceptance.createMany({
    data: [
      {
        userId,
        documentId: document.id,
        versionId: current.id,
        acceptedAt: now,
        ipAddress: meta.ipAddress ?? null,
        deviceId: meta.deviceId ?? null,
      },
    ],
    skipDuplicates: true,
  });
  const acceptance = await prisma.termsAcceptance.findUniqueOrThrow({
    where: { userId_versionId: { userId, versionId: current.id } },
  });
  return {
    key: document.key,
    version: current.version,
    acceptedAt: acceptance.acceptedAt.toISOString(),
  };
}

/**
 * What stands between this person and a route guarded by `key`: the version
 * they must accept, or null when nothing does.
 *
 * Null for a document that does not exist, has nothing in force, or is not
 * required: a guard naming a document nobody has written yet lets people
 * through, and the operator switches it on by publishing.
 */
export async function acceptanceOwed(
  userId: string,
  key: string,
  now: Date = new Date(),
): Promise<{ key: string; version: number } | null> {
  const document = await prisma.termsDocument.findUnique({
    where: { key },
    include: { versions: { where: { publishedAt: { not: null } } } },
  });
  if (!document || !document.isRequired) return null;
  const current = currentOf(document.versions, now);
  if (!current) return null;
  const accepted = await prisma.termsAcceptance.findUnique({
    where: { userId_versionId: { userId, versionId: current.id } },
    select: { id: true },
  });
  return accepted ? null : { key: document.key, version: current.version };
}

// ── A new account ────────────────────────────────────────────────────────────

declare const ASKED: unique symbol;

/**
 * The acceptances a new account is created with, and the proof that the
 * documents required at registration were asked about (#1377).
 *
 * Only {@link acceptancesForRegistration} makes one, and every repository
 * function that creates an account at a sign-in door takes one, required: a
 * door that skips the question does not compile. The rows are written in the
 * transaction that creates the user, so there is never an account without the
 * acceptances it was made on, nor an acceptance of an account that lost its
 * race.
 */
export interface RegistrationAcceptances {
  readonly [ASKED]: true;
  readonly rows: readonly { documentId: string; versionId: string }[];
  readonly acceptedAt: Date;
  readonly ipAddress: string | null;
  readonly deviceId: string | null;
}

/** What a sign-in body says the person accepts: a document's key and the version they read. */
export interface AcceptedDocument {
  key: string;
  version: number;
}

/**
 * The documents a new account must accept, each with its current version:
 * required at registration and with a version in force. A document with no
 * version in force asks nothing, as the guard asks nothing of it.
 */
export async function documentsAtRegistration(now: Date = new Date()) {
  const documents = await prisma.termsDocument.findMany({
    where: { requiredAtRegistration: true },
    orderBy: { key: "asc" },
    include: { versions: { where: { publishedAt: { not: null } } } },
  });
  const out: { key: string; title: string; version: number }[] = [];
  for (const document of documents) {
    const current = currentOf(document.versions, now);
    if (current) out.push({ key: document.key, title: document.title, version: current.version });
  }
  return out;
}

/**
 * Ask what a new account owes, from what its first sign-in says it accepts
 * (#1377).
 *
 * Refuses with {@link RegistrationAcceptanceRequiredError}, naming every
 * document owed, when a document required at registration is missing or named
 * at a version that is not its current one: a version no longer in force, or
 * not yet, proves nothing anybody needs proved. Otherwise answers the rows to
 * write with the user: one for each named document, required or not, whose
 * named version is current. A name that matches no document or no current
 * version is not written and refuses nothing unless it was owed.
 *
 * Called only where a door is about to CREATE an account. An existing account
 * is never refused at sign-in for a document; the guard is what asks.
 */
export async function acceptancesForRegistration(
  accepted: readonly AcceptedDocument[] | undefined,
  meta: { ipAddress?: string | null; deviceId?: string | null },
  now: Date = new Date(),
): Promise<RegistrationAcceptances> {
  const named = accepted ?? [];
  const documents = await prisma.termsDocument.findMany({
    where: {
      OR: [
        { requiredAtRegistration: true },
        ...(named.length > 0 ? [{ key: { in: named.map((row) => row.key) } }] : []),
      ],
    },
    orderBy: { key: "asc" },
    include: { versions: { where: { publishedAt: { not: null } } } },
  });

  const owed: { key: string; version: number }[] = [];
  const rows: { documentId: string; versionId: string }[] = [];
  for (const document of documents) {
    const current = currentOf(document.versions, now);
    if (!current) continue;
    const accepts = named.some(
      (row) => row.key === document.key && row.version === current.version,
    );
    if (accepts) rows.push({ documentId: document.id, versionId: current.id });
    else if (document.requiredAtRegistration) {
      owed.push({ key: document.key, version: current.version });
    }
  }
  if (owed.length > 0) {
    throw new RegistrationAcceptanceRequiredError(owed, {
      messageKey: "documents.acceptance_required_at_registration",
    });
  }
  return {
    rows,
    acceptedAt: now,
    ipAddress: meta.ipAddress ?? null,
    deviceId: meta.deviceId ?? null,
  } as unknown as RegistrationAcceptances;
}

/** Write a new account's acceptances, inside the transaction that creates it. */
export async function writeRegistrationAcceptances(
  tx: Prisma.TransactionClient,
  userId: string,
  acceptances: RegistrationAcceptances,
): Promise<void> {
  if (acceptances.rows.length === 0) return;
  await tx.termsAcceptance.createMany({
    data: acceptances.rows.map((row) => ({
      userId,
      documentId: row.documentId,
      versionId: row.versionId,
      acceptedAt: acceptances.acceptedAt,
      ipAddress: acceptances.ipAddress,
      deviceId: acceptances.deviceId,
    })),
    skipDuplicates: true,
  });
}

// ── A checkout agrees to a document (F-522) ──────────────────────────────────

/** The current version of a document, as an order and an acceptance name it. */
export interface CurrentTermsVersion {
  documentId: string;
  versionId: string;
  key: string;
  version: number;
  effectiveAt: Date;
}

/**
 * The version of `key` in force now, or null when the document does not exist
 * or has nothing published and effective. The same rule as everywhere else in
 * this file, so an order cannot record a version a reader would not be shown.
 */
export async function currentVersionOf(
  key: string,
  now: Date = new Date(),
): Promise<CurrentTermsVersion | null> {
  const document = await prisma.termsDocument.findUnique({
    where: { key },
    include: { versions: { where: { publishedAt: { not: null } } } },
  });
  const current = document ? currentOf(document.versions, now) : null;
  if (!document || !current) return null;
  return {
    documentId: document.id,
    versionId: current.id,
    key: document.key,
    version: current.version,
    effectiveAt: current.effectiveAt!,
  };
}

/**
 * Write a person's acceptance of a version inside the caller's transaction, so
 * it stands or falls with the act that needed it (a checkout). Saying it twice
 * is saying it once.
 */
export async function recordAcceptanceIn(
  tx: Prisma.TransactionClient,
  userId: string,
  accepted: Pick<CurrentTermsVersion, "documentId" | "versionId">,
  meta: { ipAddress?: string | null; deviceId?: string | null },
  now: Date = new Date(),
): Promise<void> {
  await tx.termsAcceptance.createMany({
    data: [
      {
        userId,
        documentId: accepted.documentId,
        versionId: accepted.versionId,
        acceptedAt: now,
        ipAddress: meta.ipAddress ?? null,
        deviceId: meta.deviceId ?? null,
      },
    ],
    skipDuplicates: true,
  });
}
