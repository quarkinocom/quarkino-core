import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bootstrapInstance, type BootstrapResult } from "../../src/data/bootstrap/bootstrap.js";
import {
  BootstrapInputError,
  bootstrapInputsFromEnv,
  type BootstrapInputs,
} from "../../src/data/bootstrap/inputs.js";
import { ensureRootOrganization } from "../../src/data/bootstrap/root-organization.js";
import { syncReferenceData } from "../../src/data/reference/sync.js";
import { logger } from "../../src/lib/logger.js";
import {
  generatePassword,
  resolvePasswordPolicy,
  ruleViolated,
} from "../../src/services/auth/password-policy.js";
import { resolveCapabilities } from "../../src/services/authz/capability-resolver.js";
import { DEFAULT_PASSWORD_MIN_LENGTH } from "../../src/services/settings/auth-settings.js";
import { STARTER_LAYOUT } from "../../src/services/dashboard/starter-layout.js";
import {
  ROOT_ORGANIZATION_ID,
  ROOT_ORGANIZATION_KEY,
} from "../../src/services/organization/constants.js";
import { hashPassword, verifyPassword } from "../../src/utils/password.js";
import { cli } from "../helpers/cli.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Bootstrap: the instance's first identity, once (M71 T71.6).
 *
 * The reference data is synced once, by the first bootstrap, and kept: every
 * later case forgets only what bootstrap itself writes, so each bootstrap
 * after the first finds its reference data in place, as an install re-run
 * does. The first case starts from a database with no root organisation, as
 * one built from the squashed baseline will (M73).
 *
 * The password assertions are `install-seed.test.ts`'s, carried over: the
 * stored hash is argon2id, verifies against the password, and refuses another.
 */

const OWNER = "owner@bootstrap.test";

/** Everything bootstrap writes that is not reference data. */
async function forgetBootstrap(): Promise<void> {
  await prisma.instanceBootstrap.deleteMany();
  await prisma.dashboardWidget.deleteMany();
  await prisma.roleAssignment.deleteMany();
  await prisma.changeField.deleteMany();
  await prisma.changeRecord.deleteMany();
  await prisma.passwordHistory.deleteMany();
  await prisma.user.deleteMany();
}

const owner = () => prisma.user.findUniqueOrThrow({ where: { email: OWNER } });

async function rolesOf(userId: string): Promise<string[]> {
  const rows = await prisma.roleAssignment.findMany({
    where: { userId },
    select: { role: { select: { key: true } } },
  });
  return rows.map((row) => row.role.key).sort();
}

function created(result: BootstrapResult) {
  if (result.alreadyBootstrapped) throw new Error("expected a first bootstrap");
  return result;
}

async function refused(inputs: BootstrapInputs): Promise<BootstrapInputError> {
  const error = await bootstrapInstance(prisma, inputs).then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(BootstrapInputError);
  return error as BootstrapInputError;
}

/** What a refused bootstrap must have left exactly as it found it. */
async function identityRows() {
  return {
    users: await prisma.user.count(),
    grants: await prisma.roleAssignment.count(),
    widgets: await prisma.dashboardWidget.count(),
    record: await prisma.instanceBootstrap.count(),
    ledger: await prisma.referenceDataLedger.count(),
  };
}

/** `quarkino install`, the operator's bootstrap since M74 T74.6, with no environment. */
const install = (...argv: string[]) => cli(["install", ...argv], { env: {}, client: prisma });

