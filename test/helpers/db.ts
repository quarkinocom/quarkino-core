import {
  ROOT_ORGANIZATION_ID,
  ROOT_ORGANIZATION_KEY,
} from "../../src/services/organization/constants.js";
import { prisma } from "../../src/database/prisma.js";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { systemPolicies } from "../../src/services/media/policy-defaults.js";
import { resetMediaStorage } from "../../src/lib/storage/s3-storage.js";
import {
  stockLocations,
  stockReasons,
  unitsOfMeasure,
} from "../../src/services/inventory/reference-data.js";
import { numberingSeries } from "../../src/services/numbering/reference-data.js";
import { CLAIM_REFERENCE_DATA } from "../../src/services/order/claim/reference-data.js";
import { bustClaimWorkflowCache } from "../../src/services/order/claim/claim-workflow.service.js";
import { bustWorkflowCache } from "../../src/services/order/workflow/workflow.service.js";
import { bustCurrencyConfigCache } from "../../src/lib/cache/currency-cache.js";
import { bustFeatureStatesCache } from "../../src/lib/cache/feature-flags-cache.js";
import { bustSaleRulesCache } from "../../src/lib/cache/sale-rules-cache.js";
import { bustLocaleConfigCache } from "../../src/lib/cache/locale-cache.js";
import { bustAllEntityTranslations } from "../../src/lib/cache/translation-cache.js";
import {
  APPEND_ONLY,
  RESTARTED_SEQUENCES,
  catalogue,
  CORRECTED_IN_PLACE,
  deletionOrder,
  foreignKeys,
  truncateClosure,
} from "./db-reset-plan.js";
import { bustCatalogFacets } from "../../src/lib/cache/catalog-facets-cache.js";
import { syncReference } from "./reference.js";

/**
 * Re-exports the app's real Prisma singleton. In the test process
 * `DATABASE_URL` points at the dedicated test database (see vitest.config.ts),
 * so this is the same client the code under test uses — no mock, no second
 * connection pool.
 */
export { prisma };

/**
 * Tables the reset must NOT empty, each with the reason it survives (#684).
 *
 * This map is the ONLY hand-written part of the reset. Everything else is
 * derived from the database's own catalogue, because a list of table names
 * typed into a source file is a claim about the schema and only the schema is
 * entitled to make one — which is how `notification_receipts`, a table with no
 * foreign key by design, leaked into every file after the one that wrote it.
 *
 * An exclusion is a decision somebody has to defend, so it carries its reason
 * here rather than in a comment somewhere above it.
 */
export const NEVER_TRUNCATED = new Map<string, string>([
  [
    "_prisma_migrations",
    "Prisma's own ledger of which migrations have been applied. Emptying it would make the next " +
      "`migrate deploy` replay every migration against a database that already has them.",
  ],
  [
    "upload_policies",
    "a migration-written invariant AND mutable data, which is the trap (M36 T36.1a). Every upload " +
      "path resolves a policy, so a truncated table is a database in which no upload can be " +
      "accepted at all — and a test that loosens `default` to accept any type is changing a rule " +
      "the next file inherits. The reset restores each system policy to its DECLARED state below " +
      "and drops any policy a test created, rather than merely leaving them standing.",
  ],
]);

/**
 * A table name safe to interpolate into DDL.
 *
 * The names come from `pg_class`, not from a caller, so this cannot fire on
 * anything an attacker controls — it is here so that the one place this file
 * builds SQL by concatenation refuses to do so on anything surprising, rather
 * than trusting that the catalogue only ever holds ordinary identifiers.
 */
const SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]*$/;

/**
 * Every ordinary table in the `public` schema, minus the exclusions above.
 *
 * Read from the catalogue on each reset rather than cached: a cached list is a
 * claim about the schema one step removed, and the whole point of #684 is that
 * the reset must be right about a table nobody told it about. The read is a
 * single index scan and is not measurable beside the `TRUNCATE` it feeds — see
 * the before/after numbers on the merge request.
 */
export async function truncatedTableNames(): Promise<string[]> {
  return resettable(await catalogue()).map((row) => row.name);
}

/**
 * The catalogue rows a reset is responsible for, with the exclusions applied
 * and the identifiers checked.
 *
 * The one place the two questions — "which tables must a reset account for" and
 * "which of them hold rows" — are answered from, so they cannot disagree.
 */
function resettable(rows: { name: string; nonEmpty: boolean }[]): typeof rows {
  const kept = rows.filter((row) => !NEVER_TRUNCATED.has(row.name));
  const unsafe = kept.filter((row) => !SAFE_IDENTIFIER.test(row.name));
  if (unsafe.length > 0) {
    throw new Error(
      `refusing to build a reset over unexpected table names: ${unsafe.map((r) => r.name).join(", ")}`,
    );
  }
  // A derivation that matches nothing would empty nothing and report a green
  // reset — the "green that means not measured" shape. Refuse instead.
  if (kept.length === 0) {
    throw new Error(
      "the reset derived no tables to empty. Has `migrate deploy` run against this database?",
    );
  }
  return kept;
}

