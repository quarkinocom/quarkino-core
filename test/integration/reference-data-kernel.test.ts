import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { syncReferenceData, type SyncOptions } from "../../src/data/reference/sync.js";
import type { ReferenceTx } from "../../src/data/reference/define.js";
import { decryptSecret } from "../../src/lib/crypto/secret-box.js";
import { resolveCapabilities } from "../../src/services/authz/capability-resolver.js";
import { KERNEL } from "../../src/modules/kernel/module.js";
import { kernelSettings } from "../../src/services/settings/reference-data.js";
import { securitySettings } from "../../src/services/security/reference-data.js";
import { notificationSettings } from "../../src/services/notifications/reference-data.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  differences,
  KERNEL_TABLES,
  pinText,
  snapshotTables,
  withoutRestoredRows,
} from "../helpers/reference-parity.js";

/**
 * The kernel's reference data, ported from the seed (M71 T71.3).
 *
 * AC1 is a pin: what the sync writes into the kernel's tables, compared by
 * natural key, every column but generated ids and timestamps, with
 * `test/fixtures/reference-data/kernel.json`. The pin was taken from the sync
 * on the run that last compared it with the old seed functions (T71.11), and
 * the two differed only where the port meant them to: the demo's brand copy,
 * which the seed wrote and the kernel no longer ships (it moved to the
 * `corporate-site` recipe, T71.9). The seed is retired, so the pin is what
 * holds the port to it now.
 */

/** The old seed's site, currency and locale, as the sync's install inputs: the pin's. */
const CONTEXT = { siteName: "Quarkino Demo", baseCurrency: "EUR", defaultLocale: "en" };
const SMTP_PASS = "the-relay-password";

/** Every definition the kernel contributes, and no module's. */
const KERNEL_KEYS = (KERNEL.contributes.referenceData ?? []).map((definition) => definition.key);

const sync = (options: SyncOptions = {}) =>
  syncReferenceData(prisma, { modules: "all", only: KERNEL_KEYS, context: CONTEXT, ...options });

/** The setting keys the kernel's definitions write: the snapshot's share of `settings`. */
async function kernelSettingKeys(): Promise<string[]> {
  const tx = prisma as unknown as ReferenceTx;
  const rows = await Promise.all(
    [kernelSettings, securitySettings, notificationSettings].map((definition) =>
      definition.rows(CONTEXT, tx),
    ),
  );
  return rows.flat().map((row) => row.key);
}

const snapshot = async () => snapshotTables(prisma, KERNEL_TABLES, await kernelSettingKeys());