beforeAll(async () => {
  await resetDatabase();
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a first bootstrap (M71 T71.6)", () => {
  it("creates the root organisation, the owner, their dashboard and the record, and returns the password once (AC1)", async () => {
    // The database the squashed baseline will give (M73): no root organisation.
    await prisma.$executeRawUnsafe(
      "ALTER TABLE organizations DISABLE TRIGGER organizations_forbid_root_delete",
    );
    try {
      await prisma.organization.delete({ where: { id: ROOT_ORGANIZATION_ID } });
    } finally {
      await prisma.$executeRawUnsafe(
        "ALTER TABLE organizations ENABLE TRIGGER organizations_forbid_root_delete",
      );
    }
    await prisma.organizationKeyClaim.deleteMany({ where: { key: ROOT_ORGANIZATION_KEY } });

    const result = created(await bootstrapInstance(prisma, { owner: { email: ` ${OWNER} ` } }));

    expect(result.rootCreated).toBe(true);
    expect(result.sync.ok).toBe(true);
    const root = await prisma.organization.findUniqueOrThrow({
      where: { id: ROOT_ORGANIZATION_ID },
    });
    expect([root.key, root.isRoot]).toEqual([ROOT_ORGANIZATION_KEY, true]);
    const claim = await prisma.organizationKeyClaim.findUniqueOrThrow({
      where: { key: ROOT_ORGANIZATION_KEY },
    });
    expect(claim.organizationId).toBe(ROOT_ORGANIZATION_ID);

    const account = await owner();
    expect(account.role).toBe("ADMIN");
    expect(account.emailVerifiedAt).not.toBeNull();
    expect(await rolesOf(account.id)).toEqual(["developer", "super_admin"]);
    // The trigger enrols every account in the root organisation, which is why
    // the root has to come first.
    expect(
      await prisma.membership.count({
        where: { userId: account.id, organizationId: ROOT_ORGANIZATION_ID },
      }),
    ).toBe(1);

    const password = result.owner.generatedPassword!;
    expect(result.owner).toMatchObject({ email: OWNER, created: true });
    expect(account.passwordHash?.split("$")[1]).toBe("argon2id");
    expect(await verifyPassword(account.passwordHash!, password)).toBe(true);
    expect(await verifyPassword(account.passwordHash!, "not-the-password")).toBe(false);
    // 🔒 Generated, so printed where others may read it: it signs in once and
    // must then be changed (IDEA-71.1, ASVS 5.0 6.4.1).
    expect(account.passwordChangeRequired).toBe(true);

    const widgets = await prisma.dashboardWidget.findMany({
      where: { adminId: account.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(widgets.map((widget) => [widget.widgetKey, widget.size])).toEqual(
      STARTER_LAYOUT.map((item) => [item.widgetKey, item.size]),
    );

    const record = await prisma.instanceBootstrap.findUniqueOrThrow({ where: { id: "instance" } });
    expect(record).toMatchObject({
      ownerId: account.id,
      siteName: "Quarkino",
      defaultLocale: "en",
      baseCurrency: "EUR",
    });
    expect(record.bootstrappedAt).toEqual(result.bootstrappedAt);
    expect(result.developer).toBeNull();
  }, 120_000);

  it("writes the root organisation once, and never corrects one an operator renamed", async () => {
    await prisma.organization.update({
      where: { id: ROOT_ORGANIZATION_ID },
      data: { name: "Head office" },
    });
    expect(await ensureRootOrganization(prisma)).toBe(false);
    const root = await prisma.organization.findUniqueOrThrow({
      where: { id: ROOT_ORGANIZATION_ID },
    });
    expect(root.name).toBe("Head office");
    await prisma.organization.update({
      where: { id: ROOT_ORGANIZATION_ID },
      data: { name: "Root" },
    });
  });
});

describe("a second bootstrap (M71 T71.6)", () => {
  it("changes nothing, with another password, and says when the first ran (AC2)", async () => {
    await forgetBootstrap();
    const first = created(await bootstrapInstance(prisma, { owner: { email: OWNER } }));
    const hash = (await owner()).passwordHash;
    const before = await identityRows();
    const history = await prisma.changeRecord.count();

    const second = await bootstrapInstance(prisma, {
      owner: { email: OWNER, password: "a-different-password-entirely-2" },
      site: { name: "Another name", baseCurrency: "USD" },
    });

    expect(second).toEqual({
      alreadyBootstrapped: true,
      bootstrappedAt: first.bootstrappedAt,
      warnings: [],
    });
    // 🔴 The regression test for the old seed, which re-hashed ADMIN_PASSWORD
    // over the owner's password on every run.
    expect((await owner()).passwordHash).toBe(hash);
    expect(await identityRows()).toEqual(before);
    expect(await prisma.changeRecord.count()).toBe(history);
    expect(await prisma.currency.findUnique({ where: { code: "USD" } })).toBeNull();
  }, 60_000);

  it("leaves a second owner address unused: the record is checked before any input", async () => {
    // The instance above is bootstrapped. An empty owner would be refused on a
    // fresh one; here it is not even read.
    const result = await bootstrapInstance(prisma, {});
    expect(result.alreadyBootstrapped).toBe(true);
  });
});

describe("the environment as the source (M71 T71.6 AC3)", () => {
  const env = {
    ADMIN_EMAIL: "Env.Owner@Bootstrap.Test",
    ADMIN_PASSWORD: "an-environment-passphrase-for-the-owner",
  };

  it("uses the variables at the first bootstrap only, and says they can go", async () => {
    await forgetBootstrap();
    const first = created(await bootstrapInstance(prisma, bootstrapInputsFromEnv(env)));
    const account = await prisma.user.findUniqueOrThrow({
      where: { email: "env.owner@bootstrap.test" },
    });
    expect(await verifyPassword(account.passwordHash!, env.ADMIN_PASSWORD)).toBe(true);
    expect(first.owner.generatedPassword).toBeNull();
    // The operator chose this one for their own account: theirs to keep.
    expect(account.passwordChangeRequired).toBe(false);
    expect(first.warnings).toEqual([
      "Bootstrap read ADMIN_EMAIL, ADMIN_PASSWORD and never reads them again: remove them from " +
        "the environment, ADMIN_PASSWORD first, which hold a password.",
    ]);

    const again = await bootstrapInstance(
      prisma,
      bootstrapInputsFromEnv({ ...env, ADMIN_PASSWORD: "a-new-passphrase-that-is-ignored" }),
    );
    expect(again.alreadyBootstrapped).toBe(true);
    expect(again.warnings).toEqual([
      `ADMIN_EMAIL, ADMIN_PASSWORD are set and were not read: this instance was bootstrapped on ` +
        `${first.bootstrappedAt.toISOString()}. Remove them from the environment.`,
    ]);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: account.id } });
    expect(after.passwordHash).toBe(account.passwordHash);

    // Removed, as the warning says: a deploy that runs bootstrap on every
    // release still succeeds.
    const removed = await bootstrapInstance(prisma, bootstrapInputsFromEnv({}));
    expect(removed).toMatchObject({ alreadyBootstrapped: true, warnings: [] });
  }, 60_000);
});

