import { INSTALL_ACCOUNT_NAMES } from "../../services/user/addressee.js";
import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import {
  acceptPassword,
  generatePassword,
  resolvePasswordPolicy,
  ruleViolated,
  type PasswordPolicy,
} from "../../services/auth/password-policy.js";
import { invalidateUser } from "../../services/authz/capability-resolver.js";
import { STARTER_LAYOUT } from "../../services/dashboard/starter-layout.js";
import { captureChange } from "../../services/history/capture.js";
import {
  assertSynced,
  syncReferenceData,
  type SyncOptions,
  type SyncReport,
} from "../reference/sync.js";
import {
  BootstrapInputError,
  checkBootstrapInputs,
  type AccountInput,
  type BootstrapInputs,
  type CheckedInputs,
  type InputName,
  type InputProblem,
} from "./inputs.js";
import { grantSystemRoles } from "./accounts.js";
import { ensureRootOrganization } from "./root-organization.js";
import { buildVersion } from "../../version.js";

/**
 * `bootstrapInstance`: the instance's first identity, once (M71 T71.6, D-003
 * decision 5).
 *
 * In D-003's install order:
 *
 * 1. the inputs are checked, all of them, before anything is written;
 * 2. the root organisation, which every account is enrolled in;
 * 3. `syncReferenceData`, told the inputs, so the site's name, locale and
 *    currency are the settings and rows it writes;
 * 4. in ONE transaction: the owner as `super_admin`, the developer tier, the
 *    owner's starter dashboard, and last the `instance_bootstrap` record.
 *
 * The record is what makes a second call a reported no-op, checked before the
 * inputs are, so a deploy that re-runs bootstrap after removing the variables
 * it was told to remove still succeeds. A second call never touches an
 * account: the seed this replaces re-hashed `ADMIN_PASSWORD` over the owner's
 * password on every run.
 *
 * An account that already exists is made an administrator and given its role,
 * and nothing else about it changes: not its password, not its address.
 *
 * 🔒 A password not given is generated to the policy the instance enforces and
 * returned once, in the result. Nothing else holds it: not the logger, not
 * the ledger, not `instance_bootstrap`, and not the history, which excludes
 * the hash by name.
 */

export interface BootstrapOptions {
  /** The units whose reference data is synced. Default: what `QUARKINO_MODULES` selects. */
  modules?: SyncOptions["modules"];
  /** The release recorded. Default: the build's (`src/version.ts`), else a development marker. */
  version?: string;
}

export interface BootstrappedAccount {
  email: string;
  /** False when an account with the address existed, and was given its role instead. */
  created: boolean;
  /** 🔒 Set only when the account was created with a password bootstrap generated. Shown once. */
  generatedPassword: string | null;
  /** The system roles bootstrap gave it. */
  roles: string[];
}

export type BootstrapResult =
  | { alreadyBootstrapped: true; bootstrappedAt: Date; warnings: string[] }
  | {
      alreadyBootstrapped: false;
      bootstrappedAt: Date;
      /** Whether the root organisation had to be created (false while a migration still writes it). */
      rootCreated: boolean;
      owner: BootstrappedAccount;
      /** Null when the owner holds the developer tier. */
      developer: BootstrappedAccount | null;
      sync: SyncReport;
      warnings: string[];
    };

/** Held by the transaction that writes the record, so two bootstraps cannot both write one. */
const LOCK = "instance:bootstrap";

type Tx = Prisma.TransactionClient;

interface Credential {
  hash: string;
  generated: string | null;
}

interface Existing {
  id: string;
  role: string;
  deletedAt: Date | null;
}

const recorded = (client: PrismaClient | Tx) =>
  client.instanceBootstrap.findFirst({ select: { bootstrappedAt: true } });

function variablesNotUsed(raw: BootstrapInputs, bootstrappedAt: Date): string[] {
  const variables = Object.values(raw.from ?? {});
  if (variables.length === 0) return [];
  return [
    `${variables.join(", ")} ${variables.length === 1 ? "is" : "are"} set and ${
      variables.length === 1 ? "was" : "were"
    } not read: this instance was bootstrapped on ${bootstrappedAt.toISOString()}. ` +
      "Remove them from the environment.",
  ];
}

