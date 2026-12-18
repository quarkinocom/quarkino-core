import { maySeeSister } from "./sister-reach.js";
import { prisma } from "../../database/prisma.js";
import {
  findEntryInOrganization,
  findSisters,
} from "../../repositories/content/entry.repository.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { getEnabledLocales } from "../i18n/locale-settings.js";
import { machineFieldsWithStalenessForEntries } from "./machine-origin.service.js";
import { NotFoundError } from "../../utils/app-error.js";
import { notify } from "../notifications/notify.js";
import { logger } from "../../lib/logger.js";
import type { MachineFieldRef } from "../../models/content/content-entry.types.js";

/**
 * Translation coverage for one entry's sisterhood — covered, STALE, or missing
 * (M45 T45.2e).
 *
 * The existing `coverage.service.ts` answers a different question about a
 * different thing: it reports mapping-style translations of non-entry strings,
 * as presence. This one is about entry SISTERS, and it reports three states
 * rather than two, because a translation is correct until the source changes
 * and **coverage that counts a stale sister as covered is worse than no
 * coverage** — it is a green number that says a page is done when it is not.
 *
 * ## A human-authored sister is never called stale
 *
 * AC4, and it is the assertion that matters to a translator. `stale` means "a
 * machine wrote this and the source has moved on", which is a claim about
 * machine output and nothing else. A sister a person wrote gets
 * `reviewNeeded` instead — a flag, not a state, and nothing acts on it
 * automatically. Overwriting somebody's work because a comma changed in the
 * source is the failure that gets a feature switched off.
 */

/** What one locale's sister is, at a glance. */
export type LocaleCoverage = "covered" | "stale" | "missing";

export interface SisterCoverage {
  locale: string;
  state: LocaleCoverage;
  entryId: string | null;
  /** Whether a person wrote it — no machine markers at all. */
  humanAuthored: boolean;
  /**
   * The source has been edited since this sister was last saved.
   *
   * Only ever set on a HUMAN-authored sister; a machine-written one says
   * `stale` instead, which is the same fact with an action attached.
   */
  reviewNeeded: boolean;
  /** Which fields a machine wrote and no person has touched, with their staleness. */
  machineFields: MachineFieldRef[];
  /** The field paths worth re-translating — machine-written AND stale. */
  staleFields: string[];
}

export interface EntryCoverageReport {
  entryId: string;
  groupId: string;
  sourceLocale: string;
  sourceRevision: number;
  covered: number;
  stale: number;
  missing: number;
  locales: SisterCoverage[];
}

/** The entry's own current revision — the number staleness compares against. */
async function revisionOf(entryId: string): Promise<number> {
  const top = await prisma.entryVersion.aggregate({
    where: { entryId },
    _max: { versionNumber: true },
  });
  return top._max.versionNumber ?? 0;
}

/** When each entry was last saved, for the human-authored review flag. */
async function lastSavedAt(entryIds: readonly string[]): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (entryIds.length === 0) return out;
  const rows = await prisma.entryVersion.groupBy({
    by: ["entryId"],
    where: { entryId: { in: [...entryIds] } },
    _max: { createdAt: true },
  });
  for (const row of rows) {
    if (row._max.createdAt) out.set(row.entryId, row._max.createdAt);
  }
  return out;
}

