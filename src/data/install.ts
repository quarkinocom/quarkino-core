import {
  stampStorageLocations,
  type StampReport,
} from "../services/storage/storage-backfill.service.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import type { ModuleChoice, ModuleSelection } from "../modules/selection.js";
import { applyRecipe, describeError, type ApplyReport } from "../recipes/engine.js";
import { loadFirstPartyRecipe } from "../recipes/first-party.js";
import type { Recipe } from "../recipes/types.js";
import { liveGrantFilter } from "../services/authz/grant-expiry.js";
import { provisionInstanceSecrets } from "../services/settings/ensure-secret.js";
import { scrubSecretSettingHistory } from "../services/history/scrub-secrets.js";
import { DEFAULT_REFERENCE_CONTEXT, type ReferenceContext } from "./reference/define.js";
import { assertSynced, syncReferenceData, type SyncReport } from "./reference/sync.js";
import { bootstrapInstance, type BootstrapResult } from "./bootstrap/bootstrap.js";
import type { BootstrapInputs } from "./bootstrap/inputs.js";
import { assertSchemaCurrent } from "./schema-state.js";
import { buildVersion } from "../version.js";

export {
  MIGRATIONS_DIR,
  assertSchemaCurrent,
  schemaState,
  type SchemaState,
} from "./schema-state.js";

/**
 * The two ways data reaches an instance (M71 T71.10, D-003), which M74's CLI
 * wraps. Both check the schema first and never migrate: running migrations is
 * the deploy's step, before either.
 *
 * - `installInstance`: bootstrap (the root organisation, the reference data
 *   and the first accounts, once), the instance's secrets, then the recipes
 *   asked for, in order.
 * - `upgradeInstance`: the reference data and the instance's secrets, and
 *   nothing else. No recipe runs and no account is created or changed. An
 *   instance installed before bootstrap was recorded is adopted first, so the
 *   sync keeps what it has.
 *
 * 🔒 The secrets are minted where absent and never replaced (the white-label
 * rule: every instance generates its own), on upgrade as well, so a secret a
 * later release adds exists from that release on. Only their keys are
 * reported.
 *
 * A failure stops at its phase and names it, with what the earlier phases
 * reported.
 */

export type InstallPhase =
  "schema" | "adopt" | "bootstrap" | "sync" | "secrets" | "storage" | `recipe:${string}`;

export class InstallFailedError extends Error {
  constructor(
    readonly phase: InstallPhase,
    readonly reason: string,
    /** What the phases before the failing one did. */
    readonly report: Readonly<Record<string, unknown>>,
    cause?: unknown,
  ) {
    super(`${phase}: ${reason}`, { cause });
    this.name = "InstallFailedError";
  }
}

/** Run a phase, and turn its failure into one that names it. */
async function phase<T>(
  name: InstallPhase,
  report: Readonly<Record<string, unknown>>,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new InstallFailedError(name, describeError(error), report, error);
  }
}

async function sync(
  client: PrismaClient,
  options: { modules?: ModuleChoice | ModuleSelection; version?: string },
): Promise<SyncReport> {
  const report = await syncReferenceData(client, {
    ...(options.modules !== undefined ? { modules: options.modules } : {}),
    ...(options.version !== undefined ? { version: options.version } : {}),
  });
  assertSynced(report);
  return report;
}

export interface InstallOptions {
  /** The first accounts and the site's name, locale and currency (T71.6). */
  bootstrap: BootstrapInputs;
  /** Recipes applied after bootstrap, in order: a first-party id, or a recipe read from a file. */
  recipes?: ReadonlyArray<string | Recipe>;
  /** Input values, by recipe id. */
  inputs?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** The modules the instance runs. Default: what `QUARKINO_MODULES` selects. */
  modules?: ModuleChoice | ModuleSelection;
  /** Apply a demo recipe in production. */
  allowDemo?: boolean;
  nodeEnv?: string;
  version?: string;
  /** Where this build's migrations are. Default: `MIGRATIONS_DIR`. */
  migrations?: string;
}