function variablesRead(inputs: CheckedInputs): string[] {
  const variables = Object.values(inputs.from);
  if (variables.length === 0) return [];
  const secrets = (["owner.password", "developer.password"] as const)
    .map((input) => inputs.from[input])
    .filter((variable): variable is string => variable !== undefined);
  return [
    `Bootstrap read ${variables.join(", ")} and never reads ${
      variables.length === 1 ? "it" : "them"
    } again: remove ${variables.length === 1 ? "it" : "them"} from the environment` +
      (secrets.length > 0 ? `, ${secrets.join(" and ")} first, which hold a password.` : "."),
  ];
}

/** The problems no synchronous check can see: a password the policy refuses, a deleted account. */
function checkAgainstInstance(
  inputs: CheckedInputs,
  policy: PasswordPolicy,
  existing: ReadonlyMap<string, Existing>,
): void {
  const problems: InputProblem[] = [];
  const accounts: Array<[string, AccountInput | null]> = [
    ["owner", inputs.owner],
    ["developer", inputs.developer],
  ];
  for (const [tier, account] of accounts) {
    if (!account) continue;
    const broken = account.password ? ruleViolated(account.password, policy) : null;
    if (broken) {
      problems.push({
        input: `${tier}.password` as InputName,
        message: `is refused by the password policy (${broken})`,
      });
    }
    if (existing.get(account.email)?.deletedAt) {
      problems.push({
        input: `${tier}.email` as InputName,
        message: "belongs to a deleted account, which cannot be given a role",
      });
    }
  }
  if (problems.length > 0) throw new BootstrapInputError(problems, inputs.from);
}

/** Hash the password an account is created with. Only for an account that does not exist. */
async function credentialFor(account: AccountInput, policy: PasswordPolicy): Promise<Credential> {
  const plain = account.password ?? generatePassword(policy);
  return { hash: await acceptPassword(plain), generated: account.password ? null : plain };
}

async function ensureAccount(
  tx: Tx,
  account: AccountInput,
  credential: Credential | null,
  names: { firstName: string; lastName: string },
  locale: string,
): Promise<{ id: string; created: boolean }> {
  const existing = await tx.user.findUnique({ where: { email: account.email } });
  if (existing) {
    // Only what the role needs. `role` is the column the back office checks
    // before any capability; the password and the address are the person's.
    if (existing.role !== "ADMIN") {
      const after = await tx.user.update({ where: { id: existing.id }, data: { role: "ADMIN" } });
      await captureChange(tx, "user", { before: existing, after });
    }
    return { id: existing.id, created: false };
  }
  if (!credential) {
    // The account appeared between the look-up and this transaction.
    throw new Error(
      `An account for ${account.email} was created while bootstrap ran. Run it again.`,
    );
  }
  const now = new Date();
  const user = await tx.user.create({
    data: {
      email: account.email,
      role: "ADMIN",
      passwordHash: credential.hash,
      passwordChangedAt: now,
      // A password bootstrap generated was printed where others may read it
      // (a terminal, a deploy log), so it signs in once and must then be
      // changed (IDEA-71.1, ASVS 5.0 6.4.1). One the operator chose is theirs.
      passwordChangeRequired: credential.generated !== null,
      emailVerifiedAt: now,
      locale,
      ...names,
    },
  });
  await captureChange(tx, "user", { before: null, after: user });
  return { id: user.id, created: true };
}

/** The starter dashboard, while the owner has saved none. */
async function giveStarterDashboard(tx: Tx, adminId: string): Promise<void> {
  if ((await tx.dashboardWidget.count({ where: { adminId } })) > 0) return;
  await tx.dashboardWidget.createMany({
    data: STARTER_LAYOUT.map((item, sortOrder) => ({
      adminId,
      widgetKey: item.widgetKey,
      size: item.size,
      sortOrder,
    })),
  });
}

