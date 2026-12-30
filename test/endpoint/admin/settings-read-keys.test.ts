import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { syncReference } = await import("../../helpers/reference.js");
const { MODULES } = await import("../../../src/modules/index.js");
const { isSettingsDefinition } = await import("../../../src/services/settings/reference-data.js");
const automation = await import("../../../src/services/automation/settings.js");
const limits = await import("../../../src/services/notifications/limits.js");
const quiet = await import("../../../src/services/notifications/reminders/quiet-hours.js");
const notFound = await import("../../../src/services/seo/not-found.service.js");
const orphans = await import("../../../src/services/media/orphans.js");
const exports_ = await import("../../../src/services/export/export.service.js");
const engagement = await import("../../../src/services/settings/engagement-settings.js");
const renewal = await import("../../../src/services/membership/renewal.service.js");
const term = await import("../../../src/services/membership/term.js");
const waitlist = await import("../../../src/services/inventory/waitlist.js");
const auth = await import("../../../src/services/settings/auth-settings.js");
const { TAX_RATE_EXPIRING_DAYS_DEFAULT } = await import("../../../src/config/constants.js");
const redirect = await import("../../../src/services/seo/redirect-target.js");
const verification = await import("../../../src/services/inventory/verification.js");
const reports = await import("../../../src/services/reports/tax-report.service.js");
const site = await import("../../../src/services/settings/site-identity.js");
const security = await import("../../../src/services/settings/security-settings.js");
const { dunningPolicy } = renewal;

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  const definitions = MODULES.units.flatMap((unit) =>
    (unit.contributes.referenceData ?? []).filter(isSettingsDefinition),
  );
  await syncReference(...definitions);
});

