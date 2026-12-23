import { prisma } from "../../../database/prisma.js";
import { Prisma, type DivisionPackInstall } from "../../../generated/prisma/client.js";
import { applyReferenceData, type DefinitionReport } from "../../../data/reference/apply.js";
import { enqueueDivisionPackJob } from "../../../lib/queue/queues.js";
import { logger } from "../../../lib/logger.js";
import {
  claimPackJob,
  countBoundProvinces,
  countDroppedRows,
  countPackRows,
  findPackInstall,
  listPackInstalls,
  planPackRemoval,
  removePack,
  updatePackInstall,
  type RemovalPlan,
} from "../../../repositories/geo/division-pack.repository.js";
import { ConflictError, NotFoundError } from "../../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";
import {
  PackConflicts,
  packDefinition,
  packDefinitionKey,
  type PackApplyOptions,
  type PackConflict,
} from "./apply.js";
import type { DivisionPack } from "./format.js";
import { divisionPacks, findDivisionPack, packsRequiring } from "./registry.js";

/**
 * Division packs, as the panel, a recipe, the command line and an upgrade use
 * them. Installing and uninstalling run in the worker (`runDivisionPackJob`):
 * a pack is a thousand places or more, more than a request should hold.
 */

export interface DivisionPackInstallDTO {
  version: string | null;
  status: DivisionPackInstall["status"];
  rowCount: number;
  error: string | null;
  conflicts: PackConflict[];
  installedAt: string | null;
  updatedAt: string;
  /** The image carries another version than the one installed. */
  updateAvailable: boolean;
}

export interface DivisionPackDTO {
  key: string;
  title: string;
  description: string;
  country: string;
  levels: string[];
  requires: string[];
  license: string;
  attribution: string | null;
  sources: Array<{ name: string; url: string; license: string; retrieved: string }>;
  version: string;
  /** Places in the pack's file. */
  rowCount: number;
  install: DivisionPackInstallDTO | null;
}

export interface DivisionPackDetailDTO extends DivisionPackDTO {
  /** Of the pack's places in the tree now, how many there are and how many are retired. */
  inTree: { total: number; retired: number };
}

const inLocale = (names: Record<string, string>, locale: string) => names[locale] ?? names.en!;

function installDTO(pack: DivisionPack, install: DivisionPackInstall | undefined | null) {
  if (!install) return null;
  return {
    version: install.version,
    status: install.status,
    rowCount: install.rowCount,
    error: install.error,
    conflicts: (install.conflicts as PackConflict[] | null) ?? [],
    installedAt: install.installedAt?.toISOString() ?? null,
    updatedAt: install.updatedAt.toISOString(),
    updateAvailable: install.version !== null && install.version !== pack.version,
  };
}

function packDTO(
  pack: DivisionPack,
  locale: string,
  install?: DivisionPackInstall | null,
): DivisionPackDTO {
  return {
    key: pack.key,
    title: inLocale(pack.title, locale),
    description: inLocale(pack.description, locale),
    country: pack.country,
    levels: [...pack.levels],
    requires: [...pack.requires],
    license: pack.license,
    attribution: pack.attribution,
    sources: pack.sources.map(({ name, url, license, retrieved }) => ({
      name,
      url,
      license,
      retrieved,
    })),
    version: pack.version,
    rowCount: pack.rows.length,
    install: installDTO(pack, install),
  };
}

function packOr404(key: string): DivisionPack {
  const pack = findDivisionPack(key);
  if (!pack) throw new NotFoundError({ messageKey: "division_packs.not_found" });
  return pack;
}

export async function listDivisionPacksForAdmin(locale: string): Promise<DivisionPackDTO[]> {
  const installs = await listPackInstalls();
  return [...divisionPacks().values()].map((pack) => packDTO(pack, locale, installs.get(pack.key)));
}