/**
 * Wipes every table an integration test could touch, back to a clean slate.
 *
 * It empties **what holds rows**, not the whole schema (#30). Truncating all
 * 180 tables cost 204 ms of a 224 ms reset and was paid in full whether a test
 * wrote to one table or a hundred; deleting the ten or so a test actually
 * dirtied costs about 7 ms. `db-reset-plan.ts` carries the reasoning, the two
 * strategies that were rejected, and the measurements.
 *
 * The property is unchanged: after this returns, the next test sees none of the
 * previous one's rows. What changed is how much work that takes.
 */
export async function resetDatabase(): Promise<void> {
  // The order workflow is cached in process (M29 T29.13); truncating its tables
  // without dropping that copy would leave the next test reading a graph whose
  // rows no longer exist.
  bustWorkflowCache();
  // The Redis-backed registries (currency, feature flags, sale rules, locale)
  // are shared across test FILES that use the real Redis, so a value one file
  // cached could otherwise survive into the next and make a fresh row invisible
  // (e.g. a stale "no EUR" currency config 404-ing a wallet create). Flush them
  // to a clean slate on every reset so a run is order-independent.
  await Promise.all([
    bustCurrencyConfigCache(),
    bustFeatureStatesCache(),
    bustSaleRulesCache(),
    bustLocaleConfigCache(),
    // Translations are cached per entity, and an EMPTY bundle counts as cached
    // — so a test that reads before another writes would make the write
    // invisible. Found the hard way (M35 T35.3c).
    bustAllEntityTranslations(),
    // The storefront's facet counts (#1138): a test's products are gone after
    // a reset, and a sidebar counted over them must go too.
    bustCatalogFacets(),
  ]);
  // Which tables hold rows, asked of the DATABASE rather than tracked from what
  // the ORM was told to write. That is what makes a trigger's row visible here:
  // `users_enrol_in_root_organization` writes a `memberships` row no
  // application code touches, and it turns up in this list exactly like any
  // other (#30 AC4).
  const dirty = resettable(await catalogue())
    .filter((row) => row.nonEmpty && !CORRECTED_IN_PLACE.includes(row.name))
    .map((row) => row.name);
  const edges = await foreignKeys();
  // The append-only ledgers refuse a DELETE, so they are truncated — but only
  // when one of them actually holds a row, because a TRUNCATE costs the same
  // whether or not there is anything to empty and most tests never write a
  // stock movement or issue an invoice. `truncateClosure` carries the tables
  // that have to go in the same statement.
  const truncated = dirty.some((table) => APPEND_ONLY.has(table)) ? truncateClosure(edges) : [];
  if (truncated.length > 0) {
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${truncated.map((table) => `"${table}"`).join(", ")};`,
    );
  }
  const deleted = deletionOrder(
    dirty.filter((table) => !truncated.includes(table)),
    edges,
  );
  if (deleted.length > 0) {
    await prisma.$executeRawUnsafe(deleted.map((t) => `DELETE FROM "${t}";`).join(" "));
  }
  // A table emptied by DELETE keeps its counter where the last test left it.
  // Only for a table that was written to: a restart is a statement too.
  const restarted = dirty.flatMap((table) => {
    const backed = RESTARTED_SEQUENCES.get(table);
    return backed ? [`ALTER SEQUENCE "${backed.sequence}" RESTART;`] : [];
  });
  if (restarted.length > 0) await prisma.$executeRawUnsafe(restarted.join(" "));
  // The root organisation is corrected rather than emptied, because the
  // database refuses to let it go: `organizations_forbid_root_delete` is a
  // row-level trigger that `TRUNCATE` never fired and `DELETE` does. The
  // non-root organisations go, and every one of their 22 child tables is
  // `ON DELETE CASCADE` or `SET NULL`, so nothing is stranded.
  await prisma.organization.deleteMany({ where: { isRoot: false } });
  // `roles` and `role_capabilities` are emptied above and are deliberately
  // NOT restored here, unlike the five invariants below them (M50 T50.1,
  // D50.13). The asymmetry is real and it is a choice: `actors.ts`'s
  // `ensureSystemRole` mints exactly the role a test asked for, so no test ever
  // starts holding ambient privilege it did not name. Restoring the five system
  // roles here would take that away from every test in the suite to fix
  // nothing — #552's foreign key bites at MIGRATION time, which is long past by
  // the time a reset runs.
  //
  // Profile fields create real indexes (M35 T34.5a), and neither TRUNCATE nor
  // DELETE undoes DDL — so a `unique` field declared by one test would keep constraining
  // `users` in every test after it, in a file that never mentions it. The reset
  // owns the schema a test changed, not only the rows.
  await prisma.$executeRawUnsafe(`
    DO $$
    DECLARE leftover text;
    BEGIN
      FOR leftover IN
        SELECT indexname FROM pg_indexes
        WHERE tablename = 'users' AND indexname LIKE 'users_profile_%_unique_idx'
      LOOP
        EXECUTE format('DROP INDEX IF EXISTS %I', leftover);
      END LOOP;
    END $$;
  `);

  // The system upload policies are an invariant too (M36 T36.1a): the migration
  // writes them, every upload path resolves one, and truncating the table would
  // leave a database in which no upload can be accepted at all.
  //
  // But they are MUTABLE data as well as an invariant, and that is the trap. A
  // test that loosens `default` to accept any type is changing a rule the next
  // file inherits, in a table the TRUNCATE above does not touch — so the reset
  // restores each one to its declared state rather than merely leaving it
  // standing, and drops any policy a test created. A policy a module declares
  // is synced as a system one (M81 T81.19), so "a test created it" is no
  // longer the same as "it is not a system policy": whatever is not one of
  // the kernel's own goes, or a module composed in one file would leave its
  // row to every file after it.
  await prisma.uploadPolicy.deleteMany({
    where: {
      OR: [{ isSystem: false }, { key: { notIn: systemPolicies().map((spec) => spec.key) } }],
    },
  });
  // Units of measure are an INVARIANT too (M38 T38.1a), on the upload-policy
  // precedent directly below. `piece` is written by the MIGRATION rather than
  // by an install, because the T38.1b backfill needs a unit to point at before
  // anything else has run — so a database without it is one where no product
  // can be stocked at all, which no real instance ever looks like. Restored
  // rather than exempted from the truncate, so a test that adds a unit still
  // starts from a known set.
  //
  // The document-numbering series are an invariant on the same footing (M40
  // T40.4a): an instance with no series cannot issue an invoice at all, and
  // every fiscal document allocates from one. Restored rather than exempted, so
  // a test that reconfigures a series still starts from the installed
  // arrangement.
  //
  // All of them through the reference-data sync, which is how an install
  // writes them (M71 T71.11), so the ledger holds what an instance's would.
  await syncReference(unitsOfMeasure, stockReasons, numberingSeries);

  for (const spec of systemPolicies()) {
    // `fa` is seed copy for the translation store, not a column on the row.
    const { kindMaxBytes, renditionSet, fa, ...rest } = spec;
    void fa;
    const row = {
      // No declaration names a location, and a migration that activates one
      // repoints every rule that named the old (#158 C): restored explicitly, or
      // the next file's uploads go to a location only the previous file configured.
      storageTarget: null,
      ...rest,
      isSystem: true,
      kindMaxBytes: kindMaxBytes as Prisma.InputJsonValue,
      renditionSet: renditionSet as unknown as Prisma.InputJsonValue,
    };
    await prisma.uploadPolicy.upsert({ where: { key: spec.key }, update: row, create: row });
  }

  // The root organisation is an INVARIANT, not seed data: the migration
  // guarantees no user exists outside an organisation, which is what lets every
  // code path skip the "when there is none" branch (M33 T33.4a). It is no
  // longer removed and recreated — the delete above spares it — so this is an
  // upsert that costs nothing when the row is already right and puts it back on
  // a database that somehow lost it.
  await prisma.organization.upsert({
    where: { id: ROOT_ORGANIZATION_ID },
    update: { key: ROOT_ORGANIZATION_KEY, name: "Root", isRoot: true },
    create: { id: ROOT_ORGANIZATION_ID, key: ROOT_ORGANIZATION_KEY, name: "Root", isRoot: true },
  });

  // The default stock location belongs to an organisation, so it is restored
  // AFTER the root one and not beside the units above (M38 T38.3a, D38.3). Its
  // migration writes one per organisation for the same reason the `piece` unit
  // is written there: T38.3b's ledger column is NOT NULL from its first row.
  await syncReference(stockLocations);

  // The storage configuration lives in the tables just emptied, and a copy of it
  // in memory (#158). An app built before its file's first reset loaded the
  // previous file's copy, naming locations only that file configured; forgotten
  // here, every location resolves from this file's environment until it says
  // otherwise.
  resetMediaStorage();
}

/**
 * Install the default order workflow (M29 T29.13). Any test that moves an order
 * needs it — states and transitions are DATA now, so an empty workflow means an
 * order with nowhere to go.
 */
export async function seedOrderWorkflowForTest(): Promise<void> {
  // Imported here, not above: checking the graph registers every built-in
  // effect handler, which loads the services they call, and most files that
  // reset the database never move an order.
  const { orderStates, orderTransitions } =
    await import("../../src/services/order/reference-data.js");
  await syncReference(orderStates, orderTransitions);
  bustWorkflowCache();
}

/**
 * Install the default return process (M40 T40.1a). Any test that raises a claim
 * needs it — the states, the transitions and the reason vocabulary are DATA, so
 * an empty workflow means a claim with nowhere to go and no reason to give.
 *
 * Deliberately NOT part of `resetDatabase`: the order workflow is opt-in for the
 * same reason, and a suite that never touches returns should not pay for six
 * states and five reasons on every single reset.
 */
export async function seedClaimWorkflowForTest(): Promise<void> {
  await syncReference(...CLAIM_REFERENCE_DATA);
  bustClaimWorkflowCache();
}
