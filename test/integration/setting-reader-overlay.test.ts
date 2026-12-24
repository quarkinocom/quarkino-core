import { describe, expect, it, beforeEach, beforeAll, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { SettingType } from "../../src/generated/prisma/enums.js";

/**
 * One test per settings reader that the overlay actually reaches it
 * (M62b T62.1, #674 — AC 3, AC 4 and AC 6).
 *
 * ## Why this is not a test of the resolver
 *
 * `resolveSettingValue` already had coverage, and the resolver was never the
 * broken part. What had never been asserted is that anything CALLS it: eleven
 * of the twelve readers in `src/services/settings/` went straight to
 * `findSetting`, so every per-organisation claim made about their keys was
 * false for a reason no resolver test could see. So each case below goes
 * through the READER — `getSiteName`, `getLegalEntity`, `getVisitConfig` — and
 * a resolver that worked perfectly while nothing called it would fail every
 * one of them.
 *
 * ## The expectation is derived, not typed
 *
 * No row below says "this one is served" or "this one is refused". Each says
 * what the instance stores, what the tenant stores, and what the reader returns
 * for each; which of the two is expected comes from `isOverridable(key, group)`
 * at run time. That is what makes the table follow the classification instead
 * of asserting a snapshot of it: move `commerce` out of `INSTANCE_ONLY_GROUPS`
 * and these tests change their minds, in the same direction as the code.
 *
 * The group each row names is cross-checked against the SEEDED row where the
 * key is seeded, so a row cannot quietly claim a classification the registry
 * does not give it.
 *
 * ## AC 4 is the security half and it is the same table
 *
 * A key the instance keeps has its override refused **on the way out**: the row
 * is written into `organization_settings` first, exactly as a re-classification
 * would leave it there, and the reader must still answer with the instance's
 * value. Every instance-only row below is that assertion.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { prisma, resetDatabase } = await import("../helpers/db.js");
// A storefront setting's override states content.setting.changed, and the event catalogue is the
// modules': this file writes overrides with no app, so it composes them (M76 D76.4).
const { composeFirstParty } = await import("../helpers/composition.js");
await composeFirstParty();
const { kernelSettings, commerceSettings, contentSettings, engagementSettings } =
  await import("../../src/services/settings/reference-data.js");
const { securitySettings } = await import("../../src/services/security/reference-data.js");
const { notificationSettings } = await import("../../src/services/notifications/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");
const { isOverridable } = await import("../../src/services/settings/setting-overrides.js");
const { organizationById } = await import("../../src/services/settings/setting-resolution.js");
const { upsertOverride } =
  await import("../../src/repositories/settings/organization-setting.repository.js");

const siteIdentity = await import("../../src/services/settings/site-identity.js");
const seo = await import("../../src/services/settings/seo-settings.js");
const ugc = await import("../../src/services/settings/ugc-settings.js");
const cases = await import("../../src/services/settings/case-settings.js");
const media = await import("../../src/services/settings/media-settings.js");
const reports = await import("../../src/services/settings/report-settings.js");
const workflow = await import("../../src/services/settings/workflow-settings.js");
const security = await import("../../src/services/settings/security-settings.js");
const engagement = await import("../../src/services/settings/engagement-settings.js");
const auth = await import("../../src/services/settings/auth-settings.js");
const notifications = await import("../../src/services/settings/notification-settings.js");
const commerce = await import("../../src/services/commerce/commerce-settings.js");
const legal = await import("../../src/services/settings/legal-settings.js");

type Org = { id: string; isRoot: boolean } | null | undefined;

interface Case {
  /** The reader module, as the derived guard names it. */
  module: string;
  key: string;
  /** The registry group. Cross-checked against the seed where the key is seeded. */
  group: string;
  type: SettingType;
  /** What the instance stores, and what the reader returns for it. */
  base: unknown;
  baseResult: unknown;
  /** What the tenant stores, and what the reader would return if it is served. */
  override: unknown;
  overrideResult: unknown;
  read: (organization: Org) => Promise<unknown>;
}