export async function getDivisionPackForAdmin(
  key: string,
  locale: string,
): Promise<DivisionPackDetailDTO> {
  const pack = packOr404(key);
  const [install, inTree] = await Promise.all([findPackInstall(key), countPackRows(key)]);
  return { ...packDTO(pack, locale, install), inTree };
}

/** The packs `pack` requires that are not installed: the refusal an install meets first. */
async function assertInstallable(pack: DivisionPack): Promise<Map<string, DivisionPackInstall>> {
  const installs = await listPackInstalls();
  const missing = pack.requires.filter(
    (dependency) => installs.get(dependency)?.status !== "INSTALLED",
  );
  if (missing.length > 0) {
    throw new ConflictError({
      messageKey: "division_packs.requires",
      params: { packs: missing.join(", ") },
    });
  }
  return installs;
}

/** Mark the pack's job as asked for and audit it, or refuse: one job per pack at a time. */
async function claimJob(
  key: string,
  job: "install" | "uninstall",
  actorId: string | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  if (!(await claimPackJob(key, job === "install" ? "INSTALLING" : "UNINSTALLING", actorId))) {
    throw new ConflictError({ messageKey: "division_packs.busy" });
  }
  await recordAudit({
    actorId,
    action: AuditAction.DivisionPackRequested,
    targetType: AuditTargetType.DivisionPackInstall,
    targetId: key,
    metadata: { job, ...metadata },
  });
}

/** Ask for a pack to be installed, or updated to the image's version. 202: the worker does it. */
export async function requestDivisionPackInstall(
  key: string,
  actorId: string | null,
  locale: string,
  options: PackApplyOptions = {},
): Promise<DivisionPackDTO> {
  const pack = packOr404(key);
  const installs = await assertInstallable(pack);
  await claimJob(key, "install", actorId, {
    version: pack.version,
    from: installs.get(key)?.version ?? null,
    ...(options.adopt ? { adopt: true } : {}),
  });
  await enqueueDivisionPackJob({
    key,
    action: "install",
    ...(options.adopt ? { adopt: true } : {}),
  });
  return packDTO(pack, locale, await findPackInstall(key));
}

export interface RemovalCounts {
  deleted: number;
  retired: number;
  because: RemovalPlan["because"];
  /** The country's existing provinces the pack named: kept, with those names. */
  namesKept: number;
}

/** The ISO codes of a pack's provinces, which bind the tree's own. */
const isosOf = (key: string): string[] =>
  (findDivisionPack(key)?.rows ?? []).flatMap((row) => (row.iso ? [row.iso] : []));

const countsOf = async (key: string, plan: RemovalPlan): Promise<RemovalCounts> => ({
  namesKept: await countBoundProvinces(key, isosOf(key)),
  deleted: plan.remove.length,
  retired: plan.retire.length,
  because: plan.because,
});

async function assertUninstallable(key: string): Promise<DivisionPackInstall> {
  const install = await findPackInstall(key);
  if (!install) throw new ConflictError({ messageKey: "division_packs.not_installed" });
  const installs = await listPackInstalls();
  const dependants = packsRequiring(key)
    .map((pack) => pack.key)
    .filter((dependant) => installs.has(dependant));
  if (dependants.length > 0) {
    throw new ConflictError({
      messageKey: "division_packs.required_by",
      params: { packs: dependants.join(", ") },
    });
  }
  return install;
}

/** What uninstalling would do, writing nothing. */
export async function previewDivisionPackUninstall(key: string): Promise<RemovalCounts> {
  packOr404(key);
  await assertUninstallable(key);
  return countsOf(key, await planPackRemoval(key));
}

/** Ask for a pack to be uninstalled. 202: the worker does it. */
export async function requestDivisionPackUninstall(
  key: string,
  actorId: string | null,
  locale: string,
): Promise<DivisionPackDTO> {
  const pack = packOr404(key);
  const install = await assertUninstallable(key);
  await claimJob(key, "uninstall", actorId, { version: install.version });
  await enqueueDivisionPackJob({ key, action: "uninstall" });
  return packDTO(pack, locale, await findPackInstall(key));
}