describe("the developer tier (M71 T71.6)", () => {
  it("refuses the owner's own address as the developer's, and writes nothing (AC4)", async () => {
    await forgetBootstrap();
    const before = await identityRows();
    const error = await refused({
      owner: { email: OWNER },
      developer: { email: ` ${OWNER.toUpperCase()} ` },
    });
    expect(error.problems.map((problem) => problem.input)).toEqual(["developer.email"]);
    expect(await identityRows()).toEqual(before);
  });

  it("gives a named developer the tier, and the owner super_admin only", async () => {
    await forgetBootstrap();
    const result = created(
      await bootstrapInstance(prisma, {
        owner: { email: OWNER },
        developer: { email: "developer@bootstrap.test" },
      }),
    );
    const developer = await prisma.user.findUniqueOrThrow({
      where: { email: "developer@bootstrap.test" },
    });
    expect(await rolesOf((await owner()).id)).toEqual(["super_admin"]);
    expect(await rolesOf(developer.id)).toEqual(["developer"]);
    expect(result.owner.roles).toEqual(["super_admin"]);
    expect(result.developer).toMatchObject({ created: true, roles: ["developer"] });
    // Two generated passwords, each shown once, each the account's own.
    const [ownerPassword, developerPassword] = [
      result.owner.generatedPassword!,
      result.developer!.generatedPassword!,
    ];
    expect(ownerPassword).not.toBe(developerPassword);
    expect(await verifyPassword(developer.passwordHash!, developerPassword)).toBe(true);
    expect(await verifyPassword(developer.passwordHash!, ownerPassword)).toBe(false);
    expect(developer.passwordChangeRequired).toBe(true);
    // The developer has no starter dashboard: it is the owner's.
    expect(await prisma.dashboardWidget.count({ where: { adminId: developer.id } })).toBe(0);
  }, 60_000);
});