const CASES: Case[] = [
  {
    module: "site-identity.ts",
    key: siteIdentity.SITE_TITLE_KEY,
    group: "general",
    type: "TEXT",
    base: "Instance Atelier",
    baseResult: "Instance Atelier",
    override: "Tenant Atelier",
    overrideResult: "Tenant Atelier",
    read: (org) => siteIdentity.getSiteName(org),
  },
  {
    module: "seo-settings.ts",
    key: seo.SEO_DEFAULT_TITLE_KEY,
    group: "seo",
    type: "TEXT",
    base: "Instance title",
    baseResult: "Instance title",
    override: "Tenant title",
    overrideResult: "Tenant title",
    read: async (org) => (await seo.getSeoDefaults(org)).defaultTitle,
  },
  {
    module: "ugc-settings.ts",
    key: ugc.UGC_MAX_LINKS_KEY,
    group: "ugc",
    type: "NUMBER",
    base: 3,
    baseResult: 3,
    override: 7,
    overrideResult: 7,
    read: async (org) => (await ugc.getUgcAntiAbuseConfig(org)).maxLinks,
  },
  {
    // The anti-automation cost — `INSTANCE_ONLY_KEYS`, in a group that is
    // otherwise overridable. A tenant could lower it to zero.
    module: "ugc-settings.ts",
    key: ugc.UGC_POW_BITS_KEY,
    group: "ugc",
    type: "NUMBER",
    base: 4,
    baseResult: 4,
    override: 0,
    overrideResult: 0,
    read: (org) => ugc.getUgcPowBits(org),
  },
  {
    module: "case-settings.ts",
    key: cases.CASE_TRACKING_PREFIX_KEY,
    group: "cases",
    type: "TEXT",
    base: "INST",
    baseResult: "INST",
    override: "TEN",
    overrideResult: "TEN",
    read: (org) => cases.getCaseTrackingPrefix(org),
  },
  {
    module: "media-settings.ts",
    key: media.GATED_DOWNLOAD_TTL_HOURS_KEY,
    group: "media",
    type: "NUMBER",
    base: 5,
    baseResult: 5 * 60 * 60 * 1000,
    override: 9,
    overrideResult: 9 * 60 * 60 * 1000,
    read: async (org) => (await media.getGatedDownloadPolicy(org)).ttlMs,
  },
  {
    module: "report-settings.ts",
    key: reports.REPORT_TIMEZONE_KEY,
    group: "commerce",
    type: "TEXT",
    base: "Europe/Rome",
    baseResult: "Europe/Rome",
    override: "Asia/Tehran",
    overrideResult: "Asia/Tehran",
    read: (org) => reports.getReportTimeZone(org),
  },
  {
    module: "workflow-settings.ts",
    key: workflow.CONTENT_VERSION_KEEP_KEY,
    group: "frontend",
    type: "NUMBER",
    base: 12,
    baseResult: 12,
    override: 30,
    overrideResult: 30,
    read: (org) => workflow.getVersionKeep(org),
  },
  {
    module: "security-settings.ts",
    key: security.TRUSTED_DEVICE_DAYS_KEY,
    group: "security",
    type: "NUMBER",
    base: 11,
    baseResult: 11,
    override: 22,
    overrideResult: 22,
    read: (org) => security.getTrustedDeviceDays(org),
  },
  {
    // The lifetime of a stored copy of somebody's entire account —
    // `INSTANCE_ONLY_KEYS`, inside the same overridable `security` group as the
    // row above it. The two together are what AC 4 is about.
    module: "security-settings.ts",
    key: security.DATA_EXPORT_TTL_HOURS_KEY,
    group: "security",
    type: "NUMBER",
    base: 5,
    baseResult: 5,
    override: 300,
    overrideResult: 300,
    read: (org) => security.getDataExportTtlHours(org),
  },
  {
    module: "engagement-settings.ts",
    key: engagement.VISIT_TRENDING_WINDOW_DAYS_KEY,
    group: "visits",
    type: "NUMBER",
    base: 5,
    baseResult: 5,
    override: 9,
    overrideResult: 9,
    read: async (org) => (await engagement.getVisitConfig(org)).trendingWindowDays,
  },
  {
    module: "engagement-settings.ts",
    key: engagement.VISIT_SALT_ROTATION_DAYS_KEY,
    group: "visits",
    type: "NUMBER",
    base: 20,
    baseResult: 20,
    override: 60,
    overrideResult: 60,
    read: async (org) => (await engagement.getVisitConfig(org)).saltRotationDays,
  },
  {
    module: "auth-settings.ts",
    key: auth.AUTH_METHODS_KEY,
    group: auth.AUTH_SETTINGS_GROUP,
    type: "TEXT",
    base: "otp",
    baseResult: "otp",
    override: "otp,password",
    overrideResult: "otp,password",
    read: async (org) => (await auth.enabledMethods(org)).join(","),
  },
  {
    module: "notification-settings.ts",
    key: notifications.OPS_NOTIFICATION_EMAILS_KEY,
    group: "notifications",
    type: "TEXT",
    base: "instance@example.com",
    baseResult: "instance@example.com",
    override: "tenant@example.com",
    overrideResult: "tenant@example.com",
    read: async (org) => (await notifications.getOpsRecipients(org)).join(","),
  },
  {
    // F50.3's own key. Instance-wide because `commerce` is denied — and since
    // T62.1 that is the ONLY thing keeping it so.
    module: "commerce-settings.ts",
    key: commerce.ORDER_CLOSE_AFTER_DAYS_KEY,
    group: "commerce",
    type: "NUMBER",
    base: 30,
    baseResult: 30,
    override: 60,
    overrideResult: 60,
    read: (org) => commerce.getOrderCloseAfterDays(org),
  },
  {
    // `legal` is NOT a denied group, so the seller's registered name is one a
    // tenant may answer for itself — which is the classification's decision and
    // no longer any reader's.
    module: "legal-settings.ts",
    key: legal.LEGAL_NAME_KEY,
    group: "legal",
    type: "TEXT",
    base: "Instance Ltd",
    baseResult: "Instance Ltd",
    override: "Tenant Ltd",
    overrideResult: "Tenant Ltd",
    read: async (org) => (await legal.getLegalEntity(org)).legalName,
  },
];