export async function getEntryCoverage(
  entryId: string,
  /**
   * The caller (#866). This resolved through `findEntryById(entryId, { viewer:
   * SYSTEM_VIEWER })`, which has no organisation axis, so an operator in one
   * organisation naming another's entry id received that entry's whole
   * sisterhood: every sister's id, locale, status and stale field paths. It
   * 404'd an id that exists nowhere, which is why it looked complete.
   */
  access: AdminAccess,
): Promise<EntryCoverageReport> {
  const entry = await findEntryInOrganization(entryId, access);
  if (!entry) throw new NotFoundError({ messageKey: "entry.not_found" });

  const [sisters, enabled] = await Promise.all([
    findSisters(entry.translationGroupId),
    getEnabledLocales(),
  ]);
  // A sister out of the caller's sight is left out, and so is its locale: it is
  // neither covered for them nor missing (F-046).
  const hidden = new Set(
    sisters.filter((sister) => !maySeeSister(access, sister)).map((sister) => sister.locale),
  );
  const others = sisters.filter((sister) => sister.id !== entry.id && !hidden.has(sister.locale));
  const [markers, saved] = await Promise.all([
    machineFieldsWithStalenessForEntries(
      others.map((sister) => ({ id: sister.id, translationGroupId: entry.translationGroupId })),
    ),
    lastSavedAt([entry.id, ...others.map((sister) => sister.id)]),
  ]);
  const sourceSavedAt = saved.get(entry.id);

  const locales: SisterCoverage[] = [];
  for (const locale of enabled) {
    if (locale === entry.locale || hidden.has(locale)) continue;
    const sister = others.find((row) => row.locale === locale);
    if (!sister) {
      locales.push({
        locale,
        state: "missing",
        entryId: null,
        humanAuthored: false,
        reviewNeeded: false,
        machineFields: [],
        staleFields: [],
      });
      continue;
    }
    const machineFields = markers.get(sister.id) ?? [];
    const staleFields = machineFields.filter((field) => field.stale).map((f) => f.fieldPath);
    const humanAuthored = machineFields.length === 0;
    const sisterSavedAt = saved.get(sister.id);
    locales.push({
      locale,
      state: staleFields.length > 0 ? "stale" : "covered",
      entryId: sister.id,
      humanAuthored,
      // A flag, never a state, and only for a sister a person wrote: the source
      // moved after they last touched it, and somebody should look — but
      // nothing may act on it automatically.
      reviewNeeded:
        humanAuthored && !!sourceSavedAt && !!sisterSavedAt && sourceSavedAt > sisterSavedAt,
      machineFields,
      staleFields,
    });
  }

  return {
    entryId: entry.id,
    groupId: entry.translationGroupId,
    sourceLocale: entry.locale,
    sourceRevision: await revisionOf(entry.id),
    covered: locales.filter((l) => l.state === "covered").length,
    stale: locales.filter((l) => l.state === "stale").length,
    missing: locales.filter((l) => l.state === "missing").length,
    locales,
  };
}

/**
 * The field paths worth re-translating for one locale — machine-written AND
 * stale, and nothing else.
 *
 * This is what makes "re-translate only the stale ones" a parameter rather than
 * a second job, and it is also the cost control AC3 asks for: a field nobody
 * changed is not re-sent, so it is not paid for twice. A human-authored sister
 * yields NOTHING here, which is how AC4's "never automatically overwritten" is
 * enforced rather than promised.
 */
export async function staleFieldsFor(
  entryId: string,
  locale: string,
  /** The caller's, threaded from `requestTranslation`, which has already resolved this entry. */
  access: AdminAccess,
): Promise<string[]> {
  const report = await getEntryCoverage(entryId, access);
  return report.locales.find((row) => row.locale === locale)?.staleFields ?? [];
}

/**
 * The stale digest (the notifications sweep).
 *
 * A digest and not one message per edit — an editor who saved a source ten
 * times in an afternoon would otherwise get ten emails about it, and the third
 * one is the one they start ignoring. Deduped per UTC day, and best-effort:
 * failing to send a summary must never fail the sweep it rides on.
 */
export async function notifyStaleTranslations(now = new Date()): Promise<number> {
  try {
    const rows = await prisma.entryFieldOrigin.findMany({
      where: { origin: "MACHINE" },
      select: { entryId: true },
      distinct: ["entryId"],
      take: 2_000,
    });
    if (rows.length === 0) return 0;

    const entries = await prisma.entry.findMany({
      where: { id: { in: rows.map((row) => row.entryId) }, deletedAt: null },
      select: { id: true, locale: true, translationGroupId: true },
    });
    const markers = await machineFieldsWithStalenessForEntries(entries);

    const staleLocales = new Set<string>();
    let count = 0;
    for (const entry of entries) {
      if ((markers.get(entry.id) ?? []).some((field) => field.stale)) {
        count += 1;
        staleLocales.add(entry.locale);
      }
    }
    if (count === 0) return 0;

    await notify(
      "automation.sisters_stale",
      { count: String(count), locales: [...staleLocales].sort().join(", ") },
      {
        dedupeKey: `sisters-stale:${now.toISOString().slice(0, 10)}`,
      },
    );
    return count;
  } catch (err) {
    logger.error({ err }, "stale-translation digest failed");
    return 0;
  }
}