export interface PackApplyResult {
  report: DefinitionReport;
  /** The pack's places in the tree that the image's version no longer lists: reported, never deleted. */
  dropped: number;
}

/**
 * Apply a pack now, in this process: install it or update it to the image's
 * version. What the job runs, and what a recipe step and the command line run.
 * Throws when the apply failed; nothing of it was written then.
 */
export async function applyDivisionPack(
  key: string,
  options: PackApplyOptions = {},
): Promise<PackApplyResult> {
  const pack = packOr404(key);
  const sync = await applyReferenceData(prisma, [packDefinition(pack, divisionPacks(), options)]);
  const failure = sync.failed[0];
  if (failure?.cause instanceof PackConflicts) throw failure.cause;
  if (failure || !sync.definitions[0])
    throw new Error(failure?.error ?? `Division pack ${key} did not apply.`);
  const dropped = await countDroppedRows(
    key,
    pack.rows.map((row) => row.key),
  );
  return { report: sync.definitions[0], dropped };
}

/** Record a finished job on the install row and in the audit log. */
async function finish(
  key: string,
  install: DivisionPackInstall | null,
  outcome: { error?: string; metadata: Record<string, unknown> },
) {
  await recordAudit({
    actorId: install?.requestedById ?? null,
    action: AuditAction.DivisionPackFinished,
    targetType: AuditTargetType.DivisionPackInstall,
    targetId: key,
    metadata: { ...outcome.metadata, ...(outcome.error ? { error: outcome.error } : {}) },
  });
}

/** What one job did: the counts an install or an uninstall reports. */
export type PackJobOutcome =
  | {
      action: "install";
      version: string;
      created: number;
      updated: number;
      kept: number;
      deletedByOperator: number;
      dropped: number;
    }
  | { action: "install"; version: string; conflicts: number }
  | ({ action: "uninstall" } & RemovalCounts);

/** The worker's job: one pack, one action. */
export async function runDivisionPackJob(job: {
  key: string;
  action: "install" | "uninstall";
  adopt?: boolean;
}): Promise<PackJobOutcome> {
  const install = await findPackInstall(job.key);
  if (job.action === "uninstall") {
    const plan = await removePack(job.key, packDefinitionKey({ key: job.key }));
    const counts = await countsOf(job.key, plan);
    await finish(job.key, install, { metadata: { job: "uninstall", ...counts } });
    return { action: "uninstall", ...counts };
  }
  const pack = packOr404(job.key);
  let applied: PackApplyResult;
  try {
    applied = await applyDivisionPack(job.key, { adopt: job.adopt === true });
  } catch (error) {
    const conflicts = conflictsOf(error);
    if (!conflicts) throw error;
    // Refused, with every place that stopped it, and nothing written. Not
    // retried: the same tree refuses the same way until the operator acts.
    const message = (error as Error).message.slice(0, 500);
    await updatePackInstall(job.key, {
      status: "FAILED",
      error: message,
      conflicts: conflicts as unknown as Prisma.InputJsonValue,
    });
    await finish(job.key, install, {
      error: message,
      metadata: { job: "install", version: pack.version, conflicts: conflicts.length },
    });
    return { action: "install", version: pack.version, conflicts: conflicts.length };
  }
  const { report, dropped } = applied;
  const { total: rowCount } = await countPackRows(job.key);
  await updatePackInstall(job.key, {
    status: "INSTALLED",
    version: pack.version,
    rowCount,
    error: null,
    conflicts: Prisma.DbNull,
    installedAt: new Date(),
  });
  const counts = {
    version: pack.version,
    created: report.created.length,
    updated: report.defaultUpdated.length,
    kept: report.customised.length,
    deletedByOperator: report.deletedByOperator.length,
    dropped,
  };
  await finish(job.key, install, { metadata: { job: "install", ...counts } });
  return { action: "install", ...counts };
}

