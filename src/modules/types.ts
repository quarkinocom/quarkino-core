import type { FastifyInstance, FastifyPluginAsync, FastifyPluginCallback } from "fastify";
import type { Worker } from "bullmq";
import type { FeatureDefinition } from "../services/features/types.js";
import type { JobHandler } from "../lib/queue/job-handlers.js";
import type { Contributions } from "./contributions.js";
import type { Composition } from "./composed.js";

/**
 * The shape of a module manifest (M70 T70.2; decisions in
 * `docs/decisions/D-002-extension-model.md`).
 *
 * A manifest is plain data plus plain imports: no discovery, no container, no
 * folder scan (OD9). It lists what a module owns: the API registers its routes
 * from it (T70.4), and the worker starts its workers and installs its
 * schedules from it (T70.5).
 */

/** A route plugin in either the sync-callback or async style (both `register`-able). */
export type RoutePlugin = FastifyPluginCallback | FastifyPluginAsync;

/**
 * Where a route group is registered. A scope is an encapsulation CONTEXT, not a
 * path prefix (D-002 decision 6): an `admin` group registers inside the
 * kernel's `/admin` plugin, which carries the step-up wall, and a `service`
 * group inside its `/service` plugin, which carries the key (M81 T81.13).
 */
export type RouteScope = "public" | "me" | "admin" | "service";

export interface RouteGroup {
  scope: RouteScope;
  /**
   * The prefix the group is registered under, in its scope's context. `public`
   * and `me` groups register at the root, so theirs is whole (`/me/orders`);
   * `admin` groups register inside `/admin`, so `"/orders"` is `/admin/orders`,
   * and `service` groups inside `/service` likewise.
   * Absent when the plugin declares its own full paths.
   */
  prefix?: string;
  /** The M23 feature that gates the group (`featureGated`), when it is optional. */
  feature?: string;
  plugin: RoutePlugin;
}

/**
 * A queue's name: one of the core's (`QueueName`), or a module's own. A module
 * from outside the core brings its queue with it (T70.8).
 */
export type QueueId = string;

export interface WorkerEntry {
  /** The queue it consumes. A queue has one owner. */
  queue: QueueId;
  start: () => Worker;
}

export interface ScheduleEntry {
  /** The BullMQ job-scheduler id, unique on its queue. */
  key: string;
  /** The queue the scheduler enqueues on. Not always the owner's own: price sampling rides the reminder queue. */
  queue: QueueId;
  /** Create or update the scheduler (idempotent). */
  install: () => Promise<void>;
  /**
   * The feature this schedule serves (M72 T72.9). While it is off, a run
   * returns before its first query (`skipWhenFeatureOff`), and the next run
   * after it is back does the work: a sweep selects what is due, not what is
   * new. Exactly one of `feature` and `alwaysRuns`.
   */
  feature?: string;
  /**
   * Why this schedule runs whatever the switches say. A feature that is off is
   * not serving; its data is still governed, so a sweep that deletes on a
   * clock, releases held stock or keeps a contract already made runs anyway.
   */
  alwaysRuns?: string;
}

/**
 * A unit's handler for its own job on another unit's queue (M76 T76.2): that
 * queue's worker runs it by name (`src/lib/queue/job-handlers.ts`). Commerce's
 * price sample, watchlist alerts and claim ageing sweep ride the kernel's
 * reminder queue this way.
 */
export type JobEntry = JobHandler;

/**
 * A `quarkino` command a module adds (M81 T81.16): `quarkino <name>` runs it
 * where the module is composed, inside the instance's composition, and is not
 * a command where it is not. Loaded when it is run, so naming one costs the
 * commands that are not it nothing.
 */
export interface CommandEntry {
  /** As an operator types it: `chat:webhook:set`. Unique across the modules. */
  name: string;
  /** Its line of the usage: the name and its arguments. */
  usage: string;
  /** The command (`Command`, `src/cli/command.ts`). */
  load: () => Promise<unknown>;
}

/**
 * A module's own start and stop, run by `buildApp` for enabled modules only
 * (T70.4). Both receive the app, so state a hook keeps (a timer, a buffer's
 * flusher) can be kept per app: one process builds several in the suite.
 */