export async function bootstrapInstance(
  client: PrismaClient,
  raw: BootstrapInputs,
  options: BootstrapOptions = {},
): Promise<BootstrapResult> {
  const before = await recorded(client);
  if (before) {
    return {
      alreadyBootstrapped: true,
      bootstrappedAt: before.bootstrappedAt,
      warnings: variablesNotUsed(raw, before.bootstrappedAt),
    };
  }

  const inputs = checkBootstrapInputs(raw);
  const policy = await resolvePasswordPolicy();
  const emails = [inputs.owner.email, ...(inputs.developer ? [inputs.developer.email] : [])];
  const existing = new Map(
    (
      await client.user.findMany({
        where: { email: { in: emails } },
        select: { id: true, email: true, role: true, deletedAt: true },
      })
    )
      // Found BY email, so each of them has one.
      .flatMap((user) => (user.email ? [[user.email, user] as const] : [])),
  );
  checkAgainstInstance(inputs, policy, existing);

  // Hashed before the transaction, so it is not held open for argon2.
  const credentialOf = async (account: AccountInput) =>
    existing.has(account.email) ? null : credentialFor(account, policy);
  const ownerCredential = await credentialOf(inputs.owner);
  const developerCredential = inputs.developer ? await credentialOf(inputs.developer) : null;

  const version = options.version ?? buildVersion();
  const rootCreated = await ensureRootOrganization(client);
  const sync = await syncReferenceData(client, {
    ...(options.modules !== undefined ? { modules: options.modules } : {}),
    context: inputs.site,
    version,
  });
  assertSynced(sync);

  const written = await client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    const raced = await recorded(tx);
    if (raced) return { raced: true, bootstrappedAt: raced.bootstrappedAt } as const;

    const owner = await ensureAccount(
      tx,
      inputs.owner,
      ownerCredential,
      INSTALL_ACCOUNT_NAMES.owner,
      inputs.site.defaultLocale,
    );
    const developer = inputs.developer
      ? await ensureAccount(
          tx,
          inputs.developer,
          developerCredential,
          INSTALL_ACCOUNT_NAMES.developer,
          inputs.site.defaultLocale,
        )
      : null;
    // An instance always has an install tier: the developer when one is
    // named, the owner otherwise. Without it nobody can manage locales or the
    // instance, and no role below it can grant it.
    await grantSystemRoles(tx, [
      { userId: owner.id, roleKey: "super_admin" },
      { userId: (developer ?? owner).id, roleKey: "developer" },
    ]);
    await giveStarterDashboard(tx, owner.id);
    const record = await tx.instanceBootstrap.create({
      data: { ownerId: owner.id, ...inputs.site, version },
      select: { bootstrappedAt: true },
    });
    return { raced: false, owner, developer, bootstrappedAt: record.bootstrappedAt } as const;
  });

  if (written.raced) {
    return {
      alreadyBootstrapped: true,
      bootstrappedAt: written.bootstrappedAt,
      warnings: variablesNotUsed(raw, written.bootstrappedAt),
    };
  }

  // After the commit, as every grant path does: a request that read between a
  // bust and the commit would cache the old answer again.
  await invalidateUser(written.owner.id);
  if (written.developer) await invalidateUser(written.developer.id);

  const warnings = variablesRead(inputs);
  const described = (
    account: AccountInput,
    { created }: { created: boolean },
    credential: Credential | null,
    roles: string[],
  ): BootstrappedAccount => {
    if (!created) {
      warnings.push(
        `${account.email} already had an account. It was given ${roles.join(" and ")}, and its ` +
          `password was left as it is${account.password ? "; the password given was not used" : ""}.`,
      );
    }
    return {
      email: account.email,
      created,
      generatedPassword: created ? (credential?.generated ?? null) : null,
      roles,
    };
  };
  return {
    alreadyBootstrapped: false,
    bootstrappedAt: written.bootstrappedAt,
    rootCreated,
    owner: described(
      inputs.owner,
      written.owner,
      ownerCredential,
      written.developer ? ["super_admin"] : ["super_admin", "developer"],
    ),
    developer:
      inputs.developer && written.developer
        ? described(inputs.developer, written.developer, developerCredential, ["developer"])
        : null,
    sync,
    warnings,
  };
}
