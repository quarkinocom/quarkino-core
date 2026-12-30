import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../audit/audit.service.js";
import type { CapabilitySet } from "../authz/capabilities.js";
import { pageMeta } from "../../utils/pagination.js";
import { redirectListContract } from "../../models/seo/redirect.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { normalisePath } from "./url-path.js";
import {
  hostOf,
  parseAllowedHosts,
  RedirectTargetError,
  REDIRECT_ALLOWED_HOSTS_KEY,
  validateRedirectTarget,
  type RedirectTargetKind,
  type RedirectTargetVerdict,
} from "./redirect-target.js";
import { getNotFoundPath } from "./not-found.service.js";
import { resolveAdminActors } from "../actor/actor.js";
import { bustRedirects } from "../../lib/cache/redirect-cache.js";
import { MAX_CHAIN_DEPTH } from "./redirect-resolver.js";
import { addressSubjectOf, nameAddressSubjects } from "./address-rules.js";
import {
  assertExactRedirectSource,
  assertRedirectPatternRule,
  MAX_PATTERN_RULES,
  RedirectPatternError,
  type RedirectMatchKind,
} from "./redirect-pattern.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Redirects (M47 T47.1b).
 *
 * A URL is a promise. This is the table that keeps it when a page moves — and,
 * because a redirect decides where somebody is SENT, it is also the most
 * abusable surface in this milestone. Two rules therefore run through every
 * write here and neither has an exception:
 *
 *   1. **The target is validated by `validateRedirectTarget`, always.** Not by
 *      the route, not by the controller — here, where every path meets. The
 *      automatic redirects T47.1c creates go through the same function as an
 *      operator's manual one, because a generated redirect is not a privileged
 *      kind (T47.1c AC8).
 *   2. **The source is normalised by `normalisePath`,** the same normalisation
 *      the not-found collector keys on. That agreement is what makes "turn this
 *      collected 404 into a redirect" work at all.
 *   3. **A pattern rule is validated by `assertRedirectPatternRule`, always**
 *      (M65 T65.1) — the same function the importer calls, because a second
 *      copy of "is this pattern safe" would be a second answer, and the two
 *      would disagree the first time either changed.
 *
 * ## The status code
 *
 * 301 or 302, and the difference is worth stating for whoever reads the panel:
 * a 301 says "this moved permanently", is cached by browsers and search
 * engines, and passes ranking to the new URL — which is what a slug change
 * wants, and which is very hard to take back once it has been cached. A 302
 * says "temporarily", is not cached, and keeps the ranking on the old URL. The
 * database holds a CHECK constraint on the pair, because an out-of-band write
 * inventing a 307 would change the request method on every hit.
 */

export interface RedirectActor {
  id: string;
  capabilities: CapabilitySet;
}

export type RedirectProvenance = "MANUAL" | "AUTOMATIC";

export interface RedirectInput {
  sourcePath: string;
  target: string;
  statusCode?: number;
  enabled?: boolean;
  note?: string | null;
  /** `exact` (the default, and every row that existed before M65) or `pattern`. */
  matchKind?: RedirectMatchKind;
  /** Evaluation order among pattern rules; lower first. Ignored for an exact rule. */
  sortOrder?: number;
}

/** The only status codes a redirect may carry. */
export const ALLOWED_STATUS_CODES: readonly number[] = [301, 302];

/**
 * The hosts an external target may point at.
 *
 * The instance's own host is always included, so an operator writing the
 * absolute form of a same-origin URL is not refused for being thorough. The
 * rest come from a SETTING, which is deliberately not part of the `links`
 * permission: extending the allow-list is the actual open-redirect lever, and
 * it belongs with `settings:manage` rather than with the person who edits
 * pages.
 */
export async function allowedRedirectHosts(publicWebUrl: string): Promise<string[]> {
  const row = await resolveSettingValue(REDIRECT_ALLOWED_HOSTS_KEY);
  const configured = parseAllowedHosts(row);
  const own = hostOf(publicWebUrl);
  return own ? [own, ...configured] : configured;
}

