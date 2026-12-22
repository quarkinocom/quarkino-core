import { prisma } from "../../database/prisma.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { whereForOrg } from "../authz/scope.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import type { GlossaryHint } from "../automation/providers/types.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { getEnabledLocales } from "../i18n/locale-settings.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";

/**
 * The glossary (M61 T61.2, #452): terms that must survive machine translation
 * intact — brands, materials, model designations — and terms with a FIXED
 * target per locale.
 *
 * ## Two mechanisms, one verification
 *
 * An adapter that declares its vendor's own glossary feature receives
 * {@link GlossaryHint}s; every other adapter gets text with the terms already
 * replaced by placeholder tokens, restored after the call. Both paths end at
 * the same check on the RETURNED text (AC 1): a vendor that ignored its own
 * glossary feature, or mangled a token, produces a per-field
 * `glossary_violation` — recorded and surfaced, never silently accepted
 * (AC 3).
 *
 * ## Matching rules
 *
 * Case-sensitive and literal (a brand's casing is part of the brand), with
 * letter/digit boundaries so `Quark` never fires inside `Quarks`, longest
 * match first so `Quarkino` beats `Quark` at the same position (AC 7), and
 * every term regex-escaped so `C++ (v2)` is a term and not a pattern (AC 8).
 *
 * ## The revision counter (AC 5)
 *
 * Every write here — create, update, delete, import — increments the owning
 * organisation's `glossaryRevision` in the same transaction. T61.1's memory
 * stamps each unit with the revision it was approved under and its lookup
 * refuses older units, so a glossary change invalidates the memory instead of
 * being silently outvoted by it.
 */

/** The placeholder alphabet: `⟦n⟧`. Symbols and digits survive translation. */
const token = (index: number): string => `⟦${index}⟧`;
const TOKEN_RESIDUE = /⟦\d+⟧/u;

