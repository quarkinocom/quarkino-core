import { DEFAULT_SMS_FORM } from "./render/contracts.js";
import { secretDigest, decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";
import { FALLBACK_LOCALE } from "../../i18n/locales.js";
import {
  defineReferenceData,
  type ReferenceFields,
  type ReferenceStore,
} from "../../data/reference/define.js";
import { tableStore } from "../../data/reference/stores.js";
import type { SettingSpec } from "../settings/setting-specs.js";
import { defineSettings } from "../settings/reference-data.js";
import { mirroredNotificationEvents } from "./events/registry.js";
import type { ResolvedNotificationEventDefinition } from "./events/define.js";
import { logger } from "../../lib/logger.js";
import type { NotificationAudience } from "../../generated/prisma/enums.js";

/**
 * The notification engine's reference data (M71 T71.3).
 *
 * - **The event catalogue converges** (T71.3 AC4): an event is code. Whether
 *   it is enabled is the operator's.
 * - **A route's primary step** exists for every channel and audience an event
 *   declares. Anything after it is the operator's configuration.
 * - **The English copy is a default**, and so is every translation: an
 *   operator edits wording. A template the panel has marked customised is
 *   never overwritten; one it has not is refreshed to newer copy.
 * - **The default SMTP channel** is made from `SMTP_*` and `EMAIL_FROM`, only
 *   when they are set, with its password through secret-box.
 */

const SINCE = "1.0.0";

const audiencesOf = (event: ResolvedNotificationEventDefinition): NotificationAudience[] => [
  ...(event.audience.user ? (["USER"] as const) : []),
  ...(event.audience.admin ? (["ADMIN"] as const) : []),
];

export const notificationEventCatalogue = defineReferenceData({
  key: "notifications.events",
  owner: "kernel",
  description: "Every notification event the code declares.",
  since: SINCE,
  converge: ["label", "description", "audienceUser", "audienceAdmin"],
  default: ["isEnabled", "smsForm"],
  rows: () =>
    mirroredNotificationEvents().map((event) => ({
      key: event.key,
      fields: {
        label: event.label,
        description: event.description ?? null,
        audienceUser: !!event.audience.user,
        audienceAdmin: !!event.audience.admin,
        isEnabled: true,
        smsForm: event.smsForm ?? DEFAULT_SMS_FORM,
      },
    })),
  store: tableStore({
    table: (tx) => tx.notificationEvent,
    keyColumn: "key",
    fields: ["label", "description", "audienceUser", "audienceAdmin", "isEnabled", "smsForm"],
  }),
});

/** `event:channel:audience`, and the locale for a template. */
const tupleKey = (...parts: string[]) => parts.join(":");
function tupleOf(key: string) {
  const [eventKey, channelKind, audience, locale] = key.split(":");
  return {
    eventKey: eventKey!,
    channelKind: channelKind!,
    audience: audience as NotificationAudience,
    locale,
  };
}

const routeStore: ReferenceStore = {
  async read(tx, keys) {
    const rows = await tx.notificationEventChannel.findMany({
      where: {
        position: 0,
        eventKey: { in: [...new Set(keys.map((key) => tupleOf(key).eventKey))] },
      },
    });
    return new Map<string, ReferenceFields>(
      rows.map((row) => [
        tupleKey(row.eventKey, row.channelKind, row.audience),
        { isEnabled: row.isEnabled },
      ]),
    );
  },
  async create(tx, row) {
    const { eventKey, channelKind, audience } = tupleOf(row.key);
    await tx.notificationEventChannel.create({
      data: {
        eventKey,
        channelKind,
        audience,
        position: 0,
        isEnabled: row.fields.isEnabled as boolean,
      },
    });
  },
  async update(tx, key, fields) {
    const { eventKey, channelKind, audience } = tupleOf(key);
    await tx.notificationEventChannel.update({
      where: {
        eventKey_channelKind_audience_position: { eventKey, channelKind, audience, position: 0 },
      },
      data: fields,
    });
  },
};

export const notificationRoutes = defineReferenceData({
  key: "notifications.routes",
  owner: "kernel",
  description: "The primary step of every route an event declares, one per channel and audience.",
  dependsOn: ["notifications.events"],
  since: SINCE,
  converge: [],
  default: ["isEnabled"],
  rows: () =>
    mirroredNotificationEvents().flatMap((event) =>
      event.channels.flatMap((channelKind) =>
        audiencesOf(event).map((audience) => ({
          key: tupleKey(event.key, channelKind, audience),
          // A metered kind an event seeds off is off until the operator says (`routedOffByDefault`).
          fields: { isEnabled: !(event.routedOffByDefault ?? []).includes(channelKind) },
        })),
      ),
    ),
  store: routeStore,
});

const templateStore: ReferenceStore = {
  async read(tx, keys) {
    const rows = await tx.notificationTemplate.findMany({
      where: { eventKey: { in: [...new Set(keys.map((key) => tupleOf(key).eventKey))] } },
    });
    return new Map<string, ReferenceFields>(
      rows.map((row) => [
        tupleKey(row.eventKey, row.channelKind, row.audience, row.locale),
        { subject: row.subject, body: row.body, isCustomized: row.isCustomized },
      ]),
    );
  },
  async create(tx, row) {
    const { eventKey, channelKind, audience, locale } = tupleOf(row.key);
    await tx.notificationTemplate.create({
      data: {
        eventKey,
        channelKind,
        audience,
        locale: locale!,
        subject: row.fields.subject as string,
        body: row.fields.body as string,
      },
    });
  },
  async update(tx, key, fields) {
    const { eventKey, channelKind, audience, locale } = tupleOf(key);
    await tx.notificationTemplate.update({
      where: {
        eventKey_channelKind_audience_locale: { eventKey, channelKind, audience, locale: locale! },
      },
      data: fields,
    });
  },
  // The panel marks a template customised when an operator saves it, so a
  // template the ledger has never seen is known untouched when unmarked, and
  // keeps receiving the code's newer copy as it always did.
  pristine: (current) => current.isCustomized === false,
};

export const notificationTemplates = defineReferenceData({
  key: "notifications.templates",
  owner: "kernel",
  description:
    "Every event's built-in copy, in the fallback locale, per channel kind and audience.",
  dependsOn: ["notifications.events"],
  since: SINCE,
  converge: [],
  default: ["subject", "body"],
  rows: () =>
    mirroredNotificationEvents().flatMap((event) =>
      event.channels.flatMap((channelKind) => {
        const copy = event.defaultsByKind?.[channelKind] ?? event.defaults;
        return audiencesOf(event).map((audience) => ({
          key: tupleKey(event.key, channelKind, audience, FALLBACK_LOCALE),
          fields: { subject: copy.subject, body: copy.body },
        }));
      }),
    ),
  store: templateStore,
});

interface FaTemplate {
  eventKey: string;
  /** The kind this copy is for. Email, unless it says otherwise. */
  channelKind?: "email" | "sms" | "inbox";
  audience: "USER" | "ADMIN";
  subject: string;
  body: string;
}

/**
 * The Persian copy the core ships for its account and ops events, naming the
 * instance, and for the order and stock notices' text and inbox row.
 */
export function faTemplates(siteName: string): FaTemplate[] {
  return [
    {
      eventKey: "auth.otp_code",
      audience: "USER",
      subject: `کد ورود شما به ${siteName}`,
      body: "<p>کد تأیید شما <strong>{{code}}</strong> است.</p><p>این کد {{expiresAt}} منقضی می‌شود. اگر شما آن را درخواست نکرده‌اید، می‌توانید این پیام را نادیده بگیرید.</p>",
    },
    {
      // A text message bills by segment, and Persian is 70 characters to one.
      eventKey: "auth.otp_code_sms",
      channelKind: "sms",
      audience: "USER",
      subject: `کد ورود شما به ${siteName}`,
      body: `کد تأیید شما در ${siteName}: {{code}}`,
    },
    {
      eventKey: "account.welcome",
      audience: "USER",
      subject: `به ${siteName} خوش آمدید`,
      body: `<p>{{firstName}} عزیز،</p><p>به ${siteName} خوش آمدید. حساب شما آماده است.</p>`,
    },
    {
      eventKey: "account.second_factor_removed_by_support",
      audience: "USER",
      subject: `مرحلهٔ دوم ورود به حساب ${siteName} شما حذف شد`,
      body: `<p>{{firstName}} عزیز،</p><p>یکی از اعضای تیم ما در {{at}} مرحلهٔ دوم ورود (برنامهٔ احرازگر، کلیدهای عبور و کدهای بازیابی) را از حساب ${siteName} شما حذف کرد. تا زمانی که مرحلهٔ دوم جدیدی تنظیم نکنید، ورود فقط با رمز عبور انجام می‌شود.</p><p>اگر این درخواست از طرف شما نبوده است، همین حالا رمز عبور خود را تغییر دهید و با ما تماس بگیرید.</p>`,
    },
    {
      eventKey: "account.email_verify",
      audience: "USER",
      subject: `نشانی ایمیل ${siteName} خود را تأیید کنید`,
      body: '<p>{{firstName}} عزیز،</p><p>لطفاً نشانی ایمیل خود را با مراجعه به <a href="{{verifyUrl}}">این پیوند</a> تأیید کنید.</p>',
    },
    // M56 T56.5 — the export-quota alert, in fa (ops send-locale). The NUMBERS
    // are the message, so the Persian copy carries every one of them rather than
    // a shorter sentence saying a threshold was crossed.
    {
      eventKey: "ops.export_quota.exceeded",
      audience: "ADMIN",
      subject: "حجم خروجی: {{operator}} در {{periodDays}} روز {{rows}} ردیف گرفته است",
      body: "<p><strong>{{operator}}</strong> ({{operatorId}}) در {{jobs}} خروجی طی {{periodDays}} روز گذشته <strong>{{rows}}</strong> ردیف دریافت کرده است؛ بیش از آستانهٔ {{threshold}}.</p><p>موارد خروجی‌گرفته‌شده: {{exported}}</p><p>هیچ درخواستی رد نشده است — این هشدار برای آگاهی است، نه مسدودسازی. اگر انتظارش را نداشتید، گزارش ممیزی را بررسی کنید.</p>",
    },
    // F-573 — the word an anomaly alert promises when the figure is back inside.
    {
      eventKey: "report_schedule.recovered",
      audience: "ADMIN",
      subject: "{{reportLabel}}: «{{metric}}» به محدودهٔ مجاز بازگشت",
      body: "<p><strong>{{metric}}</strong> برای {{from}} تا {{to}} برابر <strong>{{current}}</strong> است، در برابر <strong>{{baseline}}</strong> در بازهٔ {{comparison}} — تغییری برابر {{percent}}٪، درون محدودهٔ تعیین‌شده در زمان‌بندی <strong>{{scheduleName}}</strong>.</p><p>هشدار دوباره فعال شد: اگر بار دیگر از محدوده خارج شود، آگاه می‌شوید.</p><p>{{at}}</p>",
    },
    // M28 T28.11 — the ops missing-default-locale alert, in fa (ops send-locale).
    {
      eventKey: "content.published.missing_default_locale",
      audience: "ADMIN",
      subject: "انتشار بدون نسخهٔ زبان پیش‌فرض",
      body: "<p><strong>{{entryTitle}}</strong> ({{entryType}}) در زبان <strong>{{locale}}</strong> منتشر شد، اما نسخهٔ <strong>{{defaultLocale}}</strong> (زبان اصلی) موجود یا منتشر نیست.</p><p>لطفاً نسخهٔ {{defaultLocale}} را منتشر کنید تا موتورهای جست‌وجو و کاربران زبان اصلی را ببینند.</p>",
    },
    ...FA_ORDER_AND_STOCK_NOTICES.flatMap(([eventKey, sms, inbox]) => [
      { eventKey, channelKind: "sms" as const, audience: "USER" as const, ...sms },
      { eventKey, channelKind: "inbox" as const, audience: "USER" as const, ...inbox },
    ]),
  ];
}

/**
 * The Persian text and inbox copy of the order and stock notices, beside the
 * English `defaultsByKind` of each (`order.events.ts`, `commerce.events.ts`,
 * `inventory.events.ts`), with the same placeholders. The text is kept short:
 * Persian is 70 characters to a segment. A commerce event's row is written only
 * where its English base exists, so an instance without the module gets none.
 */
type FaCopy = { subject: string; body: string };
const FA_ORDER_AND_STOCK_NOTICES: ReadonlyArray<readonly [string, FaCopy, FaCopy]> = [
  [
    "order.edited",
    {
      subject: "سفارش {{orderNumber}} به‌روزرسانی شد",
      body: "{{siteName}}: سفارش {{orderNumber}} شما به‌روزرسانی شد: {{summary}}.",
    },
    { subject: "سفارش {{orderNumber}} به‌روزرسانی شد", body: "{{summary}}." },
  ],
  [
    "order.confirmation",
    {
      subject: "سفارش {{orderNumber}} تأیید شد",
      body: "{{siteName}}: سفارش {{orderNumber}} شما تأیید شد. مبلغ کل {{formattedTotal}}.",
    },
    { subject: "سفارش {{orderNumber}} تأیید شد", body: "مبلغ کل: {{formattedTotal}}." },
  ],
  [
    "order.handed_to_courier",
    {
      subject: "سفارش {{orderNumber}} در راه است",
      body: "{{siteName}}: سفارش {{orderNumber}} شما به {{courier}} سپرده شد.",
    },
    { subject: "سفارش {{orderNumber}} در راه است", body: "به {{courier}} سپرده شد." },
  ],
  [
    "order.shipped",
    {
      subject: "سفارش {{orderNumber}} ارسال شد",
      body: "{{siteName}}: سفارش {{orderNumber}} شما ارسال شد. کد رهگیری: {{trackingCode}}.",
    },
    {
      subject: "سفارش {{orderNumber}} ارسال شد",
      body: "کد رهگیری {{trackingCode}}، با {{courier}}.",
    },
  ],
  [
    "order.out_for_delivery",
    {
      subject: "سفارش {{orderNumber}} در راه تحویل است",
      body: "{{siteName}}: سفارش {{orderNumber}} شما امروز در راه تحویل است.",
    },
    { subject: "سفارش {{orderNumber}} در راه تحویل است", body: "کد رهگیری {{trackingCode}}." },
  ],
  [
    "order.delivered",
    {
      subject: "سفارش {{orderNumber}} تحویل شد",
      body: "{{siteName}}: سفارش {{orderNumber}} شما تحویل داده شد.",
    },
    { subject: "سفارش {{orderNumber}} تحویل شد", body: "سفارش شما تحویل داده شد." },
  ],
  [
    "order.cancelled",
    {
      subject: "سفارش {{orderNumber}} لغو شد",
      body: "{{siteName}}: سفارش {{orderNumber}} شما لغو شد. {{refundNote}}",
    },
    { subject: "سفارش {{orderNumber}} لغو شد", body: "{{refundNote}}" },
  ],
  [
    "order.state_changed",
    {
      subject: "سفارش {{orderNumber}}: {{stateName}}",
      body: "{{siteName}}: سفارش {{orderNumber}} شما اکنون در وضعیت «{{stateName}}» است.",
    },
    {
      subject: "سفارش {{orderNumber}}: {{stateName}}",
      body: "سفارش شما اکنون در وضعیت «{{stateName}}» است.",
    },
  ],
  [
    "order.withdrawal",
    {
      subject: "درخواست انصراف دریافت شد",
      body: "{{siteName}}: درخواست انصراف شما برای سفارش {{orderNumber}} دریافت شد.",
    },
    {
      subject: "درخواست انصراف دریافت شد",
      body: "برای سفارش {{orderNumber}}. برای مراحل بعدی با شما تماس می‌گیریم.",
    },
  ],
  [
    "reservation.expiring",
    {
      subject: "{{title}} تا {{expiresAt}} برای شما نگه داشته شده است",
      body: "{{siteName}}: {{title}} ({{reference}}) تا {{expiresAt}} برای شما نگه داشته شده است.",
    },
    {
      subject: "{{title}} تا {{expiresAt}} برای شما نگه داشته شده است",
      body: "{{title}} ({{reference}}) را {{hoursLeft}} ساعت دیگر برای شما نگه می‌داریم.",
    },
  ],
  [
    "inventory.back_in_stock",
    {
      subject: "{{product}} دوباره موجود شد",
      body: "{{siteName}}: {{product}} دوباره موجود شد. {{shopUrl}}",
    },
    {
      subject: "{{product}} دوباره موجود شد",
      body: "{{product}} دوباره در دسترس است. موجودی محدود است.",
    },
  ],
];

export const notificationTranslations = defineReferenceData({
  key: "notifications.translations",
  owner: "kernel",
  description:
    "The Persian copy of the account and ops messages, and of the order and stock notices' text and inbox row, where the English one exists.",
  dependsOn: ["notifications.templates"],
  since: SINCE,
  converge: [],
  default: ["subject", "body"],
  rows: async (context, tx) => {
    const wanted = faTemplates(context.siteName);
    const bases = await tx.notificationTemplate.findMany({
      where: {
        locale: FALLBACK_LOCALE,
        eventKey: { in: wanted.map((template) => template.eventKey) },
      },
      select: { eventKey: true, channelKind: true, audience: true },
    });
    const has = new Set(
      bases.map((base) => tupleKey(base.eventKey, base.channelKind, base.audience)),
    );
    const kindOf = (template: FaTemplate) => template.channelKind ?? "email";
    return wanted
      .filter((template) =>
        has.has(tupleKey(template.eventKey, kindOf(template), template.audience)),
      )
      .map((template) => ({
        key: tupleKey(template.eventKey, kindOf(template), template.audience, "fa"),
        fields: { subject: template.subject, body: template.body },
      }));
  },
  store: templateStore,
});

const OPS_SETTINGS: SettingSpec[] = [
  {
    key: "ops_notification_emails",
    group: "notifications",
    label: "Ops notification emails",
    type: "TEXTAREA",
    value: "",
    sortOrder: 0,
  },
  {
    key: "i18n_ops_locale",
    group: "notifications",
    label: "Ops notification language",
    type: "TEXT",
    value: "",
    sortOrder: 1,
  },
  {
    key: "i18n_missing_default_locale_alert",
    group: "notifications",
    label: "Alert ops when publishing without the default-language version",
    type: "BOOLEAN",
    value: false,
    sortOrder: 2,
  },
  {
    key: "export_quota_rows",
    group: "notifications",
    label: "Alert ops when an operator exports more rows than this in the period",
    type: "NUMBER",
    value: 10000,
    sortOrder: 3,
  },
  {
    key: "export_quota_period_days",
    group: "notifications",
    label: "The rolling window the export quota is measured over, in days",
    type: "NUMBER",
    value: 30,
    sortOrder: 4,
  },
];

export const notificationSettings = defineSettings({
  key: "notifications.settings",
  owner: "kernel",
  description: "Where ops notifications go, in which language, and the export alert's threshold.",
  since: SINCE,
  rows: () => OPS_SETTINGS.map((spec) => ({ spec, value: spec.value })),
});

const DEFAULT_CHANNEL = "Default SMTP";

/**
 * The channel's config as the sync compares it: the password as a keyed
 * digest, never the password (`secretDigest`), so neither the comparison nor
 * the ledger's hash of it holds the secret.
 */
function comparableConfig(config: Record<string, unknown>): Record<string, unknown> {
  const { password, pass: _pass, ...rest } = config;
  let digest: string | null = null;
  try {
    digest = typeof password === "string" ? secretDigest(decryptSecret(password)) : null;
  } catch {
    // Unreadable: it compares as different, so the channel reads as customised
    // and is left alone rather than overwritten.
  }
  return { ...rest, passwordDigest: digest };
}

/** The config to store: the digest replaced by the password from the environment, encrypted. */
function storableConfig(fields: ReferenceFields): Record<string, unknown> {
  const { passwordDigest: _digest, ...rest } = fields.config as Record<string, unknown>;
  return { ...rest, password: encryptSecret(process.env.SMTP_PASS ?? "") };
}

const channelStore: ReferenceStore = {
  async read(tx, keys) {
    const rows = await tx.notificationChannel.findMany({ where: { name: { in: [...keys] } } });
    return new Map<string, ReferenceFields>(
      rows.map((row) => [
        row.name,
        {
          type: row.type,
          isDefault: row.isDefault,
          isActive: row.isActive,
          config: comparableConfig(row.config as Record<string, unknown>),
        },
      ]),
    );
  },
  async create(tx, row) {
    await tx.notificationChannel.create({
      data: {
        name: row.key,
        type: row.fields.type as "EMAIL_SMTP",
        isDefault: row.fields.isDefault as boolean,
        isActive: row.fields.isActive as boolean,
        config: storableConfig(row.fields) as never,
      },
    });
  },
  async update(tx, key, fields) {
    const { config, ...rest } = fields;
    await tx.notificationChannel.update({
      where: { name: key },
      data: {
        ...rest,
        ...(config !== undefined ? { config: storableConfig(fields) as never } : {}),
      },
    });
  },
};

export const defaultNotificationChannel = defineReferenceData({
  key: "notifications.default-channel",
  owner: "kernel",
  description:
    "The default email channel, from SMTP_* and EMAIL_FROM, when they are set. An operator's edit in the panel is kept.",
  dependsOn: [],
  since: SINCE,
  converge: ["type"],
  default: ["isDefault", "isActive", "config"],
  rows: (context) => {
    const host = process.env.SMTP_HOST?.trim();
    if (!host) return [];
    const replyTo = process.env.EMAIL_REPLY_TO?.trim();
    // The channel is still made: an operator may mend it in the panel. But the
    // one cause of "no mail ever leaves" that is visible here is said now, by
    // name, and not left for the first send to fail without it (#1464).
    for (const name of ["SMTP_USER", "SMTP_PASS"] as const) {
      if (!process.env[name]) {
        logger.warn(
          { variable: name },
          `${name} is empty: the relay must accept a login, and the default email channel cannot send without one.`,
        );
      }
    }
    return [
      {
        key: DEFAULT_CHANNEL,
        fields: {
          type: "EMAIL_SMTP",
          isDefault: true,
          isActive: true,
          config: {
            host,
            port: Number(process.env.SMTP_PORT ?? 587),
            user: process.env.SMTP_USER ?? "",
            fromEmail: process.env.EMAIL_FROM ?? "no-reply@example.com",
            fromName: context.siteName,
            ...(replyTo ? { replyTo } : {}),
            passwordDigest: secretDigest(process.env.SMTP_PASS ?? ""),
          },
        },
      },
    ];
  },
  store: channelStore,
});

/** The kernel's notification reference data, in the order they are applied. */
export const NOTIFICATION_REFERENCE_DATA = [
  notificationEventCatalogue,
  notificationRoutes,
  notificationTemplates,
  notificationTranslations,
  notificationSettings,
  defaultNotificationChannel,
];
