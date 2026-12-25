import { redirectsExport } from "../../export/definitions/redirects.export.js";
import { bustRedirects } from "../../../lib/cache/redirect-cache.js";
import {
  RedirectTargetError,
  validateRedirectTarget,
  type RedirectTargetVerdict,
} from "../../seo/redirect-target.js";
import {
  ALLOWED_STATUS_CODES,
  allowedRedirectHosts,
  assertNoRedirectLoop,
} from "../../seo/redirect.service.js";
import { normalisePath } from "../../seo/url-path.js";
import {
  assertExactRedirectSource,
  assertRedirectPatternRule,
  RedirectPatternError,
  REDIRECT_MATCH_KINDS,
  type RedirectMatchKind,
} from "../../seo/redirect-pattern.js";
import { defineImporter } from "../define.js";
import type { ImportCellError, ImportRunContext, ImportValue, MatchResult } from "../types.js";
import { getStorefrontUrl } from "../../settings/storefront-url.js";

/**
 * The redirect importer (M57 T57.5, #496).
 *
 * A site migration arrives as thousands of redirects and the engine already
 * handles that shape. Two things this must not do, and both of them fail
 * quietly if they are not refused: build a loop, and silently retarget a
 * redirect a human chose.
 *
 * ## Every open-redirect rule is the SAVE route's, called rather than restated
 *
 * `validateRedirectTarget` is the whole of `redirect-target.ts` — the
 * protocol-relative form, the backslash a browser reads as a slash, userinfo,
 * tabs and newlines, non-navigable schemes, the host allow-list. None of it is
 * repeated here, because a validator the import path does not call does
 * nothing, and a second copy of an open-redirect rule is an open redirect with
 * a delay. The refusal keeps its own message key, so an operator is told WHICH
 * rule they broke rather than "invalid".
 *
 * ## The loop check runs inside the ENGINE's transaction, per row
 *
 * A file saying `/a → /b`, `/b → /c`, `/c → /a` closes a ring that no single
 * row creates. The row that closes it must be refused, and that can only be
 * decided against the state the file has built SO FAR — which lives in
 * `context.tx`. A pre-pass over the file would be a second, weaker rule: it
 * could not see a cycle formed jointly by one file row and one redirect that
 * already exists.
 *
 * So `assertNoRedirectLoop` is handed the engine's client. It is the SAME walk
 * `createRedirect` and `updateRedirect` run, exported for this caller (D57.17's
 * shape, second application).
 *
 * ## D57.5 — a MANUAL redirect is never silently retargeted
 *
 * A redirect somebody typed, pointed somewhere else by a bulk file, is a
 * decision reversed by a machine. So a row matching a `MANUAL` redirect with a
 * DIFFERENT target is an error naming the existing target, and the row is left
 * alone. An `AUTOMATIC` one — minted by the not-found service when a slug
 * changed — is exactly what a migration file is entitled to correct, and
 * updates.
 *
 * The asymmetry is the decision. Refusing both would make the importer useless
 * for the case it exists for; accepting both would let a spreadsheet overwrite
 * an operator's judgement with no trace.
 *
 * ## M65 T65.1 — a pattern rule is validated by the SAVE route's checks too
 *
 * `matchKind` is writable, because a file that could not carry it would
 * re-import `/old/*` as an exact redirect from a literal path nothing requests
 * — a rule that silently matches nothing, in a file whose whole purpose is
 * moving rules between instances. And because it is writable, every rule the
 * admin route enforces is enforced here by calling the same function:
 * `assertRedirectPatternRule`, including the self-matching rule that would
 * redirect forever.
 */

/**
 * The instance's own origin, for the allow-list.
 *
 * `redirect.service.ts` deliberately takes `publicWebUrl` as a parameter rather
 * than reading the environment, so a test can point it at another origin. An
 * importer cannot inherit that: `ImportRunContext` carries no request, because
 * the same definitions run from the queue worker where there is none.
 *
 * Since #712 it resolves the SETTING with no organisation — the instance's own
 * answer — rather than reading the environment. Having no request is a reason
 * not to have an acting organisation; it was never a reason to miss a value an
 * operator has changed, and before this an import run and the live site could
 * disagree about what "our own host" meant.
 */
function publicWebUrl(): Promise<string> {
  return getStorefrontUrl();
}

function text(values: Record<string, ImportValue>, key: string): string {
  const value = values[key];
  return value === null || value === undefined ? "" : String(value).trim();
}

function absent(values: Record<string, ImportValue>, key: string): boolean {
  const value = values[key];
  return value === null || value === undefined || String(value).trim() === "";
}

