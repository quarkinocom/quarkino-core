import { createHash } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { NotFoundError } from "../../utils/app-error.js";
import { convertSpend } from "../currency/spend-conversion.js";
import { getAutomationLimits } from "./settings.js";

/**
 * What the operator did with the machine's answer (M61 T61.4, #457).
 *
 * `USAGE_OUTCOMES` says whether the CALL succeeded; nothing said whether the
 * ANSWER was kept. Accepted / edited / discarded is the only honest measure of
 * whether an action is worth its cost — the missing half of a ledger that
 * already knows the cost exactly.
 *
 * ## A separate axis, deliberately (AC 2)
 *
 * The verdict lives beside `outcome`, never in it: a call that succeeded and
 * produced a discarded answer is `OK` AND `discarded`. Reusing `outcome`
 * would destroy the cost data the ledger already holds.
 *
 * ## Unknown is the honest default (AC 3)
 *
 * A suggestion nobody acted on has verdict NULL and is reported as unknown —
 * never inferred as accepted. A system that counts silence as acceptance
 * reports whatever its authors hoped.
 *
 * ## The measure, not the text (AC 6)
 *
 * The row stores a verdict, a similarity figure and a timestamp. The
 * operator's edit may be personal data and is not needed for the measure. The
 * texts pass through this module transiently to compute the figure and are
 * never written; what IS stored at call time is a digest per answer, which is
 * how a verdict proves the "original" it measured against really came from
 * that call rather than being whatever the client claimed.
 */

export const SUGGESTION_VERDICTS = ["accepted", "edited", "discarded"] as const;
export type SuggestionVerdict = (typeof SUGGESTION_VERDICTS)[number];

/** The same shape the ledger's `answerDigests` are written in. */
export function answerDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** Beyond this, an edit-distance matrix is not worth its memory. */
const MAX_SIMILARITY_LENGTH = 10_000;

/**
 * How close the kept text stayed to the machine's, 0–100 (AC 4).
 *
 * Levenshtein over characters, normalised by the longer string — 100 means
 * untouched, 0 means nothing survived. "Accepted after a comma change" and
 * "rewritten entirely" are the two ends the figure exists to separate. Null
 * when a text is too long to measure cheaply; an unmeasured edit is honest,
 * a truncated measure is not.
 */
export function similarityOf(original: string, kept: string): number | null {
  if (original === kept) return 100;
  const a = [...original];
  const b = [...kept];
  if (a.length === 0 || b.length === 0) return 0;
  if (a.length > MAX_SIMILARITY_LENGTH || b.length > MAX_SIMILARITY_LENGTH) return null;

  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i, ...new Array<number>(b.length).fill(0)];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  const distance = previous[b.length]!;
  return Math.round(100 * (1 - distance / Math.max(a.length, b.length)));
}

/**
 * Record what became of one call's answer, on the row that paid for it (AC 1).
 *
 * Last verdict wins and the write is idempotent (AC 7): an operator who
 * discards, reconsiders and accepts has accepted.
 *
 * For `accepted`/`edited`, the caller passes the ORIGINAL suggestion and the
 * kept value; the verdict between the two is DERIVED here, not claimed. The
 * original must digest-match one of the row's recorded answers — a claimed
 * original the machine never produced records nothing at all (AC 3's
 * direction: when the measure cannot be honest, the answer stays unknown).
 */
/**
 * The assist action whose answer `usageId` recorded, for the operator who asked
 * for it — or null when the row is another operator's, is not an assist call
 * (a translation records no action), or does not exist. The three answer
 * alike, by the same ownership rule `recordAnswerVerdict` applies below; this
 * reads it one step earlier so a discard can be gated by the capability of the
 * action that produced the answer (#1105).
 */
export async function ownSuggestionAction(
  usageId: string,
  actorId: string,
): Promise<string | null> {
  const row = await prisma.modelUsage.findFirst({
    where: { id: usageId, actorId },
    select: { actionKey: true },
  });
  return row?.actionKey ?? null;
}

export async function recordAnswerVerdict(args: {
  usageId: string;
  actorId: string;
  outcome:
    | { kind: "kept"; original: string; value: string }
    | {
        kind: "discarded";
        /** A REVIEW's rejection: reviewer ≠ requester, so the row is found by id. */
        viaReview?: boolean;
      }
    | {
        /**
         * A REVIEW's verdict over a multi-answer call (M61 T61.7): the server
         * itself read `keptTexts` — the machine fields still standing
         * untouched — so there is no client claim to distrust, and the
         * reviewer's authority is the `translation_review.process` grant
         * rather than ownership of the row. Every recorded answer still
         * digest-matching → accepted; fewer standing → edited (the originals
         * of the edited fields are gone by design, so no similarity figure —
         * an unmeasured edit is honest, AC 4's own rule).
         */
        kind: "reviewed";
        keptTexts: string[];
      };
}): Promise<{ verdict: SuggestionVerdict; similarity: number | null } | null> {
  const reviewed =
    args.outcome.kind === "reviewed" ||
    (args.outcome.kind === "discarded" && args.outcome.viaReview === true);
  const row = await prisma.modelUsage.findFirst({
    // The verdict is about THIS operator's act on THIS answer: another
    // operator's row answers as a made-up id does. A review is the exception —
    // the reviewer is deliberately NOT the requester (T61.7 AC 6).
    where: reviewed ? { id: args.usageId } : { id: args.usageId, actorId: args.actorId },
    select: { id: true, answerDigests: true },
  });
  if (!row) throw new NotFoundError({ messageKey: "automation.usage_not_found" });

  let verdict: SuggestionVerdict;
  let similarity: number | null = null;
  if (args.outcome.kind === "discarded") {
    verdict = "discarded";
  } else if (args.outcome.kind === "reviewed") {
    // A row that recorded no digests cannot be measured against — unknown
    // stays, exactly as a claimed original does below.
    if (row.answerDigests.length === 0) return null;
    const matches = args.outcome.keptTexts.filter((text) =>
      row.answerDigests.includes(answerDigest(text)),
    ).length;
    verdict = matches === row.answerDigests.length ? "accepted" : "edited";
    similarity = verdict === "accepted" ? 100 : null;
  } else {
    if (!row.answerDigests.includes(answerDigest(args.outcome.original))) {
      // Not one of this call's answers. Measuring against it would let the
      // client write its own quality figure; unknown is the honest record.
      return null;
    }
    verdict = args.outcome.original === args.outcome.value ? "accepted" : "edited";
    similarity =
      verdict === "accepted" ? 100 : similarityOf(args.outcome.original, args.outcome.value);
  }

  await prisma.modelUsage.update({
    where: { id: row.id },
    data: { verdict, verdictSimilarity: similarity, verdictAt: new Date() },
  });
  return { verdict, similarity };
}

