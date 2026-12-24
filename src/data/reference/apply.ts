import type { PrismaClient } from "../../generated/prisma/client.js";
import {
  checkedRows,
  DEFAULT_REFERENCE_CONTEXT,
  type ReferenceContext,
  type ReferenceDataDefinition,
  type ReferenceFields,
  type ReferenceRow,
} from "./define.js";
import type { KeptForModule } from "./kept.js";
import { canonical, fieldsHash, readLedger, recordCreated, recordLedger } from "./ledger.js";
import { buildVersion } from "../../version.js";

/**
 * Applying reference data: the engine under `syncReferenceData` (M71 T71.2,
 * D-003 decision 2).
 *
 * For each definition, in ONE transaction per definition, and for each row the
 * code declares:
 *
 * | The row today                                      | What the sync does                          | Reported as         |
 * | -------------------------------------------------- | ------------------------------------------- | ------------------- |
 * | absent, never written                              | creates it                                  | `created`           |
 * | absent, and the ledger says the sync wrote it      | nothing: an operator deleted it             | `deletedByOperator` |
 * | a `converge` field differs from the code           | writes that field, whatever else was edited | `converged`         |
 * | `default` fields as the sync last wrote them       | moves them to the newer default, if any     | `defaultUpdated`    |
 * | `default` fields edited since                      | nothing                                     | `customised`        |
 * | nothing differs                                    | nothing, not even a ledger write            | `unchanged`         |
 *
 * A row the code stops declaring is left as it is. Removing reference data
 * is a migration's decision, never a sync's.
 *
 * A definition that throws is rolled back alone. The ones before it stand,
 * the ones that depend on it are skipped, and the report is not `ok`, which
 * the command turns into a non-zero exit: Medusa shipped a migrate command
 * that exited 0 when a data script failed (medusa#17033), and the deploy that
 * ran it believed it.
 *
 * It lives apart from `sync.ts` because choosing WHICH definitions run means
 * reading every module's manifest, and a manifest imports its module's
 * routes and workers: the whole app. Code that already holds the definitions
 * it wants applies them from here without loading any of that. The test
 * reset is that code (T71.11): it restores the inventory vocabulary and the
 * numbering series before every test, and the app would triple what it costs
 * a test file that never builds one.
 */

export interface DefinitionReport {
  definition: string;
  owner: string;
  /** How many rows the code declares. */
  rows: number;
  created: string[];
  converged: string[];
  defaultUpdated: string[];
  customised: string[];
  deletedByOperator: string[];
  unchanged: string[];
}

export interface SyncReport {
  /** The definitions that ran, in the order they ran. */
  definitions: DefinitionReport[];
  failed: Array<{ definition: string; error: string; cause?: unknown }>;
  /** Not run, because a definition they depend on failed or was skipped. */
  skipped: Array<{ definition: string; because: string }>;
  ok: boolean;
  /**
   * What the database keeps for the modules this instance does not run
   * (M72 T72.3): `syncReferenceData` fills it; applying definitions alone
   * does not know the selection.
   */
  kept?: KeptForModule[];
}

/** Long enough for the division tree, which is thousands of rows in one transaction. */
const TRANSACTION = { maxWait: 10_000, timeout: 120_000 } as const;

const differs = (a: unknown, b: unknown) => canonical(a) !== canonical(b);

function pick(fields: ReferenceFields, names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(names.map((name) => [name, fields[name]]));
}

async function applyDefinition(
  client: PrismaClient,
  definition: ReferenceDataDefinition,
  context: ReferenceContext,
  version: string,
): Promise<DefinitionReport> {
  return client.$transaction(async (tx) => {
    const rows = checkedRows(definition, await definition.rows(context, tx));
    const existing = await definition.store.read(
      tx,
      rows.map((row) => row.key),
    );
    const ledger = await readLedger(tx, definition.key);
    const report: DefinitionReport = {
      definition: definition.key,
      owner: definition.owner,
      rows: rows.length,
      created: [],
      converged: [],
      defaultUpdated: [],
      customised: [],
      deletedByOperator: [],
      unchanged: [],
    };
    const record = (rowKey: string, hash: string | null, known: boolean) =>
      recordLedger(
        tx,
        { definition: definition.key, owner: definition.owner, rowKey, hash, version },
        known,
      );

    const toCreate: ReferenceRow[] = [];
    for (const row of rows) {
      const current = existing.get(row.key);
      const entry = ledger.get(row.key);
      const wanted = fieldsHash(row.fields, definition.default);

      if (!current) {
        if (entry) {
          report.deletedByOperator.push(row.key);
          continue;
        }
        toCreate.push(row);
        continue;
      }

      const patch = pick(
        row.fields,
        definition.converge.filter((field) => differs(current[field], row.fields[field])),
      );
      if (Object.keys(patch).length > 0) report.converged.push(row.key);

      const now = fieldsHash(current, definition.default);
      // A row the ledger has never seen, which its table vouches is untouched,
      // is treated as written by the sync: a newer default applies to it.
      const known =
        entry ??
        (definition.store.pristine?.(current) ? { rowKey: row.key, hash: now } : undefined);
      if (now === wanted) {
        // Already what the code wants. Remember it, so a later default can move it.
        if (!entry || entry.hash !== wanted) await record(row.key, wanted, entry !== undefined);
      } else if (known?.hash != null && now === known.hash) {
        // Untouched since the sync wrote it: the newer default applies.
        Object.assign(
          patch,
          pick(
            row.fields,
            definition.default.filter((field) => differs(current[field], row.fields[field])),
          ),
        );
        await record(row.key, wanted, entry !== undefined);
        report.defaultUpdated.push(row.key);
      } else {
        // Edited since, or there before the ledger with other values: the
        // sync never wrote these, so it never overwrites them.
        if (!entry) await record(row.key, null, false);
        report.customised.push(row.key);
      }

      if (Object.keys(patch).length > 0) await definition.store.update(tx, row.key, patch);
      if (
        !report.converged.includes(row.key) &&
        !report.defaultUpdated.includes(row.key) &&
        !report.customised.includes(row.key)
      ) {
        report.unchanged.push(row.key);
      }
    }
    // Created last, in declaration order, so a store that resolves a parent
    // by its key (the division tree) finds it, and in one call when it can.
    let kept = new Set<string>();
    if (definition.store.createMany && toCreate.length > 0) {
      const created = await definition.store.createMany(tx, toCreate);
      if (created) kept = new Set(created.kept);
    } else {
      for (const row of toCreate) await definition.store.create(tx, row);
    }
    await recordCreated(
      tx,
      toCreate.map((row) => ({
        definition: definition.key,
        owner: definition.owner,
        rowKey: row.key,
        // A row the store took over rather than made is the operator's: never ours to move.
        hash: kept.has(row.key) ? null : fieldsHash(row.fields, definition.default),
        version,
      })),
    );
    report.created.push(...toCreate.filter((row) => !kept.has(row.key)).map((row) => row.key));
    report.customised.push(...toCreate.filter((row) => kept.has(row.key)).map((row) => row.key));
    return report;
  }, TRANSACTION);
}