export interface CompiledGlossary {
  /** Sorted longest-first — the order that makes the alternation honest. */
  entries: { term: string; targets: Readonly<Record<string, string>> }[];
  /** One alternation over every term, or null for an empty glossary. */
  pattern: RegExp | null;
  indexByTerm: Map<string, number>;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function compileGlossary(
  rows: readonly { term: string; targets: unknown }[],
): CompiledGlossary {
  const entries = rows
    .map((row) => ({
      term: row.term,
      targets: (row.targets && typeof row.targets === "object" ? row.targets : {}) as Readonly<
        Record<string, string>
      >,
    }))
    .filter((entry) => entry.term.length > 0)
    // Longest first (AC 7). Ties broken lexicographically so compilation is
    // deterministic under any input order.
    .sort((a, b) => b.term.length - a.term.length || a.term.localeCompare(b.term));

  if (entries.length === 0) return { entries, pattern: null, indexByTerm: new Map() };
  const alternation = entries.map((entry) => escapeRegExp(entry.term)).join("|");
  return {
    entries,
    // Boundaries are "not a letter or digit", not `\b` — `\b` is ASCII-minded
    // and a Persian brand next to Persian text would never match under it the
    // way a Latin one does next to Latin.
    pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternation})(?![\\p{L}\\p{N}])`, "gu"),
    indexByTerm: new Map(entries.map((entry, index) => [entry.term, index])),
  };
}

/** What must appear in the OUTPUT for this term and locale: the fixed target, or the term itself. */
function expectedFor(entry: CompiledGlossary["entries"][number], targetLocale: string): string {
  return entry.targets[targetLocale] ?? entry.term;
}

/** The glossary terms present in `text`, mapped to what the output must contain. */
export function termsIn(
  text: string,
  glossary: CompiledGlossary,
  targetLocale: string,
): Map<string, string> {
  const found = new Map<string, string>();
  if (!glossary.pattern) return found;
  for (const match of text.matchAll(glossary.pattern)) {
    const index = glossary.indexByTerm.get(match[0]);
    if (index !== undefined) {
      found.set(match[0], expectedFor(glossary.entries[index]!, targetLocale));
    }
  }
  return found;
}

export interface ProtectedText {
  text: string;
  /** term → what the restored output must carry. Empty = nothing matched. */
  applied: Map<string, string>;
}

/**
 * Replace every matched term with its placeholder token (AC 2's first half).
 *
 * The token index is the term's position in the compiled glossary, so every
 * item in a batch speaks the same token language and a provider that MOVES a
 * protected term between sentences still restores correctly.
 */
export function protectText(
  text: string,
  glossary: CompiledGlossary,
  targetLocale: string,
): ProtectedText {
  const applied = new Map<string, string>();
  if (!glossary.pattern) return { text, applied };
  const replaced = text.replace(glossary.pattern, (match) => {
    const index = glossary.indexByTerm.get(match);
    if (index === undefined) return match;
    applied.set(match, expectedFor(glossary.entries[index]!, targetLocale));
    return token(index);
  });
  return { text: replaced, applied };
}

export interface RestoredText {
  text: string;
  /** Terms whose protection did not survive the provider — AC 3's evidence. */
  violations: string[];
}

/**
 * Put the protected terms back (AC 2's second half), exactly.
 *
 * Global replacement per token, so a term the provider DUPLICATED restores in
 * every position and one it MOVED restores where it landed. A token that was
 * sent and never came back is a violation — the provider dropped or mangled
 * it, and restoring nothing silently would be accepting a translation that
 * lost a brand. Any unexpected token residue left afterwards is a violation
 * too, rather than garbage shipped in a sister.
 */
export function restoreText(
  text: string,
  glossary: CompiledGlossary,
  targetLocale: string,
  applied: ReadonlyMap<string, string>,
): RestoredText {
  let restored = text;
  const violations: string[] = [];
  for (const term of applied.keys()) {
    const index = glossary.indexByTerm.get(term);
    if (index === undefined) continue;
    const mark = token(index);
    if (!restored.includes(mark)) {
      violations.push(term);
      continue;
    }
    restored = restored.split(mark).join(expectedFor(glossary.entries[index]!, targetLocale));
  }
  if (TOKEN_RESIDUE.test(restored)) {
    violations.push("(token residue)");
  }
  return { text: restored, violations };
}

/**
 * The check for a provider that applied the glossary ITSELF (AC 1): every
 * expected surface string must be present in what came back. This is the
 * whole reason `supportsGlossary` does not exempt an adapter from anything —
 * a vendor that ignores its own glossary hint is the case the AC names.
 */
export function verifyText(text: string, applied: ReadonlyMap<string, string>): string[] {
  const violations: string[] = [];
  for (const [term, expected] of applied) {
    if (!text.includes(expected)) violations.push(term);
  }
  return violations;
}

/** The hints an adapter with its own glossary feature receives — matched terms only. */
export function hintsFor(applied: ReadonlyMap<string, string>): GlossaryHint[] {
  return [...applied].map(([term, expected]) => ({
    term,
    ...(expected === term ? {} : { target: expected }),
  }));
}

// --- loading ---------------------------------------------------------------

export async function compiledGlossaryFor(organizationId: string): Promise<CompiledGlossary> {
  const rows = await prisma.glossaryTerm.findMany({
    // "own_org" always: a glossary is a tenant's brand vocabulary (AC 6), and
    // there is no cross-organisation read of it.
    where: whereForOrg("own_org", organizationId),
    select: { term: true, targets: true },
  });
  return compileGlossary(rows);
}

/** The organisation's current glossary revision — what memory units are stamped with and judged against. */
export async function glossaryRevisionOf(organizationId: string): Promise<number> {
  const row = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { glossaryRevision: true },
  });
  return row?.glossaryRevision ?? 0;
}

// --- admin CRUD (every write bumps the revision — AC 5) --------------------

const MAX_TERM_LENGTH = 200;
const MAX_IMPORT_ROWS = 500;

function normalisedTargets(targets: Readonly<Record<string, string>> | undefined) {
  const out: Record<string, string> = {};
  for (const [locale, target] of Object.entries(targets ?? {})) {
    if (typeof target === "string" && target.trim() !== "") out[locale] = target.trim();
  }
  return out;
}

function validTerm(term: string): string {
  const trimmed = term.trim();
  if (!trimmed || trimmed.length > MAX_TERM_LENGTH) {
    throw new BadRequestError({ messageKey: "glossary.term_invalid" });
  }
  return trimmed;
}

/**
 * Are these targets the same set of translations? (#985)
 *
 * Key-order-insensitive, because the column is `jsonb` and Postgres normalises
 * key order on write — comparing serialised forms in insertion order would
 * report a difference every time a caller happened to type the locales in
 * another sequence, and a false difference here costs the tenant their whole
 * translation memory.
 */
function sameTargets(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => b[key] === a[key]);
}

const bumpRevision = (organizationId: string) =>
  prisma.organization.update({
    where: { id: organizationId },
    data: { glossaryRevision: { increment: 1 } },
    select: { glossaryRevision: true },
  });

/**
 * F-320: a target's language is one of the instance's enabled locales.
 *
 * It was checked by the length of its code only, so "farsi" was stored and
 * never matched anything, and every such write still advanced the revision and
 * cost the organisation its whole memory. The field is named the way the
 * request spells it, so a panel can put the message beside the right input.
 */
async function assertTargetLocales(
  targets: Readonly<Record<string, string>> | undefined,
  fieldPrefix = "targets",
): Promise<void> {
  const keys = Object.keys(targets ?? {});
  if (keys.length === 0) return;
  const enabled = new Set(await getEnabledLocales());
  const fields: Record<string, string> = {};
  for (const key of keys) {
    if (!enabled.has(key)) fields[`${fieldPrefix}.${key}`] = "glossary.target_locale_not_enabled";
  }
  if (Object.keys(fields).length > 0) {
    throw new ValidationError(fields, {
      messageKey: "glossary.target_locale_not_enabled",
      params: { locales: [...enabled].join(", ") },
      fieldParams: Object.fromEntries(
        Object.keys(fields).map((field) => [field, { locales: [...enabled].join(", ") }]),
      ),
    });
  }
}

/**
 * F-319: every write is an audit row, and the row shows what the write cost.
 *
 * The revision is what invalidates the organisation's entire translation
 * memory, so the row carries the revision before and after and how many
 * approved units are no longer served because of it. `revision` is what
 * `bumpRevision` returned inside the write's own transaction.
 */
async function auditWrite(args: {
  action:
    | typeof AuditAction.GlossaryTermCreate
    | typeof AuditAction.GlossaryTermUpdate
    | typeof AuditAction.GlossaryTermDelete
    | typeof AuditAction.GlossaryTermImport;
  actorId: string | null | undefined;
  organizationId: string;
  targetId: string;
  revision: number;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const memoryUnitsStale = await prisma.translationUnit.count({
    where: {
      ...whereForOrg("own_org", args.organizationId),
      glossaryRevision: { lt: args.revision },
    },
  });
  await recordAudit({
    actorId: args.actorId ?? null,
    action: args.action,
    targetType: AuditTargetType.GlossaryTerm,
    targetId: args.targetId,
    organizationId: args.organizationId,
    metadata: {
      glossaryRevisionFrom: args.revision - 1,
      glossaryRevisionTo: args.revision,
      memoryUnitsStale,
      ...(args.metadata ?? {}),
    },
  });
}

export interface GlossaryTermDTO {
  id: string;
  term: string;
  targets: Record<string, string>;
  updatedAt: string;
}

function toDTO(row: {
  id: string;
  term: string;
  targets: unknown;
  updatedAt: Date;
}): GlossaryTermDTO {
  return {
    id: row.id,
    term: row.term,
    targets: (row.targets && typeof row.targets === "object" ? row.targets : {}) as Record<
      string,
      string
    >,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listGlossaryTerms(
  query: PageRequest & { organizationId?: string },
): Promise<{ terms: GlossaryTermDTO[]; total: number; page: number; pageSize: number }> {
  const organizationId = query.organizationId ?? ROOT_ORGANIZATION_ID;
  const resolved = resolvePage(query);
  const where = whereForOrg("own_org", organizationId);
  const [rows, total] = await Promise.all([
    // A dictionary reads alphabetically or not at all.
    prisma.glossaryTerm.findMany({
      where,
      orderBy: [{ term: "asc" }, { id: "asc" }],
      skip: resolved.skip,
      take: resolved.take,
    }),
    prisma.glossaryTerm.count({ where }),
  ]);
  return { terms: rows.map(toDTO), ...pageMeta(total, resolved) };
}

export async function createGlossaryTerm(input: {
  organizationId?: string;
  actorId?: string | null;
  term: string;
  targets?: Record<string, string>;
}): Promise<GlossaryTermDTO> {
  const organizationId = input.organizationId ?? ROOT_ORGANIZATION_ID;
  await assertTargetLocales(input.targets);
  try {
    const [row, org] = await prisma.$transaction([
      prisma.glossaryTerm.create({
        data: {
          organizationId,
          term: validTerm(input.term),
          targets: normalisedTargets(input.targets),
        },
      }),
      bumpRevision(organizationId),
    ]);
    await auditWrite({
      action: AuditAction.GlossaryTermCreate,
      actorId: input.actorId,
      organizationId,
      targetId: row.id,
      revision: org.glossaryRevision,
      metadata: { term: row.term },
    });
    return toDTO(row);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "glossary.term_exists" });
    }
    throw error;
  }
}

export async function updateGlossaryTerm(
  id: string,
  input: { term?: string; targets?: Record<string, string> },
  organizationId: string = ROOT_ORGANIZATION_ID,
  actorId?: string | null,
): Promise<GlossaryTermDTO> {
  const existing = await prisma.glossaryTerm.findFirst({
    where: { id, ...whereForOrg("own_org", organizationId) },
  });
  // Another organisation's term answers exactly as a made-up id does.
  if (!existing) throw new NotFoundError({ messageKey: "glossary.not_found" });
  await assertTargetLocales(input.targets);

  // 🔴 What this write would make the row, compared with what it already is
  // (#985).
  //
  // The revision is not a modification counter — it is what invalidates the
  // organisation's ENTIRE translation memory. `TranslationUnit.glossaryRevision`
  // is compared against it, and a unit approved under an older one is stale and
  // is not served. So advancing it costs every approved translation this tenant
  // has ever paid a human to check.
  //
  // `PATCH {}` used to advance it: the update wrote nothing and the bump ran
  // anyway, so a caller retrying a partial form — or a panel saving an
  // untouched dialog — discarded the memory and answered 200. A PATCH whose
  // values EQUAL the stored ones is the same event with a different spelling
  // and gets the same answer, because what the revision means is "the compiled
  // glossary changed", and it did not.
  const nextTerm = input.term !== undefined ? validTerm(input.term) : existing.term;
  const nextTargets =
    input.targets !== undefined
      ? normalisedTargets(input.targets)
      : (existing.targets as Record<string, string>);
  const changed =
    nextTerm !== existing.term ||
    !sameTargets(nextTargets, existing.targets as Record<string, string>);

  // A no-op is a no-op, not a 400 (AC5). Retrying a partial form is the
  // ordinary thing a client does, and refusing it would make the endpoint
  // harder to use to protect a counter.
  if (!changed) return toDTO(existing);

  try {
    const [row, org] = await prisma.$transaction([
      prisma.glossaryTerm.update({
        where: { id },
        data: { term: nextTerm, targets: nextTargets },
      }),
      bumpRevision(organizationId),
    ]);
    await auditWrite({
      action: AuditAction.GlossaryTermUpdate,
      actorId,
      organizationId,
      targetId: row.id,
      revision: org.glossaryRevision,
      metadata: { term: row.term },
    });
    return toDTO(row);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "glossary.term_exists" });
    }
    throw error;
  }
}

export async function deleteGlossaryTerm(
  id: string,
  organizationId: string = ROOT_ORGANIZATION_ID,
  actorId?: string | null,
): Promise<void> {
  const existing = await prisma.glossaryTerm.findFirst({
    where: { id, ...whereForOrg("own_org", organizationId) },
  });
  if (!existing) throw new NotFoundError({ messageKey: "glossary.not_found" });
  // A delete IS a glossary change: units approved while the term stood must
  // not keep serving as if it still did — the counter is why max(updatedAt)
  // could never be the revision.
  const [, org] = await prisma.$transaction([
    prisma.glossaryTerm.delete({ where: { id } }),
    bumpRevision(organizationId),
  ]);
  await auditWrite({
    action: AuditAction.GlossaryTermDelete,
    actorId,
    organizationId,
    targetId: id,
    revision: org.glossaryRevision,
    metadata: { term: existing.term },
  });
}

/**
 * Import rows (the file's parsed content), upserting by term.
 *
 * ONE revision bump for the whole import: the invalidation cost of a glossary
 * change is per change somebody made, not per row a file happened to contain.
 * Bounded: an unbounded import is an unbounded transaction.
 */
export async function importGlossaryTerms(input: {
  organizationId?: string;
  actorId?: string | null;
  rows: readonly { term: string; targets?: Record<string, string> }[];
}): Promise<{ created: number; updated: number }> {
  const organizationId = input.organizationId ?? ROOT_ORGANIZATION_ID;
  if (input.rows.length === 0) return { created: 0, updated: 0 };
  if (input.rows.length > MAX_IMPORT_ROWS) {
    throw new BadRequestError({ messageKey: "glossary.import_too_large" });
  }

  for (const [index, row] of input.rows.entries()) {
    await assertTargetLocales(row.targets, `rows.${index}.targets`);
  }

  // Last row wins within one file, so a duplicated term is not a coin toss.
  const byTerm = new Map<string, Record<string, string>>();
  for (const row of input.rows) {
    byTerm.set(validTerm(row.term), normalisedTargets(row.targets));
  }

  const existing = await prisma.glossaryTerm.findMany({
    where: { ...whereForOrg("own_org", organizationId), term: { in: [...byTerm.keys()] } },
    select: { term: true, targets: true },
  });
  const known = new Map(existing.map((row) => [row.term, row.targets as Record<string, string>]));

  // The same rule as the single-term update, for the same reason (#985's
  // sweep). Re-uploading a file unchanged is what an operator does after a
  // failed import or a browser refresh, and it must not cost them the memory.
  // `targets` is now selected so this can be answered; the row count alone
  // cannot tell a re-upload from a change.
  const anythingDiffers = [...byTerm].some(([term, targets]) => {
    const stored = known.get(term);
    return stored === undefined || !sameTargets(targets, stored);
  });
  if (!anythingDiffers) return { created: 0, updated: 0 };

  const results = await prisma.$transaction([
    ...[...byTerm].map(([term, targets]) =>
      prisma.glossaryTerm.upsert({
        where: { organizationId_term: { organizationId, term } },
        create: { organizationId, term, targets },
        update: { targets },
      }),
    ),
    bumpRevision(organizationId),
  ]);
  const org = results[results.length - 1] as { glossaryRevision: number };
  await auditWrite({
    action: AuditAction.GlossaryTermImport,
    actorId: input.actorId,
    organizationId,
    targetId: organizationId,
    revision: org.glossaryRevision,
    metadata: { rows: byTerm.size, created: byTerm.size - known.size, updated: known.size },
  });
  return { created: byTerm.size - known.size, updated: known.size };
}