let tenantId: string;

async function makeTenant(): Promise<string> {
  const org = await prisma.organization.create({
    data: { key: `tenant-${Math.random().toString(36).slice(2, 8)}`, name: "Tenant" },
  });
  return org.id;
}

/** Write the instance row, keeping the seeded definition where there is one. */
async function writeInstanceValue(entry: Case): Promise<void> {
  const existing = await prisma.setting.findUnique({ where: { key: entry.key } });
  if (existing) {
    // The install is the authority on the group. A row here claiming a different
    // one would compute its expectation from a classification the registry
    // never applies.
    expect(existing.group, `${entry.key} is seeded in group "${existing.group}"`).toBe(entry.group);
    await prisma.setting.update({
      where: { key: entry.key },
      data: { value: entry.base as never },
    });
    return;
  }
  await prisma.setting.create({
    data: {
      key: entry.key,
      group: entry.group,
      label: entry.key,
      type: entry.type,
      value: entry.base as never,
    },
  });
}

beforeAll(async () => {
  await resetDatabase();
});

beforeEach(async () => {
  await resetDatabase();
  // Every shipped setting, so each case's group is checked against the one
  // an install writes.
  await syncReference(
    kernelSettings,
    commerceSettings,
    contentSettings,
    engagementSettings,
    securitySettings,
    notificationSettings,
  );
  tenantId = await makeTenant();
});

describe("every reader in src/services/settings resolves the overlay", () => {
  it("the table covers every reader the derived guard knows about", () => {
    // The completeness half. `setting-reader-overlay.test.ts` derives WHICH
    // files are readers; this asserts each of them has a case here, so a
    // new reader cannot ship with the guard green and no behaviour
    // asserted through it.
    const covered = new Set(CASES.map((c) => c.module));
    expect([...covered].sort()).toEqual([
      "auth-settings.ts",
      "case-settings.ts",
      "commerce-settings.ts",
      "engagement-settings.ts",
      "legal-settings.ts",
      "media-settings.ts",
      "notification-settings.ts",
      "report-settings.ts",
      "security-settings.ts",
      "seo-settings.ts",
      "site-identity.ts",
      "ugc-settings.ts",
      "workflow-settings.ts",
    ]);
  });

  it("the table exercises BOTH branches, across several readers", () => {
    // A derived expectation and a broken `isOverridable` look identical from
    // the verdict side: if every row came out instance-only, sixteen tests
    // would pass having proved only that the instance's value is returned.
    const served = CASES.filter((c) => isOverridable(c.key, c.group));
    const kept = CASES.filter((c) => !isOverridable(c.key, c.group));
    expect(served.length, "no row proves an override is SERVED").toBeGreaterThanOrEqual(5);
    expect(kept.length, "no row proves an override is REFUSED").toBeGreaterThanOrEqual(8);
    expect(new Set(served.map((c) => c.module)).size).toBeGreaterThanOrEqual(4);
    expect(new Set(kept.map((c) => c.module)).size).toBeGreaterThanOrEqual(6);
    // Three readers carry a row of each kind, so "the classification decides"
    // is asserted WITHIN one module and not only between modules.
    // `commerce-settings.ts` was the fourth until M76 T76.2 split the seller's
    // identity out of it into `legal-settings.ts`: every key it has left is in
    // the `commerce` group, which the instance keeps.
    const both = [...new Set(CASES.map((c) => c.module))].filter(
      (m) => served.some((c) => c.module === m) && kept.some((c) => c.module === m),
    );
    expect(both.sort()).toEqual([
      "engagement-settings.ts",
      "security-settings.ts",
      "ugc-settings.ts",
    ]);
  });

  it.each(CASES.map((entry) => [`${entry.module} · ${entry.key}`, entry] as const))(
    "%s",
    async (_label, entry) => {
      await writeInstanceValue(entry);
      await upsertOverride(tenantId, entry.key, entry.override as never);

      const overridable = isOverridable(entry.key, entry.group);
      const expected = overridable ? entry.overrideResult : entry.baseResult;

      // AC 3 for an overridable key; AC 4 for one the instance keeps — the
      // override row EXISTS in both, and the classification is what decides.
      expect(
        await entry.read(organizationById(tenantId)),
        overridable
          ? `${entry.key} is overridable, so the reader must serve the tenant's value`
          : `${entry.key} is instance-only, so the stored override must be refused on the way out`,
      ).toEqual(expected);

      // And the instance is never affected by a tenant's row, either way.
      expect(await entry.read(null), "the instance reads its own value").toEqual(entry.baseResult);
      expect(
        await entry.read(organizationById("org_root")),
        "root IS the instance (T33.4b)",
      ).toEqual(entry.baseResult);
    },
  );
});

