import { prisma } from "../../database/prisma.js";
import { schemaState } from "../../data/schema-state.js";
import { latestUpgrade } from "../../data/upgrade-history.js";
import { buildReferenceRegistry } from "../../data/reference/registry.js";
import { buildRecipeRegistry } from "../../recipes/registry.js";
import { slotCatalogue, slotSpecOf } from "../../modules/composition.js";
import { deprecatedUses, extensionPointCatalogue } from "../../modules/extension-points.js";
import type { PointKind, Stability } from "../../modules/extension-point.js";
import type { Composition } from "../../modules/composed.js";
import type { ModuleSelection } from "../../modules/selection.js";
import { buildInfo, releaseParts } from "../../version.js";

/**
 * What this instance is running, for its developer (M74 T74.5, #1149 D7):
 * the build, the schema against it, and what the app composed. Behind
 * `instance:manage` alone, so an operator answers "what is this?" without
 * SSH, and nothing here reaches an anonymous caller.
 */

export interface SystemInfo {
  version: string;
  /**
   * The core release this build carries (M82 T82.6): `version` less any build
   * metadata, so a project's `2.0.0+trial.7` answers `2.0.0`. Null for a
   * development build, which carries no release.
   */
  core: string | null;
  /** A project's build metadata (`trial.7`), or null for the core's own build. */
  build: string | null;
  commit: string;
  buildDate: string | null;
  node: string;
  migrations: {
    /** The newest migration the database has applied, by name: the order they apply in. */
    lastApplied: string | null;
    pending: number;
    /** Applied and not in this build: the database is newer than the code (rollback mode). */
    unknown: number;
    failed: number;
  };
  /** The newest `quarkino upgrade` run, however it ended (M74 T74.8); null before the first. */
  lastUpgrade: {
    fromVersion: string | null;
    toVersion: string;
    status: string;
    startedAt: string;
    finishedAt: string | null;
    /** Where a failed run stopped, and the migration when it was one; the error text is the CLI's. */
    failedPhase: string | null;
    failedMigration: string | null;
    notification: string | null;
  } | null;
  /** The kernel, then each enabled module, with the feature keys it brings (IDEA-70.1, #1169). */
  modules: { id: string; features: string[] }[];
  /**
   * The deprecated extension points this app's units still contribute to, with
   * how many entries name each (M76 T76.7, IDEA-72.2). Empty is the answer an
   * operator wants before an upgrade that removes one.
   */
  deprecatedExtensionPoints: {
    id: string;
    kind: PointKind;
    deprecatedIn: string;
    replacement: string | null;
    uses: number;
    by: string[];
  }[];
}

export async function systemInfo(
  selection: ModuleSelection,
  composition: Composition,
): Promise<SystemInfo> {
  const [state, [last], upgrade] = await Promise.all([
    schemaState(prisma),
    prisma.$queryRaw<{ name: string | null }[]>`
      SELECT max(migration_name) AS name FROM _prisma_migrations
       WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
    latestUpgrade(prisma),
  ]);
  const build = buildInfo();
  return {
    ...build,
    ...releaseParts(build.version),
    node: process.version,
    migrations: {
      lastApplied: last?.name ?? null,
      pending: state.pending.length,
      unknown: state.unknown.length,
      failed: state.failed.length,
    },
    lastUpgrade: upgrade && {
      fromVersion: upgrade.fromVersion,
      toVersion: upgrade.toVersion,
      status: upgrade.status,
      startedAt: upgrade.startedAt.toISOString(),
      finishedAt: upgrade.finishedAt?.toISOString() ?? null,
      failedPhase: upgrade.failedPhase,
      failedMigration: upgrade.failedMigration,
      notification: upgrade.notification,
    },
    modules: selection.units.map((unit) => ({
      id: unit.id,
      features: unit.features.map((feature) => feature.key),
    })),
    deprecatedExtensionPoints: deprecatedUses(composition, selection.units).map((use) => ({
      ...use,
      by: [...use.by],
    })),
  };
}

export interface ExtensionPoint {
  slot: string;
  status: "open" | "planned";
  entry: string;
  definedIn: string;
  task: string;
  /** What this app composed into an open slot, each with its owner; null for a planned one. */
  entries: { key: string; owner: string }[] | null;
}

/**
 * The extension points of the running app (IDEA-72.1, #1199): every slot of
 * the catalogue, the kernel's and those its known modules declare (M76 D76.8),
 * and for each open one what this app composed, a project's modules included.
 * `docs/extension-points.md` is the first-party picture; this is the
 * instance's. Reference data and recipes keep registries of their own, and are
 * read from them.
 */
export function extensionPoints(
  selection: ModuleSelection,
  composition: Composition,
): ExtensionPoint[] {
  const reference = buildReferenceRegistry(selection.units);
  const recipes = buildRecipeRegistry(selection.units);
  const composed = (slot: string) => {
    const spec = slotSpecOf(composition, slot);
    if (!spec) throw new Error(`"${slot}" is catalogued and no spec composes it.`);
    return composition
      .slot<unknown>(spec.slot)
      .owned.map((owned) => ({ key: spec.keyOf(owned.entry), owner: owned.owner }));
  };
  return slotCatalogue(composition).map((info) => ({
    slot: info.slot,
    status: info.status,
    entry: info.entry,
    definedIn: info.definedIn,
    task: info.task,
    entries:
      info.status !== "open"
        ? null
        : info.slot === "referenceData"
          ? reference.definitions.map((definition) => ({
              key: definition.key,
              owner: definition.owner,
            }))
          : info.slot === "recipes"
            ? [...recipes.values()].map(({ recipe, owner }) => ({ key: recipe.id, owner }))
            : composed(info.slot),
  }));
}

export interface CataloguedPoint {
  id: string;
  kind: PointKind;
  owner: string;
  stability: Stability;
  since: string;
  deprecatedIn: string | null;
  replacement: string | null;
}

/**
 * The catalogue as this app knows it (M76 T76.7): every point of every kind,
 * a project's modules' included, with how far each may be relied on.
 */
export function cataloguedPoints(composition: Composition): CataloguedPoint[] {
  return extensionPointCatalogue(composition).map((point) => ({
    id: point.id,
    kind: point.kind,
    owner: point.owner,
    stability: point.stability,
    since: point.since,
    deprecatedIn: point.deprecatedIn ?? null,
    replacement: point.replacement ?? null,
  }));
}
