import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/** Auth-domain notification events (login OTP, ...). Pure data. */
export const authEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "auth.otp_code",
    label: "Login code (OTP)",
    description: "The one-time verification code emailed for passwordless login.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["code", "expiresAt"],
    defaults: {
      subject: "Your {{siteName}} verification code",
      body: "<p>Your verification code is <strong>{{code}}</strong>.</p><p>It expires {{expiresAt}}. If you didn't request it, you can ignore this message.</p>",
    },
  }),
  defineNotificationEvent({
    key: "auth.otp_code_sms",
    label: "Login code (OTP) by text message",
    description:
      "The one-time code sent to a phone number for passwordless sign-in (M80 T80.9). Its own " +
      "event and not a second channel of `auth.otp_code`: a code goes to ONE identifier, and an " +
      "event with both kinds would record a skipped delivery on the other for every sign-in. " +
      "Kept short: a text message bills by segment. On a gateway that sends approved patterns " +
      "this is the event a pattern is bound to.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["sms"],
    // A code is a pattern or nothing where the gateway has patterns.
    smsForm: "pattern",
    variables: ["code", "expiresAt"],
    defaults: {
      subject: "Your {{siteName}} verification code",
      body: "{{code}} is your {{siteName}} verification code. It expires {{expiresAt}}.",
    },
  }),
  defineNotificationEvent({
    key: "auth.admin_password_reset",
    label: "Administrator password reset link",
    description:
      "The link an administrator follows to set a new password when they cannot sign in (#803). " +
      "Sent ONLY to an address that has a live administrator account — the endpoint that triggers " +
      "it answers identically either way, so this message is the only thing that differs, and it " +
      "goes where only the account holder can read it. `account_security` and mandatory: a " +
      "recipient who could switch this off could switch off their own way back in.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "resetUrl", "expiresAt"],
    defaults: {
      subject: "Reset your {{siteName}} administrator password",
      body:
        "<p>{{greeting}}</p><p>Somebody asked to reset the password on your {{siteName}} " +
        "administrator account. Follow this link to choose a new one: " +
        '<a href="{{resetUrl}}">{{resetUrl}}</a></p>' +
        "<p>The link stops working at {{expiresAt}} and can be used once. Every device signed in " +
        "to the account will be signed out when it is used.</p>" +
        "<p>If this was not you, nothing has changed yet and you can ignore this message.</p>",
    },
  }),
  defineNotificationEvent({
    key: "auth.2fa_enabled",
    label: "Two-factor authentication enabled",
    description: "Confirms the account owner turned on 2FA.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["at"],
    defaults: {
      subject: "Two-factor authentication was enabled",
      body: "<p>Two-factor authentication was enabled on your account at {{at}}.</p><p>If this wasn't you, contact support immediately.</p>",
    },
  }),
  defineNotificationEvent({
    key: "auth.2fa_disabled",
    label: "Two-factor authentication disabled",
    description: "Warns the account owner that 2FA was turned off — a strong security signal.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["at"],
    defaults: {
      subject: "Two-factor authentication was disabled",
      body: "<p>Two-factor authentication was disabled on your account at {{at}}.</p><p>If this wasn't you, secure your account and contact support immediately.</p>",
    },
  }),
  defineNotificationEvent({
    key: "auth.passkey_added",
    label: "Passkey added",
    description:
      "Tells the account owner a passkey was added: a new way past the second step (F-009).",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["at"],
    defaults: {
      subject: "A passkey was added to your account",
      body: "<p>A passkey was added to your account at {{at}}.</p><p>If this wasn't you, secure your account and contact support immediately.</p>",
    },
  }),
  defineNotificationEvent({
    key: "auth.passkey_removed",
    label: "Passkey removed",
    description: "Tells the account owner a passkey was removed from their account (F-009).",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["at"],
    defaults: {
      subject: "A passkey was removed from your account",
      body: "<p>A passkey was removed from your account at {{at}}.</p><p>If this wasn't you, secure your account and contact support immediately.</p>",
    },
  }),
  defineNotificationEvent({
    key: "auth.recovery_code_used",
    label: "Recovery code used to sign in",
    description: "Alerts the account owner that a one-time recovery code was consumed at login.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["at"],
    defaults: {
      subject: "A recovery code was used to sign in",
      body: "<p>A two-factor recovery code was used to sign in to your account at {{at}}.</p><p>If this wasn't you, secure your account and contact support immediately.</p>",
    },
  }),
  defineNotificationEvent({
    key: "auth.new_device",
    label: "New device signed in",
    description: "Alerts the account owner when a sign-in comes from an unfamiliar device.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP", "sms"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["at", "ip", "device"],
    defaults: {
      subject: "A new device signed in to your account",
      body: "<p>A new device signed in to your account at {{at}} (IP {{ip}}, {{device}}).</p><p>If this wasn't you, secure your account and contact support immediately.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "New device signed in",
        body: "{{siteName}}: a new device signed in to your account at {{at}}. Not you? End your other sessions and contact us.",
      },
    },
  }),
  defineNotificationEvent({
    key: "auth.suspicious_sign_in",
    label: "Sign-in that did not look like you",
    description:
      "Tells the account holder that a sign-in did not resemble their own past — a new " +
      "address, a new browser, or a run of failures before it succeeded (M64 T64.5). Sent at " +
      "both response levels: at NOTIFY it is the whole response, and at CHALLENGE it is what " +
      "accompanies one.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["at", "ip", "signals", "challenged"],
    defaults: {
      subject: "A sign-in to your account did not look like you",
      // The one-click path out is the point (AC 2). A warning somebody cannot
      // act on is a warning that teaches them to ignore warnings — so the
      // message names the ONE action that ends it, rather than advising
      // vigilance.
      body:
        "<p>A sign-in to your account at {{at}} (IP {{ip}}) did not look like your usual " +
        "sign-ins: {{signals}}.</p><p>If this was you, nothing more is needed. <strong>If it " +
        "was not, end every session on your account now</strong> from Security settings, and " +
        "change your password.</p>",
    },
  }),
];