export interface InstallReport {
  bootstrap: BootstrapResult;
  /** The sync an already-bootstrapped instance got instead of bootstrap's; null otherwise. */
  sync: SyncReport | null;
  /** The keys of the secrets this run generated; never their values. */
  secretsGenerated: string[];
  /** The storage state seeded, and any rows stamped with their location (#158). */
  storage: StampReport;
  recipes: ApplyReport[];
}

/**
 * Install: the schema check, bootstrap, then the recipes. On an instance
 * bootstrapped already, bootstrap is a reported no-op and the reference data
 * is synced as an upgrade would; the recipes still run, and a recipe applied
 * before changes nothing.
 *
 * 🔒 A password bootstrap or a recipe generated is in the report, once.
 * Recipes run on the application's client (`DATABASE_URL`), as the admin API
 * does; `client` must name the same database.
 */
/**
 * A recipe's inputs, with the site's name the installer gave as its `siteName`
 * when it declares one and was not given its own (#192). Without it, an
 * install named "Acme" wrote the recipe's placeholder, "Example Company", as
 * the site's title, its header and its copyright line. An install that names
 * no site keeps the recipe's default.
 */
function withSiteName(
  recipe: Recipe,
  given: Readonly<Record<string, unknown>> | undefined,
  bootstrap: BootstrapInputs,
): Readonly<Record<string, unknown>> | undefined {
  const name = bootstrap.site?.name?.trim();
  const declared = recipe.inputs?.siteName;
  if (!name || declared?.type !== "string" || (given && "siteName" in given)) return given;
  return { ...given, siteName: name };
}

export async function installInstance(
  client: PrismaClient,
  options: InstallOptions,
): Promise<InstallReport> {
  const done: Record<string, unknown> = {};
  await phase("schema", done, () => assertSchemaCurrent(client, options.migrations));
  const bootstrap = await phase("bootstrap", done, () =>
    bootstrapInstance(client, options.bootstrap, {
      ...(options.modules !== undefined ? { modules: options.modules } : {}),
      ...(options.version !== undefined ? { version: options.version } : {}),
    }),
  );
  done.bootstrap = bootstrap;
  const synced = bootstrap.alreadyBootstrapped
    ? await phase("sync", done, () => sync(client, options))
    : null;
  done.sync = synced;
  const { generated } = await phase("secrets", done, () => provisionInstanceSecrets());
  done.secretsGenerated = generated;
  // Where new objects go, seeded from the environment (#158); a re-run of
  // install on a used database stamps its unstamped rows like an upgrade.
  const storage = await phase("storage", done, () => stampStorageLocations(client));
  done.storage = storage;

  const recipes: ApplyReport[] = [];
  done.recipes = recipes;
  for (const named of options.recipes ?? []) {
    const id = typeof named === "string" ? named : named.id;
    const applied = await phase(`recipe:${id}`, done, async () => {
      const recipe = typeof named === "string" ? loadFirstPartyRecipe(named) : named;
      if (!recipe) throw new Error(`no first-party recipe "${id}"`);
      const inputs = withSiteName(recipe, options.inputs?.[id], options.bootstrap);
      return applyRecipe(recipe, {
        ...(options.modules !== undefined ? { modules: options.modules } : {}),
        ...(inputs ? { inputs } : {}),
        ...(options.allowDemo !== undefined ? { allowDemo: options.allowDemo } : {}),
        ...(options.nodeEnv !== undefined ? { nodeEnv: options.nodeEnv } : {}),
      });
    });
    recipes.push(applied);
  }
  return { bootstrap, sync: synced, secretsGenerated: generated, storage, recipes };
}

export interface Adoption {
  ownerId: string;
  context: ReferenceContext;
}