export interface ModuleLifecycle {
  /**
   * What must hold where this module runs, checked before an app serves and
   * before a worker starts a job (M72 T72.3): that stored data names only
   * entries this composition holds. A throw stops the process, with the
   * message as its reason.
   */
  verify?(composition: Composition): void | Promise<void>;
  /** The app is ready to serve (Fastify's `onReady`). */
  onReady?(app: FastifyInstance): void | Promise<void>;
  /** The app is closing (Fastify's `onClose`). */
  onClose?(app: FastifyInstance): void | Promise<void>;
}

/** What a unit adds to the core's extension points: `src/modules/contributions.ts` (M72 T72.1). */
export type ModuleContributions = Contributions;

/** What the kernel and every module declare alike. */
export interface CompositionUnit {
  /** Snake_case; the word an operator writes in `QUARKINO_MODULES`. */
  id: string;
  label: string;
  description: string;
  /** Other modules this one needs. The kernel is implicit and never named. */
  dependsOn: readonly string[];
  /**
   * The dependencies that come with this module when a selection does not name
   * them (M80 T80.2). A subset of `dependsOn`.
   *
   * A selection names every dependency, so that what an instance runs is what
   * its operator wrote. This is the exception for a dependency a module GAINED
   * after instances had named the module: `QUARKINO_MODULES=content,commerce`
   * was a complete answer before the wallet was a module of its own, and an
   * upgrade must not turn it into a refusal to start. Such a dependency is
   * enabled with the module, and `doctor` and the boot line say that it was.
   */
  brings: readonly string[];
  /**
   * A module an instance has only where its selection names it (M81 T81.16,
   * D81.13). Absent, a module is among the ones an instance runs when
   * `QUARKINO_MODULES` is unset.
   *
   * For a module most instances have no use for and that opens something by
   * being there: a webhook a messenger posts to, a provider that holds a
   * bot's token. The core knows it (its tables exist, its routes are in the
   * documents, `"all"` composes it) and an instance that did not ask for it
   * boots exactly as it did before the module existed.
   */
  optIn?: boolean;
  features: readonly FeatureDefinition[];
  routes: readonly RouteGroup[];
  workers: readonly WorkerEntry[];
  schedules: readonly ScheduleEntry[];
  /** Its handlers for its jobs on queues other units' workers consume. */
  jobs: readonly JobEntry[];
  /** The `quarkino` commands it adds. Absent: none. */
  commands?: readonly CommandEntry[];
  lifecycle?: ModuleLifecycle;
  /**
   * The keys this module's own refusals carry in `error.key`, for a module
   * outside the core (#1381): the list `npm run gen:error-keys` writes beside
   * its `module.ts` (`error-keys.generated.ts`), handed over as it is. An
   * instance that runs the module publishes them in its API document with the
   * core's. Empty for the kernel and a first-party module, whose keys are in
   * the core's own list (`src/i18n/error-keys.generated.ts`).
   */
  errorKeys: readonly string[];
  contributes: ModuleContributions;
}

/** A first-party (or, later, a project's) module. */
export type ModuleDefinition = CompositionUnit;

/** The kernel: not a module. It cannot be disabled and depends on nothing. */
export type KernelDefinition = CompositionUnit & {
  id: "kernel";
  dependsOn: readonly [];
  brings: readonly [];
};

/** What a manifest file writes; `defineModule` fills the optional lists. */
export type ModuleInput = Pick<CompositionUnit, "id" | "label" | "description"> &
  Partial<Omit<CompositionUnit, "id" | "label" | "description">>;

/**
 * A unit's light half (M76 T76.2, D76.4): who it is and what it contributes,
 * without the routes, workers and schedules that import the whole app. Its
 * manifest spreads it; a test or a script composes the registries from it.
 */
export type UnitInput = Pick<
  ModuleInput,
  | "id"
  | "label"
  | "description"
  | "dependsOn"
  | "brings"
  | "optIn"
  | "features"
  | "errorKeys"
  | "contributes"
>;

/** The kernel's light half: no id to choose, no dependencies. */
export type KernelUnitInput = Omit<
  UnitInput,
  "id" | "dependsOn" | "brings" | "optIn" | "errorKeys"
>;
