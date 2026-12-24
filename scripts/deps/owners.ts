/**
 * Which module owns which source (M76 T76.1), for the boundary rules.
 *
 * Nothing in the product declares it: a manifest lists routes, workers,
 * schedules and contributions, and the files still live in the layer folders
 * (`src/services/<domain>/`, `src/routes/<domain>/`, …), kernel and module
 * code side by side. So ownership is decided in three steps, in this order:
 *
 * 1. `src/modules/<id>/**` is that unit's.
 * 2. A layer folder named for a domain in {@link MODULE_DOMAINS} is that
 *    module's: `src/<layer>/<domain>/**`. This is D70.1's table
 *    (`docs/milestones/M70-module-contract.md`) as folder names.
 * 3. A file only one module's manifest imports is that module's
 *    contribution, wherever it lives: `coupons.bulk.ts` in
 *    `src/services/admin-bulk/` is commerce's. In a folder that holds every
 *    unit's files ({@link MIXED_FOLDERS}), a file no manifest imports takes
 *    the owner of the files that import it, when they have one owner.
 *
 * Everything else is the kernel's. A file the kernel's manifest imports as
 * well as a module's stays the kernel's: it is shared, and a shared file
 * that imports a module is exactly the edge T76.2 inverts.
 */

export const MODULE_IDS = [
  "content",
  "wallet",
  "payments",
  "commerce",
  "engagement",
  "chat_bots",
  "helpdesk",
] as const;
export type ModuleId = (typeof MODULE_IDS)[number];
export type Owner = ModuleId | "kernel";

/** The layer folders whose subfolders are domains. */
export const LAYERS = [
  "services",
  "routes",
  "controllers",
  "repositories",
  "models",
  "schemas",
  "validators",
] as const;

/**
 * D70.1, by folder name. Where D70.1 names no folder, the reason is given.
 */
export const MODULE_DOMAINS: Readonly<Record<ModuleId, readonly string[]>> = {
  content: [
    "content",
    "menu",
    "taxonomy",
    "spec",
    "seo",
    // D70.1: "search". The content search engine, not the admin search box
    // (`admin-search`, the kernel's).
    "search",
    // D70.1: "image description". Assist actions are content's; the AI
    // providers they call (`automation`) are the kernel's.
    "assist",
  ],
  // M80 T80.2: the ledger, its holds and its top-ups. The shop's use of it
  // (paying an order, a refund, cashback, the conversion fee) is commerce's.
  wallet: ["wallet"],
  // M81 T81.7: the providers, the methods configured on them, the ledger of
  // attempts and its settlement. What is paid for (an order, its checkout, a
  // payment link) is the module's that owns it, in that module's folders.
  payments: ["payments"],
  commerce: [
    "catalog",
    "cart",
    "checkout",
    "commerce",
    "coupon",
    "inventory",
    "invoice",
    "membership",
    "order",
    "claim",
    "shipping",
    // The order workflow's graph and effects (`defineOrderEffect`).
    "workflow",
    // Order and invoice numbering: only commerce's manifest syncs it.
    "numbering",
  ],
  engagement: ["form", "case", "ugc"],
  // M81 T81.16: the dialects, the client, the provider, the updates and the
  // in-chat invoice. What a bot says is the module's that declares a handler.
  chat_bots: ["chat-bots"],
  // #182: its services and repositories.
  helpdesk: ["helpdesk"],
};

/**
 * What each module's manifest declares it depends on (`dependsOn`), restated
 * here so the boundary check reads no manifest: a manifest imports its
 * module's routes and workers. `test/unit/deps-tables.test.ts` holds this to
 * the manifests.
 */
export const MODULE_DEPENDS_ON: Readonly<Record<ModuleId, readonly ModuleId[]>> = {
  content: [],
  wallet: [],
  payments: ["wallet"],
  commerce: ["content", "wallet", "payments"],
  engagement: ["content"],
  chat_bots: ["payments"],
  helpdesk: [],
};

/** Folders that hold every unit's files: ownership here is per file (step 3). */
export const MIXED_FOLDERS = [
  "src/routes/admin/",
  "src/controllers/admin/",
  "src/models/admin/",
  "src/repositories/admin/",
  "src/services/admin/",
  "src/routes/webhooks/",
  "src/controllers/webhooks/",
  "src/routes/public/",
  "src/lib/queue/workers/",
] as const;

/**
 * The composition roots: the files that name every first-party module, so
 * their imports of them are the design, not an edge. `index.ts` composes the
 * manifests, which the app and the worker run; `first-party-units.ts` their
 * light halves, which a test or a script installs (D76.4).
 */
export const COMPOSITION_ROOTS: readonly string[] = [
  "src/modules/index.ts",
  "src/modules/first-party-units.ts",
];

/**
 * The entry points: the files that start a process or a command, and the
 * selection they choose modules through. Only these may reach a composition
 * root (D76.4). Anything else that does knows every first-party module without
 * importing one, which is the kernel → module list with the import moved one
 * file along.
 */
const ENTRY_POINTS: readonly string[] = [
  "src/app.ts",
  "src/server.ts",
  "src/worker.ts",
  "src/worker/start.ts",
  "src/cli.ts",
  "src/modules/selection.ts",
];

export const isEntryPoint = (file: string): boolean =>
  ENTRY_POINTS.includes(file) || file.startsWith("src/cli/");

/** The manifest files of a unit: `src/modules/<id>/<file>.ts`, not its subfolders. */
export const MANIFEST_FILE =
  /^src\/modules\/(kernel|content|wallet|payments|commerce|engagement|chat_bots|helpdesk)\/[^/]+\.ts$/;
