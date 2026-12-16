import { createHash } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { recordModelUsage, costOf } from "../automation/usage.service.js";
import { resolveProviderFor } from "../automation/provider-config.service.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { whereForOrg } from "../authz/scope.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import { glossaryRevisionOf } from "./glossary.service.js";

/**
 * The translation memory (M61 T61.1, #451).
 *
 * The largest single cost reduction available: the same string — a size label,
 * a material name, a shipping note — was bought from the provider every time
 * it appeared. A stored, APPROVED source→target unit is served instead, and
 * the serve is a ledger row (D61.2), because the milestone's own justification
 * is that the ledger is what would prove the saving.
 *
 * ## Exact matches only (D61.1)
 *
 * A hit is a segment whose normalised source is IDENTICAL to a stored one, in
 * the same locale pair, the same context and the same organisation. Fuzzy
 * matching buys a similarity index, a threshold and a penalty table, and
 * silently lowers quality with no human in the loop — it is IDEA-61.1, not a
 * missing feature here.
 *
 * ## The key, and why each part is in it (AC 2)
 *
 *   - **organisation** — a tenant's language choices are theirs (AC 7). The
 *     default is scoped; sharing is IDEA-61.2 and a product decision.
 *   - **source + target locale** — a unit is a directed pair.
 *   - **context: `<contentType.key>:<root field key>`** — the discriminator.
 *     The same source word translates differently in different fields ("Home"
 *     on a navigation label is not "Home" on a real-estate category), so a
 *     context-free memory produces its first wrong translation the day two
 *     surfaces share a word. The granularity is the FIELD KIND, not the entry
 *     and not the path position: per-entry would kill the reuse the memory
 *     exists for, and a block index (`items[3].caption`) says nothing about
 *     meaning — so the root field key is used, the same normalisation the
 *     job's `only` filter applies. Coarser than this propagates one field's
 *     choice into every other; finer buys nothing but misses.
 *   - **hash of the normalised source** — the indexed half (AC 8). Lookup is a
 *     point read on the unique key, never a scan of the text.
 *
 * ## Normalisation
 *
 * NFC + trim, and nothing else. NOT lowercased and NOT whitespace-collapsed:
 * case and internal spacing are meaning in content ("IT" the country code is
 * not "it"), and a memory that canonicalised them away would serve a
 * translation of a different string.
 */

export interface MemoryKeyInput {
  organizationId: string;
  sourceLocale: string;
  targetLocale: string;
  /** `<contentType.key>:<root field key>` — see the header. */
  context: string;
  sourceText: string;
}

/** The context discriminator for a field path (AC 2). */
export function memoryContextFor(contentTypeKey: string, fieldPath: string): string {
  return `${contentTypeKey}:${fieldPath.split(/[#[]/)[0]!}`;
}

export function normaliseMemorySource(text: string): string {
  return text.normalize("NFC").trim();
}

export function memorySourceHash(text: string): string {
  return createHash("sha256").update(normaliseMemorySource(text)).digest("hex").slice(0, 32);
}

/** One field the job wants translated, as the lookup sees it. */
export interface MemoryLookupItem {
  path: string;
  text: string;
}

/**
 * Which of these fields the memory can serve, in one indexed read.
 *
 * Generic so the caller's items come back as themselves: the job hands the
 * misses straight to the provider, and narrowing them here would strip the
 * `format` the adapter needs.
 *
 * A unit approved under an older glossary revision than `glossaryRevision` is
 * stale and is NOT served (T61.2 AC 5): the glossary changed under it, and
 * serving pre-glossary text forever is how a glossary appears not to work.
 */
export async function lookupMemory<T extends MemoryLookupItem>(args: {
  organizationId: string;
  sourceLocale: string;
  targetLocale: string;
  contentTypeKey: string;
  items: readonly T[];
  glossaryRevision?: number;
}): Promise<{ hits: Map<string, string>; misses: T[] }> {
  const hits = new Map<string, string>();
  const misses: T[] = [];
  if (args.items.length === 0) return { hits, misses };

  const wanted = args.items.map((item) => ({
    item,
    context: memoryContextFor(args.contentTypeKey, item.path),
    sourceHash: memorySourceHash(item.text),
  }));

  const units = await prisma.translationUnit.findMany({
    where: {
      // "own_org" is a constant, not a caller choice: the memory has no
      // cross-organisation read by design — sharing is IDEA-61.2 and a product
      // decision — and this narrowing IS AC 7.
      ...whereForOrg("own_org", args.organizationId),
      sourceLocale: args.sourceLocale,
      targetLocale: args.targetLocale,
      glossaryRevision: { gte: args.glossaryRevision ?? 0 },
      OR: wanted.map((w) => ({ context: w.context, sourceHash: w.sourceHash })),
    },
  });
  const byKey = new Map(units.map((u) => [`${u.context}\u0000${u.sourceHash}`, u.targetText]));

  for (const w of wanted) {
    const found = byKey.get(`${w.context}\u0000${w.sourceHash}`);
    if (found !== undefined) hits.set(w.item.path, found);
    else misses.push(w.item);
  }
  return { hits, misses };
}