beforeEach(async () => {
  await resetDatabase();
  vi.stubEnv("SMTP_HOST", "smtp.example.com");
  vi.stubEnv("SMTP_USER", "mailer@example.com");
  vi.stubEnv("SMTP_PASS", SMTP_PASS);
  vi.stubEnv("EMAIL_FROM", "orders@example.com");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the kernel's reference data (M71 T71.3)", () => {
  it("writes what the old seed wrote, bar the demo's brand copy (AC1)", async () => {
    await withoutRestoredRows(prisma);
    const report = await sync();
    expect(report.failed).toEqual([]);
    const synced = await snapshot();

    // Reach: a pin of empty tables is green and proves nothing.
    const empty = Object.entries(synced)
      .filter(([, rows]) => Object.keys(rows).length === 0)
      .map(([table]) => table);
    expect(empty).toEqual([]);
    expect(Object.keys(synced.divisions!).length).toBeGreaterThan(1000);

    // A change here is a change to what every install writes, and to every
    // default an upgrade moves on an instance that never edited it: say so in
    // the commit that regenerates this with `-u`.
    await expect(pinText(synced)).toMatchFileSnapshot("../fixtures/reference-data/kernel.json");
  });

  it("changes nothing on a second sync", async () => {
    await withoutRestoredRows(prisma);
    await sync();
    const before = await snapshot();
    const second = await sync();
    const touched = second.definitions.filter(
      (d) =>
        d.created.length + d.converged.length + d.defaultUpdated.length + d.customised.length > 0,
    );
    expect(touched.map((d) => d.definition)).toEqual([]);
    expect(second.definitions.map((d) => d.definition).toSorted()).toEqual(KERNEL_KEYS.toSorted());
    expect(differences(before, await snapshot())).toEqual([]);
  });

  it("keeps a system role's name, reasserts isSystem, and reconciles its grants (AC2)", async () => {
    await sync({ only: ["authz.system-roles"] });
    const role = await prisma.role.findUniqueOrThrow({
      where: { key: "editor" },
      include: { capabilities: true },
    });
    const dropped = role.capabilities[0]!.capability;
    // A grant the editor must not hold: one only the super admin has.
    const superAdmin = await prisma.roleCapability.findMany({
      where: { role: { key: "super_admin" } },
    });
    const held = new Set(role.capabilities.map((grant) => grant.capability));
    const foreign = superAdmin.find((grant) => !held.has(grant.capability))!.capability;
    await prisma.role.update({
      where: { id: role.id },
      data: { name: "Writers", isSystem: false, level: 1 },
    });
    await prisma.roleCapability.delete({
      where: { roleId_capability: { roleId: role.id, capability: dropped } },
    });
    await prisma.roleCapability.create({ data: { roleId: role.id, capability: foreign } });

    await sync({ only: ["authz.system-roles"] });
    const after = await prisma.role.findUniqueOrThrow({
      where: { key: "editor" },
      include: { capabilities: true },
    });
    const grants = after.capabilities.map((grant) => grant.capability);
    expect(after.name).toBe("Writers");
    expect(after.isSystem).toBe(true);
    expect(after.level).toBe(role.level);
    expect(grants).toContain(dropped);
    expect(grants).not.toContain(foreign);
    expect(grants.sort()).toEqual(role.capabilities.map((grant) => grant.capability).sort());
  });

  it("seeds the system roles in the instance's language, follows it on an untouched role, and keeps an edited one (#221)", async () => {
    const persian = { ...CONTEXT, defaultLocale: "fa" };
    await sync({ only: ["authz.system-roles"] });
    const named = async (key: string) =>
      prisma.role.findUniqueOrThrow({ where: { key }, select: { name: true, description: true } });
    expect(await named("super_admin")).toEqual({
      name: "Super admin",
      description: "Every administrative capability except the developer-only tier.",
    });

    // An operator renames one; the instance's language becomes Persian.
    await prisma.role.update({ where: { key: "editor" }, data: { name: "Writers" } });
    await sync({ only: ["authz.system-roles"], context: persian });
    expect(await named("super_admin")).toEqual({
      name: "مدیر ارشد",
      description: "همهٔ دسترسی‌های مدیریتی، جز سطح ویژهٔ توسعه‌دهنده.",
    });
    expect((await named("editor")).name).toBe("Writers");

    // The instance changes its default language later: an untouched role
    // follows on the next sync, the edited one is still the operator's.
    await sync({ only: [kernelSettings.key] });
    await prisma.setting.update({ where: { key: "i18n_default_locale" }, data: { value: "en" } });
    await sync({ only: ["authz.system-roles"], context: persian });
    expect((await named("super_admin")).name).toBe("Super admin");
    expect((await named("editor")).name).toBe("Writers");

    // A fresh install in Persian is seeded in Persian from the start.
    await resetDatabase();
    await sync({ only: ["authz.system-roles"], context: persian });
    expect((await named("fulfillment")).name).toBe("پردازش سفارش");
  });

  it("🔒 busts a holder's cached capabilities when a sync changes their role's grants", async () => {
    await sync({ only: ["authz.system-roles"] });
    const role = await prisma.role.findUniqueOrThrow({
      where: { key: "editor" },
      include: { capabilities: true },
    });
    const held = new Set(role.capabilities.map((grant) => grant.capability));
    const foreign = (
      await prisma.roleCapability.findMany({ where: { role: { key: "super_admin" } } })
    ).find((grant) => !held.has(grant.capability))!.capability;
    const user = await prisma.user.create({ data: { email: "holder@example.com" } });
    await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
    // A grant the code does not give the role, written behind the admin
    // service's back, and now in the holder's cached answer.
    await prisma.roleCapability.create({ data: { roleId: role.id, capability: foreign } });
    expect(await resolveCapabilities(user.id)).toContain(foreign);

    const report = await sync({ only: ["authz.system-roles"] });
    expect(report.failed).toEqual([]);
    expect(await resolveCapabilities(user.id)).not.toContain(foreign);
  });

  it("🔒 makes the SMTP channel from the environment, its password through secret-box (AC3)", async () => {
    await sync({ only: ["notifications.default-channel"] });
    const channel = await prisma.notificationChannel.findUniqueOrThrow({
      where: { name: "Default SMTP" },
    });
    const config = channel.config as Record<string, unknown>;
    expect(channel).toMatchObject({ type: "EMAIL_SMTP", isDefault: true, isActive: true });
    expect(config).toMatchObject({
      host: "smtp.example.com",
      user: "mailer@example.com",
      fromEmail: "orders@example.com",
      fromName: "Quarkino Demo",
    });
    expect(config).not.toHaveProperty("pass");
    expect(config).not.toHaveProperty("passwordDigest");
    expect(config.password).not.toContain(SMTP_PASS);
    expect(decryptSecret(config.password as string)).toBe(SMTP_PASS);

    const stored = JSON.stringify(await prisma.referenceDataLedger.findMany());
    expect(stored).not.toContain(SMTP_PASS);
  });

  it("makes no SMTP channel when SMTP_HOST is unset (AC3)", async () => {
    vi.stubEnv("SMTP_HOST", "");
    const report = await sync({ only: ["notifications.default-channel"] });
    expect(report.definitions[0]!.rows).toBe(0);
    expect(await prisma.notificationChannel.count()).toBe(0);
  });

  it("keeps a channel the operator edited, and follows the environment on one they did not (AC3)", async () => {
    await sync({ only: ["notifications.default-channel"] });
    vi.stubEnv("SMTP_PASS", "a-rotated-password");
    const rotated = await sync({ only: ["notifications.default-channel"] });
    expect(rotated.definitions[0]!.defaultUpdated).toEqual(["Default SMTP"]);
    const channel = await prisma.notificationChannel.findUniqueOrThrow({
      where: { name: "Default SMTP" },
    });
    const config = channel.config as Record<string, unknown>;
    expect(decryptSecret(config.password as string)).toBe("a-rotated-password");

    await prisma.notificationChannel.update({
      where: { id: channel.id },
      data: { config: { ...config, host: "relay.operator.example" } },
    });
    vi.stubEnv("SMTP_HOST", "smtp.elsewhere.example");
    const edited = await sync({ only: ["notifications.default-channel"] });
    expect(edited.definitions[0]!.customised).toEqual(["Default SMTP"]);
    const kept = await prisma.notificationChannel.findUniqueOrThrow({
      where: { name: "Default SMTP" },
    });
    expect((kept.config as Record<string, unknown>).host).toBe("relay.operator.example");
  });

  it("🔔 converges the event catalogue and keeps an operator's switch and wording (AC4)", async () => {
    const notifications = [
      "notifications.events",
      "notifications.routes",
      "notifications.templates",
      "notifications.translations",
    ];
    await sync({ only: notifications });
    const event = await prisma.notificationEvent.findFirstOrThrow({ where: { isEnabled: true } });
    await prisma.notificationEvent.update({
      where: { key: event.key },
      data: { label: "An operator's label", isEnabled: false },
    });
    const persian = await prisma.notificationTemplate.findFirstOrThrow({ where: { locale: "fa" } });
    await prisma.notificationTemplate.update({
      where: { id: persian.id },
      data: { subject: "متن اپراتور", isCustomized: true },
    });

    const report = await sync({ only: notifications });
    const after = await prisma.notificationEvent.findUniqueOrThrow({ where: { key: event.key } });
    // The label is code: the panel and the audit log read it.
    expect(after.label).toBe(event.label);
    // Whether it sends is the operator's.
    expect(after.isEnabled).toBe(false);
    const kept = await prisma.notificationTemplate.findUniqueOrThrow({ where: { id: persian.id } });
    expect(kept.subject).toBe("متن اپراتور");
    const byKey = Object.fromEntries(report.definitions.map((d) => [d.definition, d]));
    expect(byKey["notifications.events"]!.converged).toEqual([event.key]);
    expect(byKey["notifications.events"]!.customised).toEqual([event.key]);
    expect(byKey["notifications.translations"]!.customised).toEqual([
      `${persian.eventKey}:${persian.channelKind}:${persian.audience}:fa`,
    ]);
  });

  it("converges a country, and keeps a province an operator renamed", async () => {
    await sync({ only: ["reference.countries", "reference.divisions"] });
    await prisma.country.update({ where: { code: "DE" }, data: { name: "Deutschland" } });
    const province = await prisma.division.findFirstOrThrow({ where: { level: "PROVINCE" } });
    await prisma.division.update({ where: { id: province.id }, data: { name: "Renamed" } });

    await sync({ only: ["reference.countries", "reference.divisions"] });
    expect((await prisma.country.findUniqueOrThrow({ where: { code: "DE" } })).name).toBe(
      "Germany",
    );
    expect((await prisma.division.findUniqueOrThrow({ where: { id: province.id } })).name).toBe(
      "Renamed",
    );
  });
});