/**
 * Record an instance installed before bootstrap was (the seed's installs), so
 * the sync keeps the context it actually has rather than D71.5's defaults:
 * an instance that replaced `EUR` with `IRT` must not get `EUR` back. Its
 * oldest active `super_admin` is its owner; with none, there is no instance
 * here to adopt, and install is what it needs.
 *
 * Once: the record's single id makes a concurrent adoption a no-op.
 */
async function adoptIfUnrecorded(client: PrismaClient, version: string): Promise<Adoption | null> {
  if (await client.instanceBootstrap.findFirst({ select: { id: true } })) return null;
  const grant = await client.roleAssignment.findFirst({
    where: { role: { key: "super_admin" }, user: { deletedAt: null }, ...liveGrantFilter() },
    orderBy: { user: { createdAt: "asc" } },
    select: { user: { select: { id: true, createdAt: true } } },
  });
  if (!grant) {
    throw new Error(
      "This database has no instance to upgrade: nothing recorded a bootstrap and nobody is a " +
        "super_admin. Install it instead.",
    );
  }
  // The instance's own rows, read raw: this is the instance, before any
  // organisation's overlay.
  const settings = await client.setting.findMany({
    where: { key: { in: ["site_title", "i18n_default_locale"] } },
    select: { key: true, value: true },
  });
  const valueOf = (key: string) => {
    const value = settings.find((setting) => setting.key === key)?.value;
    return typeof value === "string" && value.trim() ? value : null;
  };
  const currency = await client.currency.findFirst({
    where: { isDefault: true },
    select: { code: true },
  });
  const context: ReferenceContext = {
    siteName: valueOf("site_title") ?? DEFAULT_REFERENCE_CONTEXT.siteName,
    defaultLocale: valueOf("i18n_default_locale") ?? DEFAULT_REFERENCE_CONTEXT.defaultLocale,
    baseCurrency: currency?.code ?? DEFAULT_REFERENCE_CONTEXT.baseCurrency,
  };
  await client.instanceBootstrap.upsert({
    where: { id: "instance" },
    update: {},
    // When the instance got its owner: the closest thing to an install date it kept.
    create: { ownerId: grant.user.id, ...context, version, bootstrappedAt: grant.user.createdAt },
  });
  return { ownerId: grant.user.id, context };
}

export interface UpgradeOptions {
  modules?: ModuleChoice | ModuleSelection;
  version?: string;
  migrations?: string;
}

export interface UpgradeReport {
  /** Set when this run recorded an instance installed before bootstrap was. */
  adopted: Adoption | null;
  sync: SyncReport;
  /** The keys of the secrets this run generated; never their values. */
  secretsGenerated: string[];
  /** History fields of secret settings whose recorded values were removed (F-038). */
  secretHistoryScrubbed: number;
  /** Where stored objects were found to live, and how many rows learned it (#158). */
  storage: StampReport;
}

/** Upgrade: the schema check, adoption if it is owed, the reference data, the secrets. */
export async function upgradeInstance(
  client: PrismaClient,
  options: UpgradeOptions = {},
): Promise<UpgradeReport> {
  const done: Record<string, unknown> = {};
  await phase("schema", done, () => assertSchemaCurrent(client, options.migrations));
  const version = options.version ?? buildVersion();
  const adopted = await phase("adopt", done, () => adoptIfUnrecorded(client, version));
  done.adopted = adopted;
  const synced = await phase("sync", done, () => sync(client, { ...options, version }));
  done.sync = synced;
  const { generated } = await phase("secrets", done, () => provisionInstanceSecrets());
  done.secretsGenerated = generated;
  const secretHistoryScrubbed = await phase("secrets", done, () =>
    scrubSecretSettingHistory(client),
  );
  done.secretHistoryScrubbed = secretHistoryScrubbed;
  // Every stored object's row names its location (#158): after the secrets,
  // because nothing before needs it, and last, because it is the one phase
  // that asks object storage something and may refuse on its answer.
  const storage = await phase("storage", done, () => stampStorageLocations(client));
  return { adopted, sync: synced, secretsGenerated: generated, secretHistoryScrubbed, storage };
}