/** [key, group, type, the value the reader falls back to when no row says otherwise] */
const READ_KEYS: [string, string, string, unknown][] = [
  [auth.AUTH_IDENTIFIERS_KEY, "auth", "TEXT", "email"],
  [auth.AUTH_METHODS_KEY, "auth", "TEXT", "otp,google"],
  [auth.AUTH_REQUIRED_IDENTIFIERS_KEY, "auth", "TEXT", "email"],
  [auth.AUTH_REGISTRATION_OPEN_KEY, "auth", "BOOLEAN", true],
  [auth.AUTH_GOOGLE_ENABLED_KEY, "auth", "BOOLEAN", true],
  [auth.AUTH_OTP_CODE_LENGTH_KEY, "auth", "NUMBER", auth.OTP_POLICY_BOUNDS.codeLength.fallback],
  [auth.AUTH_OTP_CODE_TTL_SECONDS_KEY, "auth", "NUMBER", 600],
  [auth.AUTH_OTP_RESEND_AFTER_SECONDS_KEY, "auth", "NUMBER", 0],
  [auth.AUTH_OTP_MAX_ATTEMPTS_KEY, "auth", "NUMBER", 5],
  [auth.AUTH_PASSWORD_MIN_LENGTH_KEY, "auth", "NUMBER", auth.DEFAULT_PASSWORD_MIN_LENGTH],
  [auth.AUTH_PASSWORD_MAX_LENGTH_KEY, "auth", "NUMBER", auth.PASSWORD_MAX_LENGTH_BOUNDS.fallback],
  [auth.AUTH_ACCOUNT_MERGE_KEY, "auth", "SELECT", "off"],
  [auth.AUTH_SESSION_IDLE_DAYS_KEY, "auth", "NUMBER", null],
  [auth.AUTH_SESSION_MAX_DAYS_KEY, "auth", "NUMBER", null],
  [
    automation.SPEND_ALERT_THRESHOLD_KEY,
    "automation",
    "NUMBER",
    automation.DEFAULTS.spendAlertMinor,
  ],
  [automation.RATE_ALERT_CALLS_KEY, "automation", "NUMBER", automation.DEFAULTS.rateAlertCalls],
  [
    automation.RATE_ALERT_WINDOW_KEY,
    "automation",
    "NUMBER",
    automation.DEFAULTS.rateAlertWindowMinutes,
  ],
  [automation.ACTOR_RATE_LIMIT_KEY, "automation", "NUMBER", automation.DEFAULTS.actorCallsPerHour],
  [
    automation.INSTANCE_RATE_LIMIT_KEY,
    "automation",
    "NUMBER",
    automation.DEFAULTS.instanceCallsPerHour,
  ],
  [automation.USAGE_CURRENCY_KEY, "automation", "TEXT", automation.DEFAULTS.usageCurrency],
  [automation.BREAKER_THRESHOLD_KEY, "automation", "NUMBER", automation.DEFAULTS.breakerThreshold],
  [
    automation.BREAKER_COOLDOWN_KEY,
    "automation",
    "NUMBER",
    automation.DEFAULTS.breakerCooldownSeconds,
  ],
  [
    automation.BULK_TRANSLATE_MAX_ENTRIES_KEY,
    "automation",
    "NUMBER",
    automation.DEFAULTS.bulkTranslateMaxEntries,
  ],
  [limits.KILL_SWITCH_KEY, "notifications", "BOOLEAN", false],
  [limits.SPEND_ALERT_KEY, "notifications", "NUMBER", limits.DEFAULTS.spendAlertMinor],
  [limits.RATE_ALERT_SENDS_KEY, "notifications", "NUMBER", limits.DEFAULTS.rateAlertSends],
  [limits.RATE_ALERT_WINDOW_KEY, "notifications", "NUMBER", limits.DEFAULTS.rateAlertWindowMinutes],
  [limits.USAGE_CURRENCY_KEY, "notifications", "TEXT", limits.DEFAULTS.usageCurrency],
  [limits.BREAKER_THRESHOLD_KEY, "notifications", "NUMBER", limits.DEFAULTS.breakerThreshold],
  [limits.BREAKER_COOLDOWN_KEY, "notifications", "NUMBER", limits.DEFAULTS.breakerCooldownSeconds],
  [limits.RATE_PER_WINDOW_KEY, "notifications", "NUMBER", null],
  [limits.RATE_WINDOW_SECONDS_KEY, "notifications", "NUMBER", null],
  [limits.MAX_ATTEMPTS_KEY, "notifications", "NUMBER", null],
  [quiet.QUIET_START_KEY, "notifications", "NUMBER", null],
  [quiet.QUIET_END_KEY, "notifications", "NUMBER", null],
  [quiet.QUIET_TIMEZONE_KEY, "notifications", "TEXT", quiet.DEFAULTS.timezone],
  [quiet.CAP_PER_WINDOW_KEY, "notifications", "NUMBER", quiet.DEFAULTS.capPerWindow],
  [quiet.CAP_WINDOW_KEY, "notifications", "NUMBER", quiet.DEFAULTS.capWindowHours],
  ["notifications_tracking_base_url", "notifications", "URL", null],
  [notFound.NOT_FOUND_MAX_PATHS_KEY, "seo", "NUMBER", notFound.DEFAULT_MAX_COLLECTED_PATHS],
  [notFound.NOT_FOUND_RESURFACE_KEY, "seo", "NUMBER", 0],
  [redirect.REDIRECT_ALLOWED_HOSTS_KEY, "seo", "TEXTAREA", ""],
  [orphans.ORPHAN_GRACE_DAYS_KEY, "media", "NUMBER", orphans.DEFAULT_ORPHAN_GRACE_DAYS],
  [exports_.FILE_TTL_SETTING_KEY, "security", "NUMBER", exports_.DEFAULT_FILE_TTL_DAYS],
  [security.IMPERSONATION_NOTIFY_KEY, "security", "BOOLEAN", true],
  [
    engagement.VISIT_DEDUPE_WINDOW_MINUTES_KEY,
    "visits",
    "NUMBER",
    engagement.DEFAULT_VISIT_DEDUPE_WINDOW_MINUTES,
  ],
  [
    engagement.VISIT_SALT_ROTATION_DAYS_KEY,
    "visits",
    "NUMBER",
    engagement.DEFAULT_VISIT_SALT_ROTATION_DAYS,
  ],
  [
    engagement.VISIT_AGGREGATION_BATCH_DAYS_KEY,
    "visits",
    "NUMBER",
    engagement.DEFAULT_VISIT_AGGREGATION_BATCH_DAYS,
  ],
  [
    engagement.VISIT_TRENDING_WINDOW_DAYS_KEY,
    "visits",
    "NUMBER",
    engagement.DEFAULT_VISIT_TRENDING_WINDOW_DAYS,
  ],
  [
    engagement.VISIT_RETENTION_DAYS_KEY,
    "visits",
    "NUMBER",
    engagement.DEFAULT_VISIT_RETENTION_DAYS,
  ],
  [
    engagement.REACTION_RATE_PER_MINUTE_KEY,
    "ugc",
    "NUMBER",
    engagement.DEFAULT_REACTION_RATE_PER_MINUTE,
  ],
  ["commerce_tax_rate_expiring_days", "commerce", "NUMBER", TAX_RATE_EXPIRING_DAYS_DEFAULT],
  [renewal.DUNNING_ATTEMPTS_SETTING_KEY, "commerce", "NUMBER", renewal.DEFAULT_DUNNING_ATTEMPTS],
  [
    renewal.DUNNING_SPACING_SETTING_KEY,
    "commerce",
    "TEXT",
    renewal.DEFAULT_DUNNING_SPACING_DAYS.join(","),
  ],
  [term.LAPSE_THRESHOLD_SETTING_KEY, "commerce", "NUMBER", term.DEFAULT_LAPSE_THRESHOLD_DAYS],
  [waitlist.CLAIM_WINDOW_HOURS_KEY, "commerce", "NUMBER", waitlist.CLAIM_WINDOW_HOURS_DEFAULT],
  [verification.SERIAL_VERIFICATION_ENABLED_KEY, "commerce", "BOOLEAN", false],
  [verification.SERIAL_VERIFICATION_FIELDS_KEY, "commerce", "TEXT", ""],
  [reports.REPORT_SOURCE_KEY, "commerce", "SELECT", "orders"],
  [site.ORDER_NUMBER_FORMAT_KEY, "commerce", "SELECT", site.DEFAULT_ORDER_NUMBER_FORMAT],
  [site.ORDER_NUMBER_PREFIX_KEY, "commerce", "TEXT", site.NEUTRAL_ORDER_PREFIX],
];

