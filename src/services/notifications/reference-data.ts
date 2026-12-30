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
  channelKind?: "email" | "sms" | "inbox" | "push";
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
      body: `<p>{{greeting}}</p><p>به ${siteName} خوش آمدید. حساب شما آماده است.</p>`,
    },
    {
      eventKey: "account.second_factor_removed_by_support",
      audience: "USER",
      subject: `مرحلهٔ دوم ورود به حساب ${siteName} شما حذف شد`,
      body: `<p>{{greeting}}</p><p>یکی از اعضای تیم ما در {{at}} مرحلهٔ دوم ورود (برنامهٔ احرازگر، کلیدهای عبور و کدهای بازیابی) را از حساب ${siteName} شما حذف کرد. تا زمانی که مرحلهٔ دوم جدیدی تنظیم نکنید، ورود فقط با رمز عبور انجام می‌شود.</p><p>اگر این درخواست از طرف شما نبوده است، همین حالا رمز عبور خود را تغییر دهید و با ما تماس بگیرید.</p>`,
    },
    {
      eventKey: "account.email_verify",
      audience: "USER",
      subject: `نشانی ایمیل ${siteName} خود را تأیید کنید`,
      body: '<p>{{greeting}}</p><p>لطفاً نشانی ایمیل خود را با مراجعه به <a href="{{verifyUrl}}">این پیوند</a> تأیید کنید.</p>',
    },
    // #214 — every other message about an account, so an operator or a customer
    // who reads Persian is not written to in English about their own sign-in.
    {
      eventKey: "account.support_access",
      audience: "USER",
      subject: "پشتیبانی وارد حساب {{siteName}} شما شد",
      body: "<p>{{greeting}}</p><p>یکی از اعضای تیم پشتیبانی برای رسیدگی به یک درخواست وارد حساب {{siteName}} شما شد. زمان ورود: {{at}}.</p><p>پشتیبانی نمی‌تواند رمز عبور، مرحلهٔ دوم ورود یا نشانی ایمیل شما را تغییر دهد.</p><p>اگر انتظار این ورود را نداشتید، با ما تماس بگیرید.</p>",
    },
    {
      eventKey: "account.password_changed",
      audience: "USER",
      subject: "رمز عبور {{siteName}} شما تغییر کرد",
      body: "<p>{{greeting}}</p><p>رمز عبور حساب {{siteName}} شما تغییر کرد. زمان تغییر: {{at}}. نشست‌های دیگر این حساب پایان یافتند و دستگاه‌های دیگر برای ورود به رمز جدید نیاز دارند.</p><p>اگر این تغییر کار شما نبوده است، همین حالا با ما تماس بگیرید: کسی که آن را انجام داده هنوز به حساب شما دسترسی دارد.</p>",
    },
    {
      eventKey: "account.password_removed",
      audience: "USER",
      subject: "رمز عبور حساب {{siteName}} شما حذف شد",
      body: "<p>{{greeting}}</p><p>رمز عبور حساب {{siteName}} شما حذف شد. زمان حذف: {{at}}. از این پس ورود به این حساب فقط با کد یک‌بارمصرف انجام می‌شود. هیچ دستگاهی از حساب خارج نشده است.</p><p>اگر این کار شما نبوده است، وارد حساب شوید، نشست‌هایی را که نمی‌شناسید پایان دهید و با ما تماس بگیرید: کس دیگری وارد حساب شماست.</p>",
    },
    {
      eventKey: "account.password_removed",
      channelKind: "inbox",
      audience: "USER",
      subject: "رمز عبور شما حذف شد",
      body: "رمز عبور حساب شما حذف شد. زمان حذف: {{at}}. ورود از این پس فقط با کد یک‌بارمصرف است و هیچ دستگاهی از حساب خارج نشده است. اگر کار شما نبوده است، نشست‌هایی را که نمی‌شناسید پایان دهید و با ما تماس بگیرید.",
    },
    {
      eventKey: "account.email_changed_by_support",
      audience: "USER",
      subject: "نشانی ورود حساب {{siteName}} شما تغییر کرد",
      body: "<p>{{greeting}}</p><p>یکی از اعضای تیم ما نشانی ایمیل حساب {{siteName}} شما را به {{newEmail}} تغییر داد. زمان تغییر: {{at}}. از این پس ورود با آن نشانی انجام می‌شود، نه با این نشانی.</p><p>اگر شما این را نخواسته‌اید، همین حالا از همین نشانی با ما تماس بگیرید؛ این نشانی را از آنِ شما می‌شناسیم.</p>",
    },
    {
      eventKey: "account.phone_changed_by_support",
      audience: "USER",
      subject: "شمارهٔ تلفن حساب {{siteName}} شما تغییر کرد",
      body: "<p>{{greeting}}</p><p>یکی از اعضای تیم ما شمارهٔ موبایل حساب {{siteName}} شما را تغییر داد. زمان تغییر: {{at}}. شمارهٔ کنونی: <strong>{{newPhone}}</strong> (اگر حذف شده باشد، خالی است).</p><p>اگر شما این را نخواسته‌اید، همین حالا با ما تماس بگیرید.</p>",
    },
    {
      eventKey: "account.phone_change_started_by_support",
      audience: "USER",
      subject: "درخواست تغییر شمارهٔ تلفن حساب {{siteName}} شما",
      body: "<p>{{greeting}}</p><p>در {{at}} یکی از اعضای تیم ما درخواست کرد که شمارهٔ موبایل حساب {{siteName}} شما به <strong>{{newPhone}}</strong> تغییر کند. کدی به آن شماره فرستاده شد. مهلت این درخواست: {{expiresAt}}.</p><p><strong>هنوز چیزی تغییر نکرده است.</strong> تا زمانی که آن کد وارد نشود، حساب شما شمارهٔ کنونی را نگه می‌دارد.</p><p>اگر شما این را نخواسته‌اید، وارد حساب شوید و درخواست را لغو کنید، یا با ما تماس بگیرید.</p>",
    },
    {
      eventKey: "account.phone_change_started_by_support",
      channelKind: "sms",
      audience: "USER",
      subject: "درخواست تغییر شماره",
      body: "{{siteName}}: پشتیبانی درخواست کرد حساب شما به شمارهٔ {{newPhone}} منتقل شود. تا کد آن وارد نشود چیزی تغییر نمی‌کند. شما نبودید؟ با ما تماس بگیرید.",
    },
    {
      eventKey: "account.phone_put_in_force_by_support",
      audience: "USER",
      subject: "شمارهٔ تلفن تازه‌ای روی حساب {{siteName}} شما ثبت شد",
      body: "<p>{{greeting}}</p><p>در {{at}} یکی از اعضای تیم ما، به‌خاطر گم‌شدن تلفن، شمارهٔ موبایل <strong>{{newPhone}}</strong> را روی حساب {{siteName}} شما ثبت کرد. همهٔ نشست‌های حساب پایان یافت و هیچ دستگاهی دیگر به خاطر سپرده نیست؛ دوباره وارد شوید.</p><p>اگر شما این را نخواسته‌اید، همین حالا با ما تماس بگیرید.</p>",
    },
    {
      eventKey: "account.phone_put_in_force_by_support",
      channelKind: "sms",
      audience: "USER",
      subject: "شمارهٔ تازه روی حساب",
      body: "{{siteName}}: پشتیبانی شمارهٔ {{newPhone}} را روی حساب شما ثبت کرد و حساب را از همه‌جا خارج کرد. شما نبودید؟ همین حالا با ما تماس بگیرید.",
    },
    {
      eventKey: "account.session_revoked",
      audience: "USER",
      subject: "یک نشست حساب {{siteName}} شما پایان یافت",
      body: "<p>{{greeting}}</p><p>یکی از اعضای تیم ما به یک نشست حساب {{siteName}} شما پایان داد. زمان: {{at}}. شاید لازم باشد دوباره وارد شوید.</p><p>اگر انتظارش را نداشتید، با ما تماس بگیرید.</p>",
    },
    {
      eventKey: "account.absorbed_another",
      audience: "USER",
      subject: "حساب دیگری در حساب {{siteName}} شما ادغام شد",
      body: "<p>{{greeting}}</p><p>حساب دیگری در حساب {{siteName}} شما ادغام شد. زمان ادغام: {{at}}. هر چه در آن حساب بود اکنون در حساب شماست و راه‌های ورودش اکنون به حساب شما وارد می‌شوند: {{identities}}.</p><p>اگر آن حساب از آنِ شما نبوده است، همین حالا با ما تماس بگیرید: شاید کس دیگری بتواند به جای شما وارد شود.</p>",
    },
    {
      eventKey: "account.absorbed_another",
      channelKind: "inbox",
      audience: "USER",
      subject: "حساب دیگری در حساب شما ادغام شد",
      body: "حساب دیگری در حساب شما ادغام شد. زمان ادغام: {{at}}. راه‌های ورود اضافه‌شده: {{identities}}. اگر آن حساب از آنِ شما نبوده است، با ما تماس بگیرید.",
    },
    {
      eventKey: "account.email_change_requested",
      audience: "USER",
      subject: "درخواست تغییر نشانی ایمیل حساب {{siteName}} شما",
      body: "<p>{{greeting}}</p><p>درخواست شده است که نشانی ایمیل حساب {{siteName}} شما به <strong>{{newEmail}}</strong> تغییر کند. مهلت تأیید این درخواست: {{expiresAt}}.</p><p><strong>هنوز چیزی تغییر نکرده است.</strong> تا زمانی که نشانی جدید تأیید نشود، ورود و پیام‌های شما با همین نشانی است.</p><p>اگر شما این را نخواسته‌اید، وارد حساب شوید، درخواست را لغو کنید و روش ورود خود را تغییر دهید.</p>",
    },
    {
      eventKey: "account.email_change_confirm",
      audience: "USER",
      subject: "نشانی ایمیل جدید {{siteName}} خود را تأیید کنید",
      body: '<p>{{greeting}}</p><p>لطفاً با باز کردن <a href="{{verifyUrl}}">این پیوند</a> نشانی ایمیل جدید خود را تأیید کنید. مهلت تأیید: {{expiresAt}}. تا آن زمان حساب شما نشانی کنونی را نگه می‌دارد.</p><p>اگر شما این را نخواسته‌اید، این پیام را نادیده بگیرید؛ چیزی تغییر نمی‌کند.</p>',
    },
    {
      eventKey: "account.phone_change_requested",
      audience: "USER",
      subject: "درخواست تغییر شمارهٔ تلفن حساب {{siteName}} شما",
      body: "<p>{{greeting}}</p><p>درخواست شده است که شمارهٔ موبایل حساب {{siteName}} شما به <strong>{{newPhone}}</strong> تغییر کند. کدی به آن شماره فرستاده شده است. مهلت این درخواست: {{expiresAt}}.</p><p><strong>هنوز چیزی تغییر نکرده است.</strong> تا زمانی که آن کد وارد نشود، حساب شما شمارهٔ کنونی را نگه می‌دارد.</p><p>اگر شما این را نخواسته‌اید، وارد حساب شوید، درخواست را لغو کنید و رمز عبور خود را تغییر دهید.</p>",
    },
    {
      eventKey: "account.phone_change_confirm",
      channelKind: "sms",
      audience: "USER",
      subject: "شمارهٔ تلفن جدید {{siteName}} خود را تأیید کنید",
      body: "کد تأیید شمارهٔ جدید شما در {{siteName}}: {{code}}",
    },
    {
      eventKey: "account.data_export_ready",
      audience: "USER",
      subject: "داده‌های {{siteName}} شما آمادهٔ دریافت است",
      body: '<p>{{greeting}}</p><p>نسخه‌ای از داده‌های شما که خواسته بودید آماده است. می‌توانید آن را پس از ورود به حساب از <a href="{{downloadUrl}}">این پیوند</a> دریافت کنید. مهلت دریافت: {{expiresAt}}.</p><p>این پیوند فقط یک بار کار می‌کند. اگر شما این را نخواسته‌اید، با ما تماس بگیرید: کسی که به حساب شما دسترسی دارد آن را خواسته است.</p>',
    },
    {
      eventKey: "auth.admin_password_reset",
      audience: "USER",
      subject: "بازنشانی رمز عبور مدیریت {{siteName}}",
      body: '<p>{{greeting}}</p><p>درخواست شده است که رمز عبور حساب مدیریت شما در {{siteName}} بازنشانی شود. برای انتخاب رمز جدید این پیوند را باز کنید: <a href="{{resetUrl}}">{{resetUrl}}</a></p><p>مهلت استفاده از پیوند: {{expiresAt}}. پیوند فقط یک بار کار می‌کند و با استفاده از آن همهٔ دستگاه‌ها از حساب خارج می‌شوند.</p><p>اگر شما این را نخواسته‌اید، هنوز چیزی تغییر نکرده است و می‌توانید این پیام را نادیده بگیرید.</p>',
    },
    {
      eventKey: "auth.2fa_enabled",
      audience: "USER",
      subject: "ورود دومرحله‌ای فعال شد",
      body: "<p>ورود دومرحله‌ای برای حساب شما فعال شد. زمان: {{at}}.</p><p>اگر کار شما نبوده است، همین حالا با پشتیبانی تماس بگیرید.</p>",
    },
    {
      eventKey: "auth.2fa_disabled",
      audience: "USER",
      subject: "ورود دومرحله‌ای غیرفعال شد",
      body: "<p>ورود دومرحله‌ای برای حساب شما غیرفعال شد. زمان: {{at}}.</p><p>اگر کار شما نبوده است، حساب خود را ایمن کنید و همین حالا با پشتیبانی تماس بگیرید.</p>",
    },
    {
      eventKey: "auth.passkey_added",
      audience: "USER",
      subject: "یک کلید عبور به حساب شما اضافه شد",
      body: "<p>یک کلید عبور به حساب شما اضافه شد. زمان: {{at}}.</p><p>اگر کار شما نبوده است، حساب خود را ایمن کنید و همین حالا با پشتیبانی تماس بگیرید.</p>",
    },
    {
      eventKey: "auth.passkey_removed",
      audience: "USER",
      subject: "یک کلید عبور از حساب شما حذف شد",
      body: "<p>یک کلید عبور از حساب شما حذف شد. زمان: {{at}}.</p><p>اگر کار شما نبوده است، حساب خود را ایمن کنید و همین حالا با پشتیبانی تماس بگیرید.</p>",
    },
    {
      eventKey: "auth.recovery_code_used",
      audience: "USER",
      subject: "با یک کد بازیابی وارد حساب شما شدند",
      body: "<p>برای ورود به حساب شما از یک کد بازیابی استفاده شد. زمان: {{at}}.</p><p>اگر کار شما نبوده است، حساب خود را ایمن کنید و همین حالا با پشتیبانی تماس بگیرید.</p>",
    },
    {
      eventKey: "auth.new_device",
      audience: "USER",
      subject: "ورود به حساب شما از یک دستگاه جدید",
      body: "<p>یک دستگاه جدید وارد حساب شما شد. زمان: {{at}} (نشانی {{ip}}، {{device}}).</p><p>اگر کار شما نبوده است، حساب خود را ایمن کنید و همین حالا با پشتیبانی تماس بگیرید.</p>",
    },
    {
      eventKey: "auth.suspicious_sign_in",
      audience: "USER",
      subject: "ورودی به حساب شما که شبیه ورودهای همیشگی نبود",
      body: "<p>ورودی به حساب شما انجام شد که شبیه ورودهای همیشگی شما نبود. زمان: {{at}} (نشانی {{ip}}).</p><p>اگر خودتان بوده‌اید، کار دیگری لازم نیست. <strong>اگر نبوده‌اید، همین حالا از تنظیمات امنیت همهٔ نشست‌های حساب را پایان دهید</strong> و رمز عبور خود را تغییر دهید.</p>",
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
      ...(inbox
        ? [{ eventKey, channelKind: "inbox" as const, audience: "USER" as const, ...inbox }]
        : []),
    ]),
    // #182 C6 and C10: the helpdesk's requester and operator messages. Written
    // only where the helpdesk is composed: a row is kept only beside its
    // English base, which an instance without the module does not have.
    {
      eventKey: "helpdesk.ticket_received",
      audience: "USER",
      subject: `${siteName} درخواست شمارهٔ {{ticketNumber}} شما را دریافت کرد`,
      body: '<p>درخواست شما با شمارهٔ <strong>{{ticketNumber}}</strong> دریافت شد.</p><p>برای خواندن پاسخ‌های ما و پاسخ دادن، <a href="{{ticketUrl}}">درخواست خود را باز کنید</a>. این پیوند {{linkDays}} روز کار می‌کند؛ آن را به کسی ندهید، چون هر کس آن را داشته باشد می‌تواند گفت‌وگو را بخواند.</p>',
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
      subject: "درخواست شمارهٔ {{ticketNumber}} منتظر پاسخ است",
      body: "{{subject}}",
    },
    // #183 D8: a live chat's notices. No visitor's words in a push, their name included.
    {
      eventKey: "helpdesk.chat_assigned",
      channelKind: "inbox",
      audience: "USER",
      subject: "گفتگو با {{visitorName}} به شما سپرده شد",
      body: "برای پاسخ دادن، آن را در میز پشتیبانی باز کنید.",
    },
    {
      eventKey: "helpdesk.chat_assigned",
      channelKind: "push",
      audience: "USER",
      subject: "یک گفتگو به شما سپرده شد",
      body: "برای پاسخ دادن، آن را در میز پشتیبانی باز کنید.",
    },
    {
      eventKey: "helpdesk.chat_waiting",
      channelKind: "push",
      audience: "USER",
      subject: "گفتگویی در انتظار است",
      body: "بازدیدکننده‌ای منتظر پاسخ است.",
    },
    {
      eventKey: "helpdesk.chat_visitor_message",
      channelKind: "push",
      audience: "USER",
      subject: "پیام‌های خوانده‌نشدهٔ گفتگو: {{count}}",
      body: "{{preview}}",
    },
    {
      eventKey: "helpdesk.chat_agent_replied",
      channelKind: "email",
      audience: "USER",
      subject: "پاسخ تازه در گفتگوی پشتیبانی شما",
      body: "<p>در گفتگوی پشتیبانی به شما پاسخ دادیم:</p><blockquote>{{replyBody}}</blockquote><p>برای پاسخ دادن، گفتگو را دوباره باز کنید.</p>",
    },
    {
      eventKey: "helpdesk.chat_agent_replied",
      channelKind: "push",
      audience: "USER",
      subject: "پاسخ تازه در گفتگوی پشتیبانی شما",
      body: "پاسخ‌های خوانده‌نشده: {{count}}",
    },
    // #340: a guest away from their chat, without the words; a request in nobody's queue.
    {
      eventKey: "helpdesk.chat_reply_waiting_guest",
      channelKind: "email",
      audience: "USER",
      subject: "پاسخ تازه در گفتگوی پشتیبانی شما",
      body: '<p>در گفتگوی پشتیبانی به شما پاسخ دادیم.</p><p>برای خواندن و پاسخ دادن، <a href="{{chatUrl}}">گفتگوی خود را باز کنید</a>. این پیوند {{linkDays}} روز کار می‌کند و جای پیوندهای پیشین را می‌گیرد؛ آن را به کسی ندهید، چون هر کس آن را داشته باشد می‌تواند گفت‌وگو را بخواند.</p>',
    },
    {
      eventKey: "helpdesk.unrouted_waiting",
      channelKind: "inbox",
      audience: "USER",
      subject: "درخواست شمارهٔ {{ticketNumber}} تیمی ندارد",
      body: "{{subject}}",
    },
    {
      eventKey: "helpdesk.unrouted_waiting",
      channelKind: "push",
      audience: "USER",
      subject: "درخواست شمارهٔ {{ticketNumber}} تیمی ندارد",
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
    // #183 D3: the chat transcript a widget visitor asks for.
    {
      eventKey: "helpdesk.chat_transcript",
      audience: "USER",
      subject: "گفتگوی شما با {{organizationName}}",
      body: "<p>این گفتگوی شما با {{organizationName}} است، همان‌طور که خواستید.</p><pre>{{transcript}}</pre>",
    },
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
const FA_ORDER_AND_STOCK_NOTICES: ReadonlyArray<readonly [string, FaCopy, FaCopy?]> = [
  [
    "order.placed",
    {
      subject: "سفارش {{orderNumber}} دریافت شد",
      body: "{{siteName}}: سفارش {{orderNumber}} شما دریافت شد. مبلغ کل {{formattedTotal}}.",
    },
    { subject: "سفارش {{orderNumber}} دریافت شد", body: "مبلغ کل: {{formattedTotal}}." },
  ],
  [
    "order.refunded",
    {
      subject: "وجه سفارش {{orderNumber}} بازگشت",
      body: "{{siteName}}: وجه سفارش {{orderNumber}} شما بازگردانده شد.",
    },
    { subject: "وجه سفارش {{orderNumber}} بازگشت", body: "وجه این سفارش بازگردانده شد." },
  ],
  [
    "invoice.overdue",
    {
      subject: "سررسید فاکتور {{documentNumber}} گذشته است",
      body: "{{siteName}}: سررسید فاکتور {{documentNumber}} به مبلغ {{formattedTotal}}، {{dueDate}} بود. اگر آن را پرداخته‌اید، سپاسگزاریم.",
    },
  ],
  [
    "account.welcome",
    {
      subject: "به {{siteName}} خوش آمدید",
      body: "{{siteName}}: خوش آمدید. حساب شما آماده است.",
    },
  ],
  [
    "auth.new_device",
    {
      subject: "ورود از یک دستگاه جدید",
      body: "{{siteName}}: یک دستگاه جدید وارد حساب شما شد. زمان: {{at}}. شما نبودید؟ نشست‌های دیگر را پایان دهید و با ما تماس بگیرید.",
    },
  ],
  [
    "claim.raised",
    {
      subject: "درخواست مرجوعی {{claimNumber}} دریافت شد",
      body: "{{siteName}}: درخواست مرجوعی {{claimNumber}} برای سفارش {{orderNumber}} دریافت شد.",
    },
  ],
  [
    "claim.received",
    {
      subject: "مرجوعی {{claimNumber}} به دست ما رسید",
      body: "{{siteName}}: کالای مرجوعی {{claimNumber}} رسید. آن را بررسی می‌کنیم.",
    },
  ],
  [
    "claim.finalised",
    {
      subject: "مرجوعی {{claimNumber}} انجام شد",
      body: "{{siteName}}: مرجوعی {{claimNumber}} انجام شد. مبلغ بازگشتی: {{formattedRefund}}.",
    },
  ],
  [
    "claim.rejected",
    {
      subject: "مرجوعی {{claimNumber}} پذیرفته نشد",
      body: "{{siteName}}: مرجوعی {{claimNumber}} پذیرفته نشد: {{rejectionReason}}",
    },
  ],
  [
    "timeline.node_confirmed",
    {
      subject: "{{reference}}: {{stepLabel}}",
      body: "{{siteName}}: {{reference}}: «{{stepLabel}}» تأیید شد.",
    },
  ],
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

/** The ops settings' specs, for the settings' words (#221). */
export function opsSettingSpecs(): SettingSpec[] {
  return OPS_SETTINGS;
}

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

/** The name of the channel the system makes for the inbox, until an operator renames it. */
export const INBOX_CHANNEL = "In-app inbox";

/**
 * The inbox needs no credentials, and without a channel of it every message
 * routed there is recorded as skipped: a fresh install delivered nothing to
 * anybody's inbox, and had no channel to send a broadcast through (#210).
 *
 * An instance that was running before this channel existed has it switched off,
 * written by the migration `20270219090100_inbox_channel_off_on_upgrade`: an
 * upgrade sends nothing new by itself. The row the sync finds there is kept.
 *
 * An instance that already has one of its own is left with that one: a second
 * would be only its fallback. One the operator renamed or deleted is not made
 * again (the ledger remembers it), and one they switched off stays off.
 */
export const inboxNotificationChannel = defineReferenceData({
  key: "notifications.inbox-channel",
  owner: "kernel",
  description:
    "The channel of people's in-app inbox, where the instance has none. An operator's edit in the panel is kept.",
  dependsOn: [],
  since: SINCE,
  converge: [],
  default: ["type", "isDefault", "isActive"],
  rows: async (_context, tx) => {
    const own = await tx.notificationChannel.findFirst({
      where: { type: "INBOX", name: { not: INBOX_CHANNEL } },
      select: { id: true },
    });
    if (own) return [];
    return [{ key: INBOX_CHANNEL, fields: { type: "INBOX", isDefault: true, isActive: true } }];
  },
  store: {
    async read(tx, keys) {
      const rows = await tx.notificationChannel.findMany({ where: { name: { in: [...keys] } } });
      return new Map<string, ReferenceFields>(
        rows.map(({ name, type, isDefault, isActive }) => [name, { type, isDefault, isActive }]),
      );
    },
    async create(tx, row) {
      await tx.notificationChannel.create({
        data: {
          name: row.key,
          type: row.fields.type as string,
          isDefault: row.fields.isDefault as boolean,
          isActive: row.fields.isActive as boolean,
          config: {},
        },
      });
    },
    async update(tx, key, fields) {
      await tx.notificationChannel.update({ where: { name: key }, data: { ...fields } });
    },
  },
});

/** The kernel's notification reference data, in the order they are applied. */
export const NOTIFICATION_REFERENCE_DATA = [
  notificationEventCatalogue,
  notificationRoutes,
  notificationTemplates,
  notificationTranslations,
  notificationSettings,
  defaultNotificationChannel,
  inboxNotificationChannel,
];