/**
 * Validate a target, turning the validator's refusal into the API's shape.
 *
 * The reason travels as the message key, so an operator is told WHICH rule they
 * broke rather than "invalid" — the difference between a fixable input and a
 * support ticket.
 */
async function checkTarget(target: string, publicWebUrl: string): Promise<RedirectTargetVerdict> {
  try {
    return validateRedirectTarget(target, await allowedRedirectHosts(publicWebUrl));
  } catch (error) {
    if (error instanceof RedirectTargetError) {
      throw new ValidationError({ target: error.reason });
    }
    throw error;
  }
}

/** Normalise the source, refusing input that is not a path at all. */
function checkSource(raw: string): string {
  const path = normalisePath(raw);
  if (!path) throw new ValidationError({ sourcePath: "redirect.source_not_a_path" });
  return path;
}

function checkStatusCode(code: number | undefined): number {
  const status = code ?? 301;
  if (!ALLOWED_STATUS_CODES.includes(status)) {
    throw new ValidationError({ statusCode: "redirect.status_code_not_allowed" });
  }
  return status;
}

/**
 * Everything the matching mode decides, in one place (M65 T65.1).
 *
 * The refusals arrive from `redirect-pattern.ts` as one error type carrying the
 * rule that was broken and the field to fix. Only ONE of them becomes a 409:
 * a rule that maps its own output back onto its own input is the same family as
 * `redirect.would_loop` — a routing decision that cannot be satisfied — while
 * the rest are input an operator can correct in the field named.
 */
async function checkMatchKind(
  matchKind: RedirectMatchKind,
  sourcePath: string,
  verdict: Pick<RedirectTargetVerdict, "target" | "kind">,
  excludeId?: string,
): Promise<void> {
  try {
    if (matchKind === "pattern") {
      assertRedirectPatternRule(sourcePath, verdict.target, verdict.kind);
    } else {
      assertExactRedirectSource(sourcePath);
    }
  } catch (error) {
    if (error instanceof RedirectPatternError) {
      if (error.reason === "redirect.pattern_self_match") {
        throw new ConflictError({ messageKey: error.reason });
      }
      throw new ValidationError({ [error.column]: error.reason });
    }
    throw error;
  }

  if (matchKind === "pattern") await checkPatternCapacity(excludeId);
}

/**
 * How many pattern rules there may be, enforced where they are written.
 *
 * The pattern pass is an ordered scan on the 404 path, so the rule count IS its
 * cost. The resolver takes the same number of rows regardless, so exceeding
 * this by some route that does not come through here makes the newest rules
 * unreachable rather than making the site slow — refusing the write is what
 * turns that from a silent failure into a message.
 */
async function checkPatternCapacity(excludeId?: string): Promise<void> {
  const existing = await prisma.redirect.count({
    where: { matchKind: "pattern", ...(excludeId ? { id: { not: excludeId } } : {}) },
  });
  if (existing >= MAX_PATTERN_RULES) {
    throw new ValidationError({ matchKind: "redirect.pattern_limit_reached" });
  }
}

/**
 * Refuse a write that would close a ring (T47.1d AC1).
 *
 * The self-loop is the easy half and is checked by the caller. This is the
 * hard half: A→B and B→C are each perfectly legal, and adding C→A closes a
 * ring that no single write created. So every write walks FORWARD from its
 * proposed target and refuses if it arrives back at its own source.
 *
 * The walk is bounded by the same depth resolution uses. It has to be: a ring
 * that already exists in the table would otherwise make this walk itself the
 * infinite loop, which is a memorable way to turn a validation into an outage.
 *
 * ## `client` — the import needs the POST-import state (M57 T57.5)
 *
 * A file that says `/a → /b`, `/b → /c`, `/c → /a` closes a ring that no single
 * row creates, and the row that closes it must be refused. That decision can
 * only be made against the state the file has built SO FAR, which lives in the
 * import engine's transaction and is invisible to the global client. A walk on
 * the global client would find no `/a → /b` at all and pass the closing row.
 *
 * So the caller may hand in its own client. This is exported for that caller
 * and for no other reason: a second loop-walk written inside the importer would
 * be a second answer to "does this ring close", and the two would disagree the
 * first time either changed.
 */
