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
          fields: { isEnabled: true },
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
  channelKind?: "email" | "sms" | "inbox" | "push";
  audience: "USER" | "ADMIN";
  subject: string;
  body: string;
}

/** The Persian copy the core ships for its account and ops events, naming the instance. */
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
    // #182 C6 and C10: the helpdesk's requester and operator messages. Written
    // only where the helpdesk is composed: a row is kept only beside its
    // English base, which an instance without the module does not have.
    {
      eventKey: "helpdesk.ticket_received",
      audience: "USER",
      subject: `${siteName} درخواست شمارهٔ {{ticketNumber}} شما را دریافت کرد`,
      body: '<p>درخواست شما با شمارهٔ <strong>{{ticketNumber}}</strong> دریافت شد: {{subject}}.</p><p>برای خواندن پاسخ‌های ما و پاسخ دادن، <a href="{{ticketUrl}}">درخواست خود را باز کنید</a>. این پیوند {{linkDays}} روز کار می‌کند؛ آن را به کسی ندهید، چون هر کس آن را داشته باشد می‌تواند گفت‌وگو را بخواند.</p>',
    },
    {
      eventKey: "helpdesk.ticket_received",
      channelKind: "inbox",
      audience: "USER",
      subject: "درخواست شمارهٔ {{ticketNumber}} شما دریافت شد",
      body: "{{subject}}",
    },
    {
      eventKey: "helpdesk.reply_waiting",
      audience: "USER",
      subject: "پاسخ تازه به درخواست شمارهٔ {{ticketNumber}} شما",
      body: "<p>به درخواست شما با شمارهٔ <strong>{{ticketNumber}}</strong> پاسخ دادیم: {{subject}}.</p><blockquote>{{replyBody}}</blockquote><p>برای پاسخ دادن، درخواست را در حساب خود باز کنید.</p>",
    },
    {
      eventKey: "helpdesk.reply_waiting_guest",
      channelKind: "email",
      audience: "USER",
      subject: "پاسخ تازه به درخواست شمارهٔ {{ticketNumber}} شما",
      body: '<p>به درخواست شما با شمارهٔ <strong>{{ticketNumber}}</strong> پاسخ دادیم: {{subject}}.</p><blockquote>{{replyBody}}</blockquote><p>برای خواندن و پاسخ دادن، <a href="{{ticketUrl}}">درخواست خود را باز کنید</a>. این پیوند {{linkDays}} روز کار می‌کند و جای پیوندهای پیشین را می‌گیرد؛ آن را به کسی ندهید، چون هر کس آن را داشته باشد می‌تواند گفت‌وگو را بخواند.</p>',
    },
    {
      eventKey: "helpdesk.reply_waiting",
      channelKind: "push",
      audience: "USER",
      subject: "پاسخ تازه به درخواست شمارهٔ {{ticketNumber}} شما",
      body: "{{subject}}",
    },
    {
      eventKey: "helpdesk.assigned",
      channelKind: "inbox",
      audience: "USER",
      subject: "درخواست شمارهٔ {{ticketNumber}} به شما سپرده شد",
      body: "{{subject}}",
    },
    {
      eventKey: "helpdesk.assigned",
      channelKind: "push",
      audience: "USER",
      subject: "درخواست شمارهٔ {{ticketNumber}} به شما سپرده شد",
      body: "{{subject}}",
    },
    {
      eventKey: "helpdesk.requester_replied",
      channelKind: "push",
      audience: "USER",
      subject: "درخواست‌کننده در شمارهٔ {{ticketNumber}} پاسخ داد",
      body: "{{subject}}",
    },
    // #182 C11: a pending ticket solved for want of an answer.
    {
      eventKey: "helpdesk.ticket_auto_solved",
      channelKind: "email",
      audience: "USER",
      subject: "درخواست شمارهٔ {{ticketNumber}} شما را حل‌شده علامت زدیم",
      body: "<p>دربارهٔ درخواست شما با شمارهٔ <strong>{{ticketNumber}}</strong>: {{subject}} پاسخی از شما نگرفتیم، پس آن را حل‌شده علامت زدیم.</p><p>اگر هنوز کمک لازم دارید، درخواست را در حساب خود باز کنید و پاسخ دهید؛ این کار آن را دوباره باز می‌کند.</p>",
    },
    {
      eventKey: "helpdesk.ticket_auto_solved_guest",
      channelKind: "email",
      audience: "USER",
      subject: "درخواست شمارهٔ {{ticketNumber}} شما را حل‌شده علامت زدیم",
      body: '<p>دربارهٔ درخواست شما با شمارهٔ <strong>{{ticketNumber}}</strong>: {{subject}} پاسخی از شما نگرفتیم، پس آن را حل‌شده علامت زدیم.</p><p>اگر هنوز کمک لازم دارید، <a href="{{ticketUrl}}">درخواست خود را باز کنید</a> و پاسخ دهید؛ این کار آن را دوباره باز می‌کند. این پیوند {{linkDays}} روز کار می‌کند و جای پیوندهای پیشین را می‌گیرد؛ آن را به کسی ندهید، چون هر کس آن را داشته باشد می‌تواند گفت‌وگو را بخواند.</p>',
    },
    // #182 C12: the ops notice before the guest backstop purges (ops send-locale).
    {
      eventKey: "helpdesk.guest_purge_notice",
      audience: "ADMIN",
      subject: `{{count}} گفت‌وگوی باز مهمان در ${siteName} در {{purgeOn}} پاک می‌شود`,
      body: "<p><strong>{{count}}</strong> گفت‌وگوی باز پشتیبانی با مهمانان نزدیک به {{windowDays}} روز است که پیامی نداشته‌اند. این گفت‌وگوها با پیام‌ها و پرونده‌هایشان در <strong>{{purgeOn}}</strong> پاک می‌شوند.</p><p>برای نگه داشتن هر یک، پیش از آن به آن پاسخ دهید یا آن را ببندید: پاسخ، مهلت آن را از نو آغاز می‌کند و گفت‌وگوی بسته تا پایان مهلت نگه‌داری از زمان بستن می‌ماند.</p>",
    },
  ];
}

export const notificationTranslations = defineReferenceData({
  key: "notifications.translations",
  owner: "kernel",
  description: "The Persian copy of the account and ops messages, where the English one exists.",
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