describe("inputs refused, nothing written (M71 T71.6 AC5, AC7)", () => {
  it("names every bad input at once, with its variable, and writes nothing (AC5)", async () => {
    await forgetBootstrap();
    // Emptied, so a sync that ran would show: every row it read would be
    // recorded. Unchanged afterwards means it never started.
    await prisma.referenceDataLedger.deleteMany();
    const before = await identityRows();
    const error = await refused(
      bootstrapInputsFromEnv({
        ADMIN_EMAIL: "not-an-address",
        QUARKINO_DEFAULT_LOCALE: "xx",
        QUARKINO_BASE_CURRENCY: "ABC",
      }),
    );
    expect(error.problems.map((problem) => problem.input)).toEqual([
      "owner.email",
      "site.defaultLocale",
      "site.baseCurrency",
    ]);
    expect(error.message).toContain("owner.email (ADMIN_EMAIL)");
    expect(error.message).toContain("site.defaultLocale (QUARKINO_DEFAULT_LOCALE)");
    expect(error.message).toContain("site.baseCurrency (QUARKINO_BASE_CURRENCY)");
    // Not one reference row either: the inputs are checked before the sync.
    expect(await identityRows()).toEqual(before);
  });

  it("refuses a password the policy refuses, and the example's placeholder", async () => {
    const short = await refused({ owner: { email: OWNER, password: "short" } });
    expect(short.problems).toEqual([
      {
        input: "owner.password",
        message: "is refused by the password policy (auth.password_too_short)",
      },
    ]);
    const placeholder = await refused({
      owner: { email: OWNER, password: "change-me-to-a-strong-passphrase" },
    });
    expect(placeholder.problems.map((problem) => problem.input)).toEqual(["owner.password"]);
    expect(await prisma.user.count()).toBe(0);
  });

  it("🔒 refuses an install with no owner: there is no default account (AC7, CWE-1392)", async () => {
    for (const inputs of [{}, { owner: { email: "   " } }, bootstrapInputsFromEnv({})]) {
      const error = await refused(inputs);
      expect(error.problems.map((problem) => problem.input)).toEqual(["owner.email"]);
    }
    expect(await identityRows()).toMatchObject({ users: 0, record: 0 });
  });

  it("refuses a deleted account as the owner", async () => {
    await prisma.user.create({ data: { email: OWNER, deletedAt: new Date() } });
    const error = await refused({ owner: { email: OWNER } });
    expect(error.problems.map((problem) => problem.input)).toEqual(["owner.email"]);
    expect(await prisma.instanceBootstrap.count()).toBe(0);
    await prisma.user.deleteMany();
  });

  it("exits non-zero from the command, naming the input", async () => {
    const { code, lines } = await install();
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("owner.email");
  });
});