export async function assertNoRedirectLoop(
  sourcePath: string,
  target: string,
  targetKind: string,
  options: { excludeId?: string; client?: Prisma.TransactionClient } = {},
): Promise<void> {
  const { excludeId, client = prisma } = options;
  // An external target leaves our address space, so it can never come back
  // to one of our own paths through this table.
  if (targetKind !== "internal") return;

  let current = normalisePath(target);
  const seen = new Set<string>([sourcePath]);

  for (let hop = 0; hop < MAX_CHAIN_DEPTH + 1 && current; hop += 1) {
    if (current === sourcePath) throw new ConflictError({ messageKey: "redirect.would_loop" });
    if (seen.has(current)) return; // a ring that does not include us; not this write's problem
    seen.add(current);

    const next = await client.redirect.findUnique({
      where: { sourcePath: current },
      select: { id: true, target: true, targetKind: true },
    });
    if (!next || next.id === excludeId) return;
    if (next.targetKind !== "internal") return;
    current = normalisePath(next.target);
  }
}

/**
 * Create a redirect.
 *
 * `publicWebUrl` is passed in rather than read from a global because the
 * instance's own host is part of the allow-list, and a service that reached for
 * `process.env` would be a service no test could point at a different origin.
 */
export async function createRedirect(
  actor: RedirectActor | null,
  input: RedirectInput,
  publicWebUrl: string,
  provenance: RedirectProvenance = "MANUAL",
  /** Written in the same transaction as the rule: what is only right beside it. */
  alongside?: (tx: Prisma.TransactionClient) => Promise<unknown>,
) {
  const sourcePath = checkSource(input.sourcePath);
  const verdict = await checkTarget(input.target, publicWebUrl);
  const statusCode = checkStatusCode(input.statusCode);
  const matchKind = input.matchKind ?? "exact";
  await checkMatchKind(matchKind, sourcePath, verdict);

  // A redirect to itself is a loop of length one, and it is the easiest one to
  // make by accident — an operator fixing a typo in the target and pasting the
  // source. T47.1d has the general case; this is the trivial one, refused here
  // so it can never be written at all.
  if (verdict.kind === "internal" && verdict.target === sourcePath) {
    throw new ConflictError({ messageKey: "redirect.would_loop" });
  }

  // The forward walk is about rings between ROWS, so it is asked about exact
  // rules only: a pattern's source is a rule rather than a path, and nothing
  // can look it up. The ring a pattern can build is caught at resolution by
  // `MAX_CHAIN_DEPTH`, and the fixed point INSIDE one pattern — which no walk
  // between rows can see — was refused above (T65.1 AC 5 and AC 6).
  if (matchKind === "exact") {
    await assertNoRedirectLoop(sourcePath, verdict.target, verdict.kind);
  }

  const existing = await prisma.redirect.findUnique({ where: { sourcePath } });
  if (existing) throw new ConflictError({ messageKey: "redirect.source_exists" });

  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.redirect.create({
      data: {
        sourcePath,
        target: verdict.target,
        targetKind: verdict.kind,
        statusCode,
        enabled: input.enabled ?? true,
        matchKind,
        sortOrder: input.sortOrder ?? 0,
        provenance,
        note: input.note ?? null,
        createdById: actor?.id ?? null,
      },
    });
    await alongside?.(tx);
    return row;
  });
  await bustRedirects();
  await audit(actor, AuditAction.RedirectCreate, created.id, {
    sourcePath,
    target: verdict.target,
    targetKind: verdict.kind,
    statusCode,
    matchKind,
    provenance,
  });
  return withActor(created);
}