/** What one action spent in one currency, and what a kept answer of it cost. */
export interface ActionCost {
  currencyCode: string;
  costMinorTotal: number;
  /** Over the answers kept among the calls priced in this currency; null with none. */
  costMinorPerKept: number | null;
}

export interface ActionQuality {
  actionKey: string;
  calls: number;
  accepted: number;
  edited: number;
  discarded: number;
  unknown: number;
  /** The ledger as it is: one entry per currency it recorded, by code. Nothing converted. */
  costs: ActionCost[];
  /** The currency the two figures below are in: the one the instance reports spend in. */
  currencyCode: string;
  /** `costs` converted into `currencyCode`, without `leftOutCurrencies`. */
  costMinorTotal: number;
  /** The same, over the answers kept in the currencies it counts; null with none. */
  costMinorPerKept: number | null;
  /** Currencies with no rate into `currencyCode`: in `costs`, in neither figure above. */
  leftOutCurrencies: string[];
  /** Mean similarity across edited answers that could be measured. */
  meanEditedSimilarity: number | null;
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

const perKept = (costMinor: number, kept: number): number | null =>
  kept > 0 ? Math.ceil(costMinor / kept) : null;

/**
 * Cost per accepted answer, per action key (AC 5) — the number the milestone
 * exists to produce, derived from the LEDGER and counting the unknowns out
 * loud (AC 3).
 *
 * 🔴 Per currency (#366). A row's cost is frozen in the currency the instance
 * reported in on that day, so an instance that has changed it holds two, and
 * their sum is money in neither (#686 is the same defect in the alerts).
 * `costs` says what was spent; the single figure is converted as the spend
 * alert's is, and names what it could not convert.
 */
export async function suggestionQualityByAction(now = new Date()): Promise<ActionQuality[]> {
  const { usageCurrency } = await getAutomationLimits();
  const rows = await prisma.modelUsage.findMany({
    where: { purpose: "assist", outcome: "OK", actionKey: { not: null } },
    select: {
      actionKey: true,
      costMinor: true,
      currencyCode: true,
      verdict: true,
      verdictSimilarity: true,
    },
  });
  const byAction = groupBy(rows, (row) => row.actionKey!);
  const isKept = (row: (typeof rows)[number]) =>
    row.verdict === "accepted" || row.verdict === "edited";

  const actions: ActionQuality[] = [];
  for (const [actionKey, list] of [...byAction].sort(([a], [b]) => a.localeCompare(b))) {
    const count = (verdict: string | null) => list.filter((row) => row.verdict === verdict).length;
    const spent = [...groupBy(list, (row) => row.currencyCode)]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currencyCode, own]) => ({
        currencyCode,
        costMinor: own.reduce((sum, row) => sum + row.costMinor, 0),
        kept: own.filter(isKept).length,
      }));
    const converted = await convertSpend(spent, usageCurrency, now);
    const leftOutCurrencies = converted.unconvertible.map((spend) => spend.currencyCode);
    const keptCounted = spent
      .filter((one) => !leftOutCurrencies.includes(one.currencyCode))
      .reduce((sum, one) => sum + one.kept, 0);
    const editedSimilarities = list
      .filter((row) => row.verdict === "edited" && row.verdictSimilarity !== null)
      .map((row) => row.verdictSimilarity!);
    actions.push({
      actionKey,
      calls: list.length,
      accepted: count("accepted"),
      edited: count("edited"),
      discarded: count("discarded"),
      unknown: count(null),
      costs: spent.map(({ currencyCode, costMinor, kept }) => ({
        currencyCode,
        costMinorTotal: costMinor,
        costMinorPerKept: perKept(costMinor, kept),
      })),
      currencyCode: usageCurrency,
      costMinorTotal: converted.convertedMinor,
      costMinorPerKept: perKept(converted.convertedMinor, keptCounted),
      leftOutCurrencies,
      meanEditedSimilarity:
        editedSimilarities.length > 0
          ? Math.round(
              editedSimilarities.reduce((sum, v) => sum + v, 0) / editedSimilarities.length,
            )
          : null,
    });
  }
  return actions;
}