/**
 * The overlay must not turn one settings read into N queries per request
 * (AC 6).
 *
 * Counted rather than timed: a timing assertion passes on a fast machine with
 * an N+1 still in it, and this change touches every hot path in the
 * application. The number is asserted on the DELEGATE, so a reader that fanned
 * out into one round trip per key would fail here whatever the wall clock said.
 */
describe("the overlay costs a bounded number of queries (AC 6)", () => {
  async function countReads<T>(run: () => Promise<T>): Promise<{
    result: T;
    registry: number;
    overlay: number;
  }> {
    const spies = [
      vi.spyOn(prisma.setting, "findUnique"),
      vi.spyOn(prisma.setting, "findMany"),
      vi.spyOn(prisma.organizationSetting, "findUnique"),
      vi.spyOn(prisma.organizationSetting, "findMany"),
    ];
    try {
      const result = await run();
      return {
        result,
        registry: spies[0]!.mock.calls.length + spies[1]!.mock.calls.length,
        overlay: spies[2]!.mock.calls.length + spies[3]!.mock.calls.length,
      };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  beforeEach(async () => {
    for (const entry of CASES) await writeInstanceValue(entry);
  });

  it("a five-key reader costs one query at the instance and two for a tenant", async () => {
    const instance = await countReads(() => seo.getSeoDefaults(null));
    expect(instance.registry, "the five registry rows come back in one batched read").toBe(1);
    expect(instance.overlay, "no organisation means no overlay lookup at all").toBe(0);

    const tenant = await countReads(() => seo.getSeoDefaults(organizationById(tenantId)));
    expect(tenant.registry).toBe(1);
    expect(tenant.overlay, "the overrides come back in one read, not one per key").toBe(1);
  });

  it("the cost does not grow with the number of keys a reader asks for", async () => {
    // Four keys, five keys and one key must all cost the same, which is the
    // whole of "not N queries per request".
    //
    // 🔴 `getAntiAutomationConfig` used to be the fourth row and cannot be any
    // more: #812 classified its four keys as instance-only — signing in happens
    // before an organisation is known, so a per-tenant lockout threshold or PoW
    // difficulty has no request to apply to — which makes it a reader that pays
    // NOTHING for the overlay. That is the property the test below asserts, so
    // the reader moved rather than the assertion being loosened. Its place here
    // is taken by `getTrustedDeviceDays`, the one key in `security-settings.ts`
    // that stays overridable, so the module is still represented in a list
    // about overlay cost.
    const readers: [string, () => Promise<unknown>][] = [
      ["visit config (4 keys)", () => engagement.getVisitConfig(organizationById(tenantId))],
      ["seo defaults (5 keys)", () => seo.getSeoDefaults(organizationById(tenantId))],
      ["legal entity (4 keys)", () => legal.getLegalEntity(organizationById(tenantId))],
      ["trusted device (1 key)", () => security.getTrustedDeviceDays(organizationById(tenantId))],
    ];
    for (const [label, run] of readers) {
      const { registry, overlay } = await countReads(run);
      expect(registry, `${label}: registry reads`).toBe(1);
      expect(overlay, `${label}: overlay reads`).toBe(1);
    }
  });

  it("a key the instance keeps costs NO overlay query", async () => {
    // The classification is consulted before the second read, not after it, so
    // an entirely instance-only reader pays nothing for the overlay existing.
    const { overlay } = await countReads(() => workflow.getVersionKeep(organizationById(tenantId)));
    expect(overlay, "content_version_keep is instance-only — there is nothing to look up").toBe(0);

    // And the same for a FOUR-key reader, which is the case #812 created:
    // every one of `getAntiAutomationConfig`'s keys is now instance-only, so
    // the whole reader short-circuits rather than batching an empty lookup.
    const antiAutomation = await countReads(() =>
      security.getAntiAutomationConfig(organizationById(tenantId)),
    );
    expect(
      antiAutomation.overlay,
      "an entirely instance-only reader must not pay for the overlay, however many keys it reads",
    ).toBe(0);
  });
});