/**
 * Store one approved unit (AC 5's write). Last approval wins: a human
 * re-correcting the same source replaces the earlier choice.
 */
export async function storeApprovedUnit(args: {
  organizationId: string;
  sourceLocale: string;
  targetLocale: string;
  context: string;
  sourceText: string;
  targetText: string;
  approvedVia: "human_edit" | "review";
  glossaryRevision?: number;
}): Promise<void> {
  const sourceText = normaliseMemorySource(args.sourceText);
  const targetText = args.targetText.trim();
  if (!sourceText || !targetText) return;
  const sourceHash = memorySourceHash(sourceText);
  await prisma.translationUnit.upsert({
    where: {
      organizationId_sourceLocale_targetLocale_context_sourceHash: {
        organizationId: args.organizationId,
        sourceLocale: args.sourceLocale,
        targetLocale: args.targetLocale,
        context: args.context,
        sourceHash,
      },
    },
    create: {
      organizationId: args.organizationId,
      sourceLocale: args.sourceLocale,
      targetLocale: args.targetLocale,
      context: args.context,
      sourceHash,
      sourceText,
      targetText,
      approvedVia: args.approvedVia,
      glossaryRevision: args.glossaryRevision ?? 0,
    },
    update: {
      sourceText,
      targetText,
      approvedVia: args.approvedVia,
      glossaryRevision: args.glossaryRevision ?? 0,
    },
  });
}

/**
 * The ledger row a memory serve writes (D61.2).
 *
 * `outcome: MEMORY_HIT`, `providerKey: "memory"`, `costMinor: 0` — and the
 * AVOIDED amount frozen at serve time, priced at the primary provider's
 * current rate, exactly as a real spend freezes its own cost. Without the
 * row, the milestone's central claim — a cost reduction — is a belief nobody
 * can evaluate; with the avoided figure recomputed at read time it would be a
 * number that changes when the price does.
 */
export async function recordMemoryServe(args: {
  actorId: string | null;
  actorKind: string;
  entryId: string;
  organizationId?: string;
  unitsServed: number;
}): Promise<void> {
  const provider = await resolveProviderFor("translation");
  const avoidedCostMinor = costOf(args.unitsServed, provider?.pricePerMillionMinor ?? 0);
  await recordModelUsage({
    purpose: "translation",
    providerKey: "memory",
    actorId: args.actorId,
    actorKind: args.actorKind,
    targetType: "entry",
    targetId: args.entryId,
    usage: { units: args.unitsServed, unitKind: "characters" },
    outcome: "MEMORY_HIT",
    avoidedCostMinor,
    ...(args.organizationId ? { organizationId: args.organizationId } : {}),
  });
}

/**
 * What the memory saved over a window (AC 4) — derived from the LEDGER, never
 * from a counter maintained beside it.
 */
export async function memorySavings(
  days: number,
  organizationId: string,
): Promise<{
  windowDays: number;
  serves: number;
  unitsServed: number;
  avoidedByCurrency: { currencyCode: string; avoidedCostMinor: number }[];
}> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  // 🔴 #988: narrowed by the acting organisation, and this is the ONE read of
  // `ModelUsage` that is. The model is declared instance-wide with a stated
  // reason — the spend alerts are measured against the whole bill, and a read a
  // tenant could narrow would let one filter itself out of the month it
  // contributed to. That argument is about the alerts. This is the only
  // TENANT-FACING read on the model, and it was handing a tenant operator every
  // other organisation's translation volume and money.
  //
  // The sibling endpoint one route over already narrows and its description
  // promises it: "there is no parameter that reads another's". A number
  // measured across the instance is also not the number the person reading it
  // wants, which is what their own content's translation saved.
  const rows = await prisma.modelUsage.groupBy({
    by: ["currencyCode"],
    where: {
      outcome: "MEMORY_HIT",
      createdAt: { gte: since },
      ...whereForOrg("own_org", organizationId),
    },
    _count: { _all: true },
    _sum: { units: true, avoidedCostMinor: true },
  });
  return {
    windowDays: days,
    serves: rows.reduce((n, r) => n + r._count._all, 0),
    unitsServed: rows.reduce((n, r) => n + (r._sum.units ?? 0), 0),
    avoidedByCurrency: rows.map((r) => ({
      currencyCode: r.currencyCode,
      avoidedCostMinor: r._sum.avoidedCostMinor ?? 0,
    })),
  };
}