export async function updateRedirect(
  actor: RedirectActor,
  id: string,
  input: Partial<RedirectInput>,
  publicWebUrl: string,
) {
  const row = await getRedirect(id);
  if (row.matchKind === "address") return updateAddressRule(actor, row, input);

  const sourcePath =
    input.sourcePath !== undefined ? checkSource(input.sourcePath) : row.sourcePath;
  const verdict = input.target !== undefined ? await checkTarget(input.target, publicWebUrl) : null;
  const target = verdict ? verdict.target : row.target;
  const targetKind = verdict ? verdict.kind : row.targetKind;
  const statusCode =
    input.statusCode !== undefined ? checkStatusCode(input.statusCode) : row.statusCode;
  // The matching mode is re-validated on EVERY update, not only when it is the
  // field being changed: an exact rule edited into `/old/*`, or a pattern
  // retargeted at something that maps onto itself, is the same defect arriving
  // by the other door.
  const matchKind = (input.matchKind ?? row.matchKind) as RedirectMatchKind;
  await checkMatchKind(
    matchKind,
    sourcePath,
    { target, kind: targetKind as RedirectTargetKind },
    row.id,
  );

  if (targetKind === "internal" && target === sourcePath) {
    throw new ConflictError({ messageKey: "redirect.would_loop" });
  }
  if (sourcePath !== row.sourcePath) {
    const clash = await prisma.redirect.findUnique({ where: { sourcePath } });
    if (clash) throw new ConflictError({ messageKey: "redirect.source_exists" });
  }
  if (matchKind === "exact") {
    await assertNoRedirectLoop(sourcePath, target, targetKind, { excludeId: row.id });
  }

  const updated = await prisma.redirect.update({
    where: { id: row.id },
    data: {
      sourcePath,
      target,
      targetKind,
      statusCode,
      matchKind,
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
  });
  await bustRedirects();
  await audit(actor, AuditAction.RedirectUpdate, row.id, {
    sourcePath,
    target,
    targetKind,
    statusCode,
    matchKind,
    enabled: updated.enabled,
  });
  return withActor(updated);
}

/**
 * A rule for a whole path pattern (#304) is written by the change of the
 * pattern, and where it leads follows the pattern in force. An operator pauses
 * it, annotates it or chooses its status; its addresses are not theirs to type.
 */
async function updateAddressRule(
  actor: RedirectActor,
  row: Awaited<ReturnType<typeof getRedirect>>,
  input: Partial<RedirectInput>,
) {
  const moves =
    (input.sourcePath !== undefined && input.sourcePath !== row.sourcePath) ||
    (input.target !== undefined && input.target !== row.target) ||
    input.matchKind !== undefined ||
    (input.sortOrder !== undefined && input.sortOrder !== row.sortOrder);
  if (moves) throw new ConflictError({ messageKey: "redirect.address_rule_follows_its_pattern" });

  const updated = await prisma.redirect.update({
    where: { id: row.id },
    data: {
      ...(input.statusCode !== undefined ? { statusCode: checkStatusCode(input.statusCode) } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
  });
  await bustRedirects();
  await audit(actor, AuditAction.RedirectUpdate, row.id, {
    sourcePath: updated.sourcePath,
    target: updated.target,
    targetKind: updated.targetKind,
    statusCode: updated.statusCode,
    matchKind: updated.matchKind,
    enabled: updated.enabled,
  });
  return withActor(updated);
}

export async function deleteRedirect(actor: RedirectActor, id: string): Promise<void> {
  const row = await getRedirect(id);
  await prisma.redirect.delete({ where: { id: row.id } });
  await bustRedirects();
  await audit(actor, AuditAction.RedirectDelete, row.id, {
    sourcePath: row.sourcePath,
    target: row.target,
    hitCount: row.hitCount,
  });
}

export async function getRedirect(id: string) {
  const row = await prisma.redirect.findUnique({ where: { id } });
  if (!row) throw new NotFoundError({ messageKey: "redirect.not_found" });
  return row;
}

/** The hydrated form, for the single-row endpoints. */
export async function getRedirectWithActor(id: string) {
  return withActor(await getRedirect(id));
}

export interface RedirectListQuery extends ListQueryInput {
  enabled?: boolean;
  provenance?: RedirectProvenance;
  matchKind?: RedirectMatchKind | "address";
  search?: string;
}

export async function listRedirects(query: RedirectListQuery = {}) {
  // One `where` for the rows and the count, from the contract.
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = redirectListContract.resolve(query, dateContext);
  const predicate: Prisma.RedirectWhereInput = {
    ...where,
    ...(query.enabled !== undefined ? { enabled: query.enabled } : {}),
    ...(query.provenance ? { provenance: query.provenance } : {}),
    ...(query.matchKind ? { matchKind: query.matchKind } : {}),
    ...(query.search ? { sourcePath: { contains: query.search.toLowerCase() } } : {}),
  };

  const [rows, total] = await prisma.$transaction([
    prisma.redirect.findMany({ where: predicate, orderBy, skip: page.skip, take: page.take }),
    prisma.redirect.count({ where: predicate }),
  ]);
  return { redirects: await withActors(rows), ...pageMeta(total, page) };
}

/**
 * Turn a collected 404 into a redirect, in one action (T47.1b AC5).
 *
 * The two halves happen together on purpose. An operator who creates the
 * redirect and then has to go and dismiss the collected path would eventually
 * not, and the queue would fill with entries that are already fixed — which is
 * how a queue stops being read. In one transaction (#349): with the rule written
 * and the dismissal lost, the path stayed in the queue and a retry was refused
 * for the rule it had just made.
 */
export async function createRedirectFromNotFound(
  actor: RedirectActor,
  notFoundId: string,
  input: Omit<RedirectInput, "sourcePath">,
  publicWebUrl: string,
) {
  const collected = await getNotFoundPath(notFoundId);
  const redirect = await createRedirect(
    actor,
    { ...input, sourcePath: collected.path },
    publicWebUrl,
    "MANUAL",
    // Many, not one: a row evicted from the queue meanwhile needs no dismissal.
    (tx) =>
      tx.notFoundPath.updateMany({
        where: { id: collected.id },
        data: { dismissedAt: new Date(), dismissedAtHitCount: collected.hitCount },
      }),
  );
  // Filed under the NOT-FOUND PATH, as `dismissNotFoundPath` files it (#1023):
  // its id is what `targetId` holds. Through the local `audit` helper, whose
  // purpose is to stamp `Redirect` on redirect writes, the row was typed as a
  // redirect — invisible to the filter an auditor uses for dismissals, and
  // carrying an id no redirect has. `resolvedByRedirect` is what ties it to
  // the `redirect.create` row the same call writes.
  await recordAudit({
    actorId: actor?.id ?? null,
    action: AuditAction.NotFoundDismiss,
    targetType: AuditTargetType.NotFoundPath,
    targetId: collected.id,
    metadata: { path: collected.path, resolvedByRedirect: redirect.id },
  });
  return withActor(redirect);
}

/**
 * Attach the operator who created each redirect (#545).
 *
 * One query for the whole page rather than one per row, and a null actor
 * where `createdById` is null — an automatic redirect was created by nobody,
 * and naming a person for it would be a small lie in an audited surface.
 */
async function withActors<
  T extends { createdById: string | null; matchKind: string; sourcePath: string },
>(rows: T[]) {
  const actors = await resolveAdminActors(rows.map((row) => row.createdById));
  // Whose old addresses the rule covers (#304); null for every other rule.
  const subjects = rows.map((row) =>
    row.matchKind === "address" ? addressSubjectOf(row.sourcePath) : null,
  );
  const named = await nameAddressSubjects(subjects.filter((one) => one !== null));
  return rows.map((row, index) => ({
    ...row,
    appliesTo: subjects[index] ? named(subjects[index]) : null,
    actor: row.createdById ? (actors.get(row.createdById) ?? null) : null,
  }));
}

/** The single-row form of `withActors`. */
async function withActor<
  T extends { createdById: string | null; matchKind: string; sourcePath: string },
>(row: T) {
  return (await withActors([row]))[0]!;
}

/** Every redirect write is audited with the actor (AC6). */
async function audit(
  actor: RedirectActor | null,
  action: AuditActionValue,
  targetId: string,
  metadata: Prisma.InputJsonValue,
): Promise<void> {
  await recordAudit({
    actorId: actor?.id ?? null,
    action,
    targetType: AuditTargetType.Redirect,
    targetId,
    metadata,
  });
}