/**
 * The matching mode a row asks for, defaulting to what a file without the
 * column has always meant.
 *
 * An unrecognised value is returned as-is rather than coerced to `exact`, so
 * `validateRedirectRow` can refuse it by name. Silently treating "patern" as
 * exact would create a rule that matches one literal path and looks correct in
 * the list.
 */
function matchKindOf(values: Record<string, ImportValue>): string {
  const raw = text(values, "matchKind").toLowerCase();
  return raw === "" ? "exact" : raw;
}

/** The source path as the table stores it, or null if it is not a path at all. */
function sourceOf(values: Record<string, ImportValue>): string | null {
  return normalisePath(text(values, "sourcePath"));
}

async function findRedirect(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<MatchResult> {
  const sourcePath = sourceOf(values);
  if (!sourcePath) return { kind: "none" };
  const row = await context.tx.redirect.findUnique({
    where: { sourcePath },
    select: { id: true },
  });
  // No `out_of_scope` case, and the absence is the point: `Redirect` is
  // `global_()` in `scoped-tables.ts`, so there is no organisation whose row
  // this could be. Returning `out_of_scope` here would invent a narrowing the
  // table does not have.
  return row ? { kind: "matched", id: row.id } : { kind: "none" };
}

/** The target, validated by the save route's own validator, or its refusal. */
async function checkTarget(raw: string): Promise<RedirectTargetVerdict | ImportCellError> {
  try {
    return validateRedirectTarget(raw, await allowedRedirectHosts(await publicWebUrl()));
  } catch (error) {
    if (error instanceof RedirectTargetError) {
      // The validator's OWN reason travels as the message key. A generic
      // "invalid target" would turn a fixable input into a support ticket.
      return { column: "target", key: error.reason, value: raw };
    }
    throw error;
  }
}

function isVerdict(value: RedirectTargetVerdict | ImportCellError): value is RedirectTargetVerdict {
  return "kind" in value;
}

async function validateRedirectRow(
  values: Record<string, ImportValue>,
  context: ImportRunContext,
): Promise<ImportCellError[]> {
  const errors: ImportCellError[] = [];

  const sourcePath = sourceOf(values);
  if (!sourcePath) {
    return [
      {
        column: "sourcePath",
        key: "redirect.source_not_a_path",
        value: text(values, "sourcePath"),
      },
    ];
  }

  const verdict = await checkTarget(text(values, "target"));
  if (!isVerdict(verdict)) return [verdict];

  if (!absent(values, "statusCode")) {
    const code = Number(values.statusCode);
    if (!ALLOWED_STATUS_CODES.includes(code)) {
      errors.push({
        column: "statusCode",
        key: "redirect.status_code_not_allowed",
        value: text(values, "statusCode"),
      });
    }
  }

  // M65 T65.1 — the matching mode, then every rule the admin route enforces for
  // it, by calling the same function rather than restating it.
  const matchKind = matchKindOf(values);
  if (!REDIRECT_MATCH_KINDS.includes(matchKind as RedirectMatchKind)) {
    errors.push({
      column: "matchKind",
      key: "transfer.import.redirect.match_kind_unknown",
      value: text(values, "matchKind"),
    });
    return errors;
  }
  try {
    if (matchKind === "pattern") {
      assertRedirectPatternRule(sourcePath, verdict.target, verdict.kind);
    } else {
      assertExactRedirectSource(sourcePath);
    }
  } catch (error) {
    if (!(error instanceof RedirectPatternError)) throw error;
    errors.push({ column: error.column, key: error.reason, value: sourcePath });
    return errors;
  }

  // The loop of length one, and the easiest to make by accident: an operator
  // fixing a typo in the target and pasting the source.
  if (verdict.kind === "internal" && verdict.target === sourcePath) {
    errors.push({
      column: "target",
      key: "transfer.import.redirect.self_loop",
      value: verdict.target,
    });
    return errors;
  }

  try {
    // Against `context.tx`, so the rows this file has already applied are
    // visible — that is what lets the row CLOSING a cycle be the one refused.
    // Exact rows only: a pattern's source is a rule rather than a path, so no
    // walk between rows can arrive at it. The fixed point inside one pattern is
    // refused above, and a ring built across patterns is caught at resolution
    // by `MAX_CHAIN_DEPTH` (T65.1 AC 5 and AC 6).
    if (matchKind === "exact") {
      await assertNoRedirectLoop(sourcePath, verdict.target, verdict.kind, {
        client: context.tx,
      });
    }
  } catch {
    // `assertNoRedirectLoop` throws a ConflictError shaped for an HTTP caller.
    // Here it becomes a cell error against the column the operator can change,
    // carrying the target that closes the ring.
    errors.push({
      column: "target",
      key: "transfer.import.redirect.would_loop",
      value: verdict.target,
    });
  }

  // 🔒 D57.5. Read AFTER the cheap checks so a row that is wrong in two ways
  // is reported on the fixable one first.
  const existing = await context.tx.redirect.findUnique({
    where: { sourcePath },
    select: { provenance: true, target: true },
  });
  if (
    existing &&
    existing.provenance === "MANUAL" &&
    existing.target !== verdict.target &&
    !absent(values, "target")
  ) {
    errors.push({
      column: "target",
      // Names the EXISTING target, not the supplied one: the operator needs to
      // see what they would have overwritten in order to decide.
      key: "transfer.import.redirect.manual_conflict",
      value: existing.target,
    });
  }

  return errors;
}

export const redirectsImport = defineImporter(
  {
    key: "seo.redirects",
    label: "Redirects",
    labelKey: "content_transfer.import.seo_redirects.label",
    description:
      "Bulk-create and bulk-edit redirect rules from a file. The source path is the key. A row " +
      "that would close a redirect loop is refused with the target that closes it, and a redirect " +
      "somebody typed by hand is never silently pointed somewhere else.",
    descriptionKey: "content_transfer.import.seo_redirects.description",
    exporterKey: "seo.redirects",
    // A WRITE permission, never the exporter's `links.export`. A redirect decides
    // where a visitor is SENT, which is the open-redirect surface.
    permission: "links.edit",
    instanceOnly: true,
    model: "Redirect",
    // `targetKind` and `hitCount` are COMPUTED on the exporter, so `define.ts`
    // refuses this importer at module load unless they are here. `provenance` is
    // read-only by decision rather than by derivation: a file that could set it
    // could relabel a MANUAL redirect AUTOMATIC and then overwrite it on the next
    // upload, which is D57.5's refusal with one extra step.
    readOnly: ["targetKind", "hitCount", "provenance"],
    match: { columns: ["sourcePath"], find: findRedirect },
    validateRow: validateRedirectRow,

    apply: async (values, existing, context) => {
      const sourcePath = sourceOf(values)!;
      const verdict = await checkTarget(text(values, "target"));
      if (!isVerdict(verdict)) {
        // `validateRow` already refused this row, so reaching here means the two
        // disagreed. Failing loudly beats writing a target nothing validated.
        throw new Error("redirects.import: apply reached a row that did not validate");
      }

      const wanted = {
        target: verdict.target,
        targetKind: verdict.kind,
        // Always stated, never conditional on the column being present: a file
        // without the column means `exact`, which is what the reader returns, and
        // leaving it out would let a pattern rule keep being a pattern while its
        // source was edited into a literal path.
        matchKind: matchKindOf(values),
        ...(absent(values, "statusCode") ? {} : { statusCode: Number(values.statusCode) }),
        ...(absent(values, "enabled") ? {} : { enabled: Boolean(values.enabled) }),
        ...(absent(values, "sortOrder") ? {} : { sortOrder: Number(values.sortOrder) }),
        ...(absent(values, "note") ? {} : { note: text(values, "note") }),
      };

      if (existing) {
        const current = await context.tx.redirect.findUniqueOrThrow({
          where: { id: existing.id },
          select: {
            target: true,
            targetKind: true,
            statusCode: true,
            enabled: true,
            matchKind: true,
            sortOrder: true,
            note: true,
          },
        });
        const same = Object.entries(wanted).every(
          ([key, value]) => (current[key as keyof typeof current] ?? "") === value,
        );
        // AC1: an unmodified export re-imports to nothing. `targetKind` is
        // recomputed rather than read from the file, so a round trip compares the
        // derived value against the stored one — which is the same value or the
        // stored one was wrong.
        if (same) return { action: "skip", recordId: existing.id, model: "Redirect" };

        await context.tx.redirect.update({ where: { id: existing.id }, data: wanted });
        await bustRedirects();
        return { action: "update", recordId: existing.id, model: "Redirect" };
      }

      const created = await context.tx.redirect.create({
        data: {
          sourcePath,
          ...wanted,
          // Every imported redirect is AUTOMATIC. It was not typed by a person,
          // and labelling it MANUAL would make the next import refuse to correct
          // it — turning D57.5's protection of an operator's judgement into a
          // protection of a spreadsheet's.
          provenance: "AUTOMATIC",
        },
      });
      // A bulk import that leaves a stale cache is an import that appears not to
      // have worked: the operator reloads the page and sees the old target.
      await bustRedirects();
      return { action: "create", recordId: created.id, model: "Redirect" };
    },
  },
  redirectsExport,
);