describe("GET /admin/settings — F-217: a setting the code reads is offered", () => {
  it("🔴 F-217: every key a reader names is in the registry with its reader's default", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const rows: { key: string; group: string; type: string; value: unknown }[] = [];
    for (let page = 1; ; page += 1) {
      const res = await app.inject({
        method: "GET",
        url: `/admin/settings/?pageSize=100&page=${page}`,
        headers: { cookie: admin.cookie },
      });
      expect(res.statusCode).toBe(200);
      rows.push(...res.json().settings);
      if (rows.length >= res.json().total) break;
    }
    const byKey = new Map(rows.map((row) => [row.key, row] as const));
    for (const [key, group, type, value] of READ_KEYS) {
      const row = byKey.get(key);
      expect(row, `${key} is read by the code and offered nowhere`).toBeDefined();
      expect({ key, group: row!.group, type: row!.type, value: row!.value ?? null }).toEqual({
        key,
        group,
        type,
        value: value ?? null,
      });
    }
  });

  it("holds the limits the reader holds: a value outside them is refused at the save", async () => {
    const admin = await asAdmin(app, ["settings:manage"]);
    const save = (key: string, value: unknown) =>
      app.inject({
        method: "PATCH",
        url: `/admin/settings/${key}`,
        headers: { cookie: admin.cookie },
        payload: { value },
      });
    expect((await save("not_found_max_paths", 3)).statusCode).toBe(422);
    expect((await save("not_found_max_paths", 20)).statusCode).toBe(200);
    expect((await save("orphan_asset_grace_days", 0)).statusCode).toBe(422);
    expect((await save("visit_salt_rotation_days", 400)).statusCode).toBe(422);
  });

  it("reads a dunning schedule typed as text exactly as a list", async () => {
    await prisma.setting.update({
      where: { key: renewal.DUNNING_SPACING_SETTING_KEY },
      data: { value: "2, 4" },
    });
    expect((await dunningPolicy()).spacingDays).toEqual([2, 4]);
  });
});