describe("🔒 the generated password (M71 T71.6 AC6)", () => {
  it("reaches the caller once, and no logger, table or history row", async () => {
    await forgetBootstrap();
    const calls: unknown[] = [];
    for (const level of ["trace", "debug", "info", "warn", "error", "fatal"] as const) {
      vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => {
        calls.push(args);
      }) as never);
    }
    const { code, lines } = await install("--owner-email", OWNER);
    expect(code, lines.join("\n")).toBe(0);

    const line = lines.find((text) => text.startsWith("password: "));
    const password = line!.slice("password: ".length);
    expect(password).toHaveLength(32);
    expect(lines.filter((text) => text.includes(password))).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain(password);

    // Every table, every column, as text: the plaintext is nowhere.
    const tables = await prisma.$queryRawUnsafe<{ name: string }[]>(
      "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'",
    );
    const holding: string[] = [];
    for (const { name } of tables) {
      const [row] = await prisma.$queryRawUnsafe<{ found: bigint }[]>(
        `SELECT count(*) AS found FROM "${name}" AS t WHERE t::text LIKE '%' || $1 || '%'`,
        password,
      );
      if ((row?.found ?? 0n) > 0n) holding.push(name);
    }
    expect(holding).toEqual([]);

    // Nor its hash outside the account row: the history excludes it by name.
    const hash = (await owner()).passwordHash!;
    const fields = await prisma.changeField.findMany({
      select: { oldValue: true, newValue: true },
    });
    expect(JSON.stringify(fields)).not.toContain(hash);
    expect(
      await prisma.changeRecord.count({ where: { targetType: "user", operation: "CREATE" } }),
    ).toBe(1);

    // A second run shows nothing.
    const again = await install("--owner-email", OWNER);
    expect(again.code).toBe(0);
    expect(again.lines.join("\n")).not.toContain(password);
    expect(again.lines.join("\n")).toContain("Already bootstrapped");
  }, 60_000);

  it("meets the policy the auth service enforces, even a strict one", async () => {
    const policy = await resolvePasswordPolicy();
    const strict = { ...policy, minLength: 64, requireClasses: true };
    const generated = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const password = generatePassword(strict);
      expect(ruleViolated(password, strict)).toBeNull();
      expect(password).toHaveLength(64);
      generated.add(password);
    }
    expect(generated.size).toBe(50);
    expect(ruleViolated(generatePassword(policy), policy)).toBeNull();
    expect(generatePassword(policy).length).toBeGreaterThanOrEqual(DEFAULT_PASSWORD_MIN_LENGTH);
  });
});