/**
 * A job that will not be retried ends its pack's state: an install as FAILED,
 * an uninstall back to what it was (nothing of it was written).
 */
/** The conflicts an install was refused for, if that is why it failed. */
function conflictsOf(error: unknown): readonly PackConflict[] | null {
  return error instanceof PackConflicts ? error.conflicts : null;
}

export async function failDivisionPackJob(
  job: { key: string; action: "install" | "uninstall" },
  message: string,
): Promise<void> {
  const install = await findPackInstall(job.key);
  if (!install) return;
  const error = message.split("\n")[0]!.slice(0, 500);
  // A failed uninstall wrote nothing, so the installed version still stands.
  // A failed install or update wrote nothing either: FAILED, with the version
  // that was there before (or none), and why.
  await updatePackInstall(job.key, {
    status: job.action === "uninstall" && install.version ? "INSTALLED" : "FAILED",
    error,
  });
  await finish(job.key, install, { error, metadata: { job: job.action } });
}

/**
 * Run a claimed job here and now, ending it as the worker would when it fails:
 * a failure never leaves the pack marked as busy.
 */
async function runNow(job: { key: string; action: "install" | "uninstall"; adopt?: boolean }) {
  try {
    return await runDivisionPackJob(job);
  } catch (error) {
    await failDivisionPackJob(job, error instanceof Error ? error.message : String(error));
    throw error;
  }
}

/**
 * Install a pack, or update it to the image's version, in this process: what a
 * recipe step and `quarkino division-pack install` run, with the API's refusals
 * (not found, requires, busy). Returns when the pack's places are written.
 */
export async function installDivisionPackNow(
  key: string,
  actorId: string | null,
  options: PackApplyOptions = {},
): Promise<Extract<PackJobOutcome, { action: "install"; created: number }>> {
  const pack = packOr404(key);
  const installs = await assertInstallable(pack);
  await claimJob(key, "install", actorId, {
    version: pack.version,
    from: installs.get(key)?.version ?? null,
    ...(options.adopt ? { adopt: true } : {}),
  });
  const outcome = (await runNow({
    key,
    action: "install",
    ...(options.adopt ? { adopt: true } : {}),
  })) as Extract<PackJobOutcome, { action: "install" }>;
  // Refused for places another source holds: the install's row lists them.
  if ("conflicts" in outcome) {
    throw new ConflictError({
      messageKey: "division_packs.conflicts",
      params: { count: String(outcome.conflicts) },
    });
  }
  return outcome;
}

/**
 * Uninstall a pack in this process: what removing a recipe and `quarkino
 * division-pack uninstall` run, with the API's refusals (not found,
 * not_installed, required_by, busy).
 */
export async function uninstallDivisionPackNow(
  key: string,
  actorId: string | null,
): Promise<Extract<PackJobOutcome, { action: "uninstall" }>> {
  packOr404(key);
  const install = await assertUninstallable(key);
  await claimJob(key, "uninstall", actorId, { version: install.version });
  return (await runNow({ key, action: "uninstall" })) as Extract<
    PackJobOutcome,
    { action: "uninstall" }
  >;
}

/**
 * After an upgrade: every installed pack whose version differs from the one the
 * image carries is queued for an update. A pack nobody installed is never
 * touched. Returns the keys queued.
 */
export async function queueDivisionPackUpdates(): Promise<string[]> {
  const installs = await listPackInstalls();
  const queued: string[] = [];
  for (const pack of divisionPacks().values()) {
    const install = installs.get(pack.key);
    if (install?.status !== "INSTALLED" || install.version === pack.version) continue;
    if (!(await claimPackJob(pack.key, "INSTALLING", null))) continue;
    await enqueueDivisionPackJob({ key: pack.key, action: "install" });
    queued.push(pack.key);
  }
  if (queued.length > 0) logger.info({ packs: queued }, "division packs queued for an update");
  return queued;
}