/** The operator read of what the memory holds (paged, scoped to one organisation). */
export async function listMemoryUnits(query: PageRequest & { organizationId?: string }): Promise<{
  units: {
    id: string;
    sourceLocale: string;
    targetLocale: string;
    context: string;
    sourceText: string;
    targetText: string;
    approvedVia: string;
    updatedAt: string;
  }[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const organizationId = query.organizationId ?? ROOT_ORGANIZATION_ID;
  const resolved = resolvePage(query);
  // "own_org" always: the controller passes the operator's own organisation
  // and no query key widens it (AC 7).
  const where = whereForOrg("own_org", organizationId);
  const [rows, total] = await Promise.all([
    prisma.translationUnit.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: resolved.skip,
      take: resolved.take,
    }),
    prisma.translationUnit.count({ where }),
  ]);
  return {
    units: rows.map((u) => ({
      id: u.id,
      sourceLocale: u.sourceLocale,
      targetLocale: u.targetLocale,
      context: u.context,
      sourceText: u.sourceText,
      targetText: u.targetText,
      approvedVia: u.approvedVia,
      updatedAt: u.updatedAt.toISOString(),
    })),
    ...pageMeta(total, resolved),
  };
}

/**
 * Populate the memory from a human's edit of machine-written fields (AC 5).
 *
 * Called by `clearMachineFieldsChangedBy` with the origin rows it is about to
 * clear — but ONLY when the write path declared itself a human edit. The
 * declaration is opt-in and fail-closed on purpose: the translation job and
 * the assist apply both write through `updateEntryForAdmin` with a NAMED
 * operator as the actor, so neither the call path nor the actor can identify
 * a human edit from below. A machine writer that forgets a flag must poison
 * nothing; a human surface that forgets it merely misses an enrichment. The
 * human changing a machine field IS the approval, and the EDITED text is what
 * enters memory — never the machine's own output.
 *
 * Only root-level string fields are stored: a title, a material, a label —
 * exactly the strings the issue names as the repeated spend. A nested block
 * text needs the field-spec machinery to pair source and target reliably, and
 * T61.7's review approval is the path that will carry those.
 *
 * The source text is read from the source sister NOW and verified against the
 * origin row's digest: if the source moved since the translation was made,
 * the pair is stale and is NOT stored — the same by-key rule that governs
 * serving (AC 6).
 *
 * Best-effort by design: this enriches the memory, it is not a policy, and a
 * failure here must never block a person's edit. Errors are logged and
 * swallowed.
 */
export async function captureUnitsFromHumanEdit(args: {
  entryId: string;
  after: Readonly<Record<string, unknown>>;
  clearedOrigins: readonly {
    fieldPath: string;
    sourceLocale: string;
    sourceHash: string;
  }[];
}): Promise<void> {
  try {
    const roots = args.clearedOrigins.filter(
      (o) => !o.fieldPath.includes("[") && !o.fieldPath.includes("#"),
    );
    if (roots.length === 0) return;

    const entry = await prisma.entry.findUnique({
      where: { id: args.entryId },
      select: {
        locale: true,
        translationGroupId: true,
        organizationId: true,
        contentType: { select: { key: true } },
      },
    });
    if (!entry) return;

    // The unit is stamped with the glossary revision it was approved UNDER
    // (T61.2 AC 5): a later glossary change makes it stale rather than letting
    // the memory outvote the glossary forever.
    const glossaryRevision = await glossaryRevisionOf(entry.organizationId);

    for (const origin of roots) {
      const edited = args.after[origin.fieldPath];
      if (typeof edited !== "string" || edited.trim() === "") continue;

      const source = await prisma.entry.findFirst({
        where: {
          translationGroupId: entry.translationGroupId,
          locale: origin.sourceLocale,
          deletedAt: null,
        },
        select: { data: true },
      });
      const sourceText = (source?.data as Record<string, unknown> | null)?.[origin.fieldPath];
      if (typeof sourceText !== "string") continue;
      // The digest pin: a source edited since the translation was made is a
      // different string, and pairing it with this edit would store a lie.
      if (sourceDigestOf(sourceText) !== origin.sourceHash) continue;

      await storeApprovedUnit({
        organizationId: entry.organizationId,
        sourceLocale: origin.sourceLocale,
        targetLocale: entry.locale,
        context: memoryContextFor(entry.contentType.key, origin.fieldPath),
        sourceText,
        targetText: edited,
        approvedVia: "human_edit",
        glossaryRevision,
      });
    }
  } catch (err) {
    logger.error({ err, entryId: args.entryId }, "translation memory capture failed");
  }
}

/**
 * The SAME digest `machine-origin.service.ts` stamps origin rows with —
 * duplicated because importing it here, when machine-origin now imports this
 * file for the capture hook, would close a real two-file cycle. The pin is
 * behavioural: `test/integration/translation-memory.test.ts`'s capture cases
 * only pass while the two digests agree, and capture is deliberately silent on
 * a mismatch — so if machine-origin ever changes its digest, that test is what
 * fails.
 */
function sourceDigestOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}