describe("an account that already exists (M71 T71.6)", () => {
  it("is given its role and nothing else: its password stays", async () => {
    await forgetBootstrap();
    const hash = await hashPassword("the-customer-own-passphrase-1");
    const existing = await prisma.user.create({
      data: { email: OWNER, passwordHash: hash, firstName: "Kept" },
    });
    // A grant that lapsed, and an answer already cached without it.
    const superAdmin = await prisma.role.findUniqueOrThrow({ where: { key: "super_admin" } });
    await prisma.roleAssignment.create({
      data: {
        userId: existing.id,
        roleId: superAdmin.id,
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    expect(await resolveCapabilities(existing.id)).not.toContain("users:manage");

    const result = created(
      await bootstrapInstance(prisma, {
        owner: { email: OWNER, password: "a-passphrase-bootstrap-must-not-use" },
      }),
    );
    const account = await owner();
    expect(account.id).toBe(existing.id);
    expect(account.passwordHash).toBe(hash);
    expect([account.role, account.firstName]).toEqual(["ADMIN", "Kept"]);
    expect(await rolesOf(account.id)).toEqual(["developer", "super_admin"]);
    expect(result.owner).toMatchObject({ created: false, generatedPassword: null });
    expect(result.warnings).toEqual([
      `${OWNER} already had an account. It was given super_admin and developer, and its password ` +
        "was left as it is; the password given was not used.",
    ]);
    // The promotion is on the record: who made this customer an administrator.
    const change = await prisma.changeRecord.findFirstOrThrow({
      where: { targetType: "user", targetId: account.id },
      include: { fields: true },
    });
    expect(change.fields.map((field) => [field.field, field.oldValue, field.newValue])).toEqual([
      ["role", "CUSTOMER", "ADMIN"],
    ]);

    // The lapsed grant is permanent now, and on the record too.
    const grant = await prisma.roleAssignment.findUniqueOrThrow({
      where: { userId_roleId: { userId: account.id, roleId: superAdmin.id } },
    });
    expect(grant.expiresAt).toBeNull();
    const renewed = await prisma.changeRecord.findFirstOrThrow({
      where: { targetType: "role_assignment", targetId: `${account.id}:${superAdmin.id}` },
      include: { fields: true },
    });
    expect(renewed.fields.map((field) => [field.field, field.newValue])).toEqual([
      ["expiresAt", null],
    ]);
    // Busted after the commit: the cached answer is gone.
    expect(await resolveCapabilities(account.id)).toContain("users:manage");
  }, 60_000);
});

describe("what later syncs read (M71 T71.6)", () => {
  it("writes the site's inputs as settings, and an upgrade keeps them", async () => {
    await forgetBootstrap();
    created(
      await bootstrapInstance(prisma, {
        owner: { email: OWNER },
        site: { name: "Acme Books", defaultLocale: "fa", baseCurrency: "IRR" },
      }),
    );
    const settingValue = async (key: string) =>
      (await prisma.setting.findUniqueOrThrow({ where: { key } })).value;
    const inputs = async () => ({
      site_title: await settingValue("site_title"),
      instance_display_name: await settingValue("instance_display_name"),
      i18n_default_locale: await settingValue("i18n_default_locale"),
      seo_default_title: await settingValue("seo_default_title"),
      defaultCurrency: (await prisma.currency.findMany({ where: { isDefault: true } })).map(
        (currency) => currency.code,
      ),
    });
    const expected = {
      site_title: "Acme Books",
      instance_display_name: "Acme Books",
      i18n_default_locale: "fa",
      seo_default_title: "Acme Books",
      // EUR was the sync's own default before bootstrap chose IRR, and gave way.
      defaultCurrency: ["IRR"],
    };
    expect(await inputs()).toEqual(expected);

    // An upgrade is a sync told nothing: it reads what bootstrap recorded, and
    // leaves every one of them where the install put it.
    const report = await syncReferenceData(prisma, { modules: "all" });
    expect(report.ok).toBe(true);
    expect(await inputs()).toEqual(expected);
  }, 120_000);

  it("keeps a default currency an operator chose, and creates the new one beside it", async () => {
    await forgetBootstrap();
    // An operator made USD the default before this instance was bootstrapped.
    await prisma.currency.updateMany({ data: { isDefault: false } });
    await prisma.currency.upsert({
      where: { code: "USD" },
      update: { isDefault: true },
      create: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isDefault: true },
    });
    await prisma.currency.deleteMany({ where: { code: "GBP" } });
    created(
      await bootstrapInstance(prisma, { owner: { email: OWNER }, site: { baseCurrency: "GBP" } }),
    );
    const defaults = await prisma.currency.findMany({ where: { isDefault: true } });
    expect(defaults.map((currency) => currency.code)).toEqual(["USD"]);
    expect(await prisma.currency.findUnique({ where: { code: "GBP" } })).toMatchObject({
      isDefault: false,
    });
  }, 120_000);
});

describe("two bootstraps at once (M71 T71.6)", () => {
  it("make one owner and one record; the other reports the first", async () => {
    await forgetBootstrap();
    // Synced first with the inputs both use, so neither sync has a row to
    // write and the race is the transaction's alone.
    await syncReferenceData(prisma, { modules: "all" });
    const results = await Promise.all([
      bootstrapInstance(prisma, { owner: { email: "first@bootstrap.test" } }),
      bootstrapInstance(prisma, { owner: { email: "second@bootstrap.test" } }),
    ]);
    const outcomes = results.map((result) => result.alreadyBootstrapped).sort();
    expect(outcomes).toEqual([false, true]);
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.instanceBootstrap.count()).toBe(1);
    expect(new Set(results.map((result) => result.bootstrappedAt.getTime())).size).toBe(1);
  }, 120_000);
});