export interface ApplyOptions {
  /**
   * The install's inputs. Default: what bootstrap recorded (T71.6), or D71.5's
   * on an instance that has not been bootstrapped.
   */
  context?: ReferenceContext;
  /** The release recorded in the ledger. Default: the build's (`src/version.ts`), else a development marker. */
  version?: string;
}

/**
 * The inputs this instance was bootstrapped with, or D71.5's defaults on one
 * that has not been. Every sync not told a context reads them, so an upgrade
 * keeps the site name and currency the install chose: a default written from
 * them moves only if the inputs did, and they are recorded once.
 */
export async function installedContext(client: PrismaClient): Promise<ReferenceContext> {
  const record = await client.instanceBootstrap.findFirst({
    select: { siteName: true, defaultLocale: true, baseCurrency: true },
  });
  return record ?? DEFAULT_REFERENCE_CONTEXT;
}

/**
 * Apply `definitions`, in the order given.
 *
 * A dependency outside the list is assumed applied, the way `only` assumes it.
 * One inside the list must come before what depends on it, and a list that
 * has it after is refused before anything is written: running it second would
 * apply the dependant against rows that are not there yet.
 */
export async function applyReferenceData(
  client: PrismaClient,
  definitions: readonly ReferenceDataDefinition[],
  options: ApplyOptions = {},
): Promise<SyncReport> {
  const position = new Map(definitions.map((definition, index) => [definition.key, index]));
  for (const [index, definition] of definitions.entries()) {
    const later = definition.dependsOn.find(
      (dependency) => (position.get(dependency) ?? -1) > index,
    );
    if (later) {
      throw new Error(
        `Reference data "${definition.key}" is listed before "${later}", which it depends on.`,
      );
    }
  }
  const context = options.context ?? (await installedContext(client));
  const version = options.version ?? buildVersion();

  const report: SyncReport = { definitions: [], failed: [], skipped: [], ok: true };
  const broken = new Set<string>();
  for (const definition of definitions) {
    const blocker = definition.dependsOn.find((dependency) => broken.has(dependency));
    if (blocker) {
      broken.add(definition.key);
      report.skipped.push({ definition: definition.key, because: blocker });
      continue;
    }
    let applied: DefinitionReport;
    try {
      applied = await applyDefinition(client, definition, context, version);
      report.definitions.push(applied);
    } catch (error) {
      broken.add(definition.key);
      report.failed.push({
        definition: definition.key,
        error: error instanceof Error ? error.message : String(error),
      });
      // The error itself, for a caller that answers one kind of failure in its
      // own way (a pack's conflicts). Not enumerable, so a report compares and
      // serialises as it always has.
      Object.defineProperty(report.failed.at(-1)!, "cause", { value: error, enumerable: false });
      continue;
    }
    const updated = [...new Set([...applied.converged, ...applied.defaultUpdated])];
    if (!definition.store.afterCommit || applied.created.length + updated.length === 0) continue;
    try {
      await definition.store.afterCommit(client, { created: applied.created, updated });
    } catch (error) {
      // The rows are committed and correct, so what depends on them still
      // runs; the report says what did not happen after them.
      const message = error instanceof Error ? error.message : String(error);
      report.failed.push({
        definition: definition.key,
        error: `${message} (the rows were written; what runs after them did not)`,
      });
    }
  }
  report.ok = report.failed.length === 0 && report.skipped.length === 0;
  return report;
}

/** Throw when a sync did not complete, naming every definition that failed or was skipped. */
export function assertSynced(report: SyncReport): void {
  if (report.ok) return;
  const lines = [
    ...report.failed.map((failure) => `  ✖ ${failure.definition}: ${failure.error}`),
    ...report.skipped.map((skip) => `  – ${skip.definition}: skipped, it needs ${skip.because}`),
  ];
  throw new Error(`Reference data did not sync:\n${lines.join("\n")}`);
}
