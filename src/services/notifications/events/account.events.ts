import { defineNotificationEvent, type NotificationEventDefinition } from "./define.js";

/** Account-domain events (welcome, email verification). Pure data. */
export const accountEvents: NotificationEventDefinition[] = [
  defineNotificationEvent({
    key: "account.welcome",
    label: "Welcome",
    description: "Greets a newly-registered customer.",
    audience: { user: true },
    group: "account_updates",
    transactional: true,
    channels: ["EMAIL_SMTP", "sms"],
    routedOffByDefault: ["sms"],
    smsForm: "pattern",
    variables: ["firstName"],
    defaults: {
      subject: "Welcome to {{siteName}}",
      body: "<p>{{greeting}}</p><p>Welcome to {{siteName}}. Your account is ready.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Welcome to {{siteName}}",
        body: "{{siteName}}: welcome. Your account is ready.",
      },
    },
  }),
  defineNotificationEvent({
    key: "account.support_access",
    label: "Support accessed your account",
    description:
      "An operator signed in as this customer to help them (M34 T34.1d). Sent to the CUSTOMER, " +
      "in their own language, and never suppressible by a preference — see T34.6a. An instance " +
      "may switch the whole event off by policy, which is the owner's decision to record; it is " +
      "not something a customer can silently lose.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "at"],
    defaults: {
      subject: "Support accessed your {{siteName}} account",
      body:
        "<p>{{greeting}}</p><p>A member of our support team signed in to your " +
        "{{siteName}} account to help with a request. This happened at {{at}}.</p>" +
        "<p>They cannot change your password, your second factor or your email address.</p>" +
        "<p>If you were not expecting this, please contact us.</p>",
    },
  }),
  defineNotificationEvent({
    key: "account.password_changed",
    label: "Your password was changed",
    description:
      "The account's password was changed and every other sign-in session was ended (#805). " +
      "Sent to the address the account held when the request arrived, not the one it may have " +
      "been moved to in the same call. `account_security` was written for this event before it " +
      "existed — the group's own comment says a password change belongs here — so it is " +
      "mandatory: somebody who could silence this is somebody an attacker silences first.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "at", "sessionsEnded"],
    defaults: {
      subject: "Your {{siteName}} password was changed",
      body:
        "<p>{{greeting}}</p><p>The password on your {{siteName}} account was changed at " +
        "{{at}}. Other sign-in sessions on the account were ended ({{sessionsEnded}}), so any " +
        "device still signed in will need the new password.</p>" +
        "<p>If this was not you, contact us immediately — whoever did it can still read your " +
        "account.</p>",
    },
  }),
  defineNotificationEvent({
    key: "account.password_removed",
    label: "Your password was removed",
    description:
      "The account's password was removed by somebody signed in to it (M81 T81.14; the M81 " +
      "review's Q4). The account signs in with a code from then on, and its sessions stay as " +
      "they were. Its own event and not `account.password_changed`: that notice says a new " +
      "password is needed and that other sessions were ended, and neither is true here. " +
      "Mandatory, as every notice that the way in changed is: whoever removes a password from " +
      "a session they took is somebody the account's holder has to hear about.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP", "inbox"],
    variables: ["firstName", "at"],
    defaults: {
      subject: "The password on your {{siteName}} account was removed",
      body:
        "<p>{{greeting}}</p><p>The password on your {{siteName}} account was removed at " +
        "{{at}}. The account now signs in with a one-time code only. Nobody was signed out: " +
        "every device that was signed in still is.</p>" +
        "<p>If this was not you, sign in, end the sessions you do not recognise and contact " +
        "us: somebody else is signed in to your account.</p>",
    },
    defaultsByKind: {
      inbox: {
        subject: "Your password was removed",
        body:
          "The password on your account was removed at {{at}}. It now signs in with a " +
          "one-time code only, and nobody was signed out. If this was not you, end the " +
          "sessions you do not recognise and contact us.",
      },
    },
  }),
  defineNotificationEvent({
    key: "account.email_changed_by_support",
    label: "Your sign-in address was changed by support",
    description:
      "An operator moved this account to a different email address (#816). Sent to the OLD address, " +
      "before the column is replaced — the old address is where the real owner still is, and it is " +
      "the last moment at which they can be reached there. Mandatory: moving the address moves the " +
      "account, and somebody who could silence this would learn nothing until they could no longer " +
      "sign in.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "newEmail", "at"],
    defaults: {
      subject: "The sign-in address on your {{siteName}} account was changed",
      body:
        "<p>{{greeting}}</p><p>A member of our team changed the email address on your " +
        "{{siteName}} account to {{newEmail}} at {{at}}. From now on that address signs in to this " +
        "account, and this one does not.</p>" +
        "<p>If you did not ask for this, contact us immediately from this address — it is the one " +
        "we know is yours.</p>",
    },
  }),
  defineNotificationEvent({
    key: "account.second_factor_removed_by_support",
    label: "Your second sign-in step was removed by support",
    description:
      "An operator removed the authenticator, the passkeys and the recovery codes of this account " +
      "(F-277), usually because the person lost them. Mandatory, on the reasoning of the password " +
      "notices: it is the only thing that reaches the real owner when somebody else asked support " +
      "for it, and somebody who could silence it would learn only by finding the account used.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "at"],
    defaults: {
      subject: "The second sign-in step on your {{siteName}} account was removed",
      body:
        "<p>{{greeting}}</p><p>A member of our team removed the second sign-in step " +
        "(authenticator app, passkeys and recovery codes) from your {{siteName}} account at " +
        "{{at}}. Signing in now asks for your password only until you set a new one up.</p>" +
        "<p>If you did not ask for this, change your password and contact us immediately.</p>",
    },
  }),
  defineNotificationEvent({
    key: "account.phone_changed_by_support",
    label: "Your phone number was changed by support",
    description:
      "An operator removed the mobile number on this account (F-068). A new number support asks " +
      "for is `account.phone_change_started_by_support` instead, since it waits for its code, and a " +
      "number put in force for a lost phone is `account.phone_put_in_force_by_support`. Sent to the " +
      "account's EMAIL, which this act does not move, so the real owner is still reachable " +
      "there. Mandatory for the email change's reason: the number is a way in wherever sign-in " +
      "by phone code is on, and somebody who could silence this would learn nothing until " +
      "somebody else signed in as them.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "newPhone", "at"],
    defaults: {
      subject: "The phone number on your {{siteName}} account was changed",
      body:
        "<p>{{greeting}}</p><p>A member of our team changed the mobile number on your " +
        "{{siteName}} account at {{at}}. The number is now: <strong>{{newPhone}}</strong> " +
        "(empty if it was removed).</p>" +
        "<p>If you did not ask for this, contact us immediately.</p>",
    },
  }),
  defineNotificationEvent({
    key: "account.phone_change_started_by_support",
    label: "Support asked to change your phone number",
    description:
      "An operator asked to move the mobile number on this account to another (#252). Nothing " +
      "is in force yet: the new number becomes the account's only once the code sent to it is " +
      "entered. Sent at once to the account's email AND, by text, to the old number, so the " +
      "real owner hears of it wherever they can be reached, and can cancel it. Mandatory for " +
      "the reason of the other support notices: somebody who could silence it would learn " +
      "nothing until somebody else signed in as them.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["email", "sms"],
    variables: ["firstName", "newPhone", "expiresAt", "at"],
    defaults: {
      subject: "A change of the phone number on your {{siteName}} account was asked for",
      body:
        "<p>{{greeting}}</p><p>At {{at}} a member of our team asked to change the mobile number " +
        "on your {{siteName}} account to <strong>{{newPhone}}</strong>. A code was sent to that " +
        "number. The request ends at {{expiresAt}}.</p><p><strong>Nothing has changed yet.</strong> " +
        "Your account keeps its number until the code is entered.</p><p>If you did not ask for " +
        "this, sign in and cancel the change, or contact us.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "Phone change asked for",
        body:
          "{{siteName}}: support asked to move your account to the number {{newPhone}}. Nothing " +
          "changes unless its code is entered. Not you? Contact us.",
      },
    },
  }),
  defineNotificationEvent({
    key: "account.phone_put_in_force_by_support",
    label: "Support put a new phone number on your account",
    description:
      "An operator put a new mobile number in force for somebody who lost theirs (#252), " +
      "without the code a change otherwise waits for, and ended every session and trusted " +
      "device on the account. Sent to the account's email AND, by text, to the number it " +
      "lost: if somebody talked support into it, those are where the real owner still reads. " +
      "Mandatory for the reason of the other support notices.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["email", "sms"],
    variables: ["firstName", "newPhone", "at"],
    defaults: {
      subject: "A new phone number was put on your {{siteName}} account",
      body:
        "<p>{{greeting}}</p><p>At {{at}} a member of our team put the mobile number " +
        "<strong>{{newPhone}}</strong> on your {{siteName}} account, for a lost phone. Every " +
        "session on the account was ended, and every device it remembered forgotten: sign in " +
        "again.</p><p>If you did not ask for this, contact us immediately.</p>",
    },
    defaultsByKind: {
      sms: {
        subject: "New phone number on your account",
        body:
          "{{siteName}}: support put the number {{newPhone}} on your account and signed it out " +
          "everywhere. Not you? Contact us now.",
      },
    },
  }),
  defineNotificationEvent({
    key: "account.session_revoked",
    label: "A session was ended by support",
    description:
      "An operator ended one or all of this account's sessions (M34 T34.2b). Somebody else " +
      "signing you out looks exactly like a compromise from the inside, so the customer is told " +
      "what happened rather than left to guess.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "at"],
    defaults: {
      subject: "A sign-in session was ended — {{siteName}}",
      body:
        "<p>{{greeting}}</p><p>A member of our team ended a sign-in session on your " +
        "{{siteName}} account at {{at}}. You may need to sign in again.</p>" +
        "<p>If you were not expecting this, please contact us.</p>",
    },
  }),
  defineNotificationEvent({
    key: "account.absorbed_another",
    label: "Another account was merged into yours",
    description:
      "Another account was merged into this one (M81 T81.12), by an operator or because a " +
      "provider vouched for a phone number this account signs in with. Sent to the SURVIVING " +
      "account once the merge has committed (M81 review A3): what signed in to the other " +
      "account, a messenger identity among it, signs in to this one from now on, and its " +
      "holder is the only person who knows whether that other account was theirs. Mandatory, " +
      "as every notice that a way in was added is. `identities` names providers by key and " +
      "never a subject.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP", "inbox"],
    variables: ["firstName", "at", "identities"],
    defaults: {
      subject: "Another account was merged into your {{siteName}} account",
      body:
        "<p>{{greeting}}</p><p>Another account was merged into your {{siteName}} account " +
        "at {{at}}. What it held is on your account now, and the ways of signing in that came " +
        "with it now sign in to yours: {{identities}}.</p>" +
        "<p>If that other account was not yours, contact us immediately: somebody else may now " +
        "be able to act as you.</p>",
    },
    defaultsByKind: {
      inbox: {
        subject: "Another account was merged into yours",
        body:
          "Another account was merged into yours at {{at}}. Ways of signing in added: " +
          "{{identities}}. If it was not yours, contact us.",
      },
    },
  }),
  defineNotificationEvent({
    key: "account.email_change_requested",
    label: "An email change was requested",
    description:
      "Sent to the address the account currently uses when a change to a different one is " +
      "requested (M34 T34.6b). It goes to the OLD address on purpose: that is the one the real " +
      "owner still reads, and a change they did not ask for is the visible half of an account " +
      "takeover. The new address is named in full rather than masked — somebody whose account is " +
      "being moved needs to see where to.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "newEmail", "expiresAt"],
    defaults: {
      subject: "Someone asked to change your {{siteName}} email address",
      body:
        "<p>{{greeting}}</p><p>A request was made to change the email address on your " +
        "{{siteName}} account to <strong>{{newEmail}}</strong>. The request expires on " +
        "{{expiresAt}}.</p><p><strong>Nothing has changed yet.</strong> This address still signs " +
        "you in and still receives your messages until the new one is confirmed.</p>" +
        "<p>If you did not ask for this, sign in and cancel the request, and change how you sign " +
        "in.</p>",
    },
  }),
  defineNotificationEvent({
    key: "account.email_change_confirm",
    label: "Confirm a new email address",
    description:
      "Sent to the NEW address with the link that completes an email change (M34 T34.6b). " +
      "Separate from `account.email_verify`, which confirms an address the account already has — " +
      "this one asks somebody to prove they can read mail at an address the account is about to " +
      "move to, and the copy has to say so.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "verifyUrl", "expiresAt"],
    defaults: {
      subject: "Confirm your new {{siteName}} email address",
      body:
        "<p>{{greeting}}</p><p>Please confirm this address by visiting " +
        '<a href="{{verifyUrl}}">this link</a> before {{expiresAt}}. Until you do, your account ' +
        "keeps its current address.</p><p>If you did not ask for this, ignore this message — " +
        "nothing will change.</p>",
    },
  }),
  defineNotificationEvent({
    key: "account.phone_change_requested",
    label: "A phone change was requested",
    description:
      "Sent to the account's EMAIL when a change to a different mobile number is requested " +
      "(#1086). Not to the old number, which is the difference from the email change: the email " +
      "is the address every account has and every recovery flow already uses, the old phone may " +
      "be absent entirely, and on an account whose number was squatted in the first place it is " +
      "not the owner's. The new number is named in full rather than masked \u2014 somebody whose " +
      "sign-in identifier is being moved needs to see where to.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "newPhone", "expiresAt"],
    defaults: {
      subject: "Someone asked to change the phone number on your {{siteName}} account",
      body:
        "<p>{{greeting}}</p><p>A request was made to change the mobile number on your " +
        "{{siteName}} account to <strong>{{newPhone}}</strong>. A code was sent to that number, " +
        "and the request expires on {{expiresAt}}.</p><p><strong>Nothing has changed yet.</strong> " +
        "Your account keeps its current number until that code is entered.</p>" +
        "<p>If you did not ask for this, sign in and cancel the request, and change your " +
        "password.</p>",
    },
  }),
  defineNotificationEvent({
    key: "account.phone_change_confirm",
    label: "Confirm a phone number",
    description:
      "Sent to the number being confirmed, a new one or the account's own not yet confirmed, with " +
      "the code that completes it (#1086). The words are true of both. A code rather " +
      "than a link because it travels by SMS and a person types it back, and the only event in " +
      "the account group that is not email: proving somebody can read mail at an address says " +
      "nothing about whether they hold a phone, so this one has to go over the channel it is " +
      "proving. Kept SHORT on purpose \u2014 an SMS bills by segment, and every word past the code " +
      "is a recurring cost for copy nobody reads.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["SMS_TWILIO"],
    // A code is a pattern or nothing where the gateway has patterns (M80 T80.10).
    smsForm: "pattern",
    variables: ["firstName", "code", "expiresAt"],
    defaults: {
      subject: "Confirm your {{siteName}} phone number",
      body:
        "{{code}} is your {{siteName}} phone confirmation code. It expires shortly. " +
        "If you did not ask for it, ignore this message.",
    },
  }),
  defineNotificationEvent({
    key: "account.data_export_ready",
    label: "Your data export is ready",
    description:
      "The copy of their own data somebody asked for has been built and can be collected " +
      "(#547 T547.3b). Sent to the address the account CURRENTLY uses — a pending email change " +
      "must not divert it, because that is precisely the state an account takeover leaves behind. " +
      "Never silenceable: it answers a legal request the person made, and the `account.` rule in " +
      "`silenceable.ts` refuses any preference that tries.",
    audience: { user: true },
    group: "essential_delivery",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "downloadUrl", "expiresAt"],
    defaults: {
      subject: "Your {{siteName}} data is ready to download",
      body:
        "<p>{{greeting}}</p><p>The copy of your data you asked for is ready. You can " +
        'collect it <a href="{{downloadUrl}}">here</a> until {{expiresAt}}, while signed in to ' +
        "your account.</p><p>The link works once. If you did not ask for this, contact us — " +
        "somebody with access to your account did.</p>",
    },
  }),
  defineNotificationEvent({
    key: "account.email_verify",
    label: "Email verification",
    description: "A link to confirm ownership of a (new or changed) email address.",
    audience: { user: true },
    group: "account_security",
    transactional: true,
    channels: ["EMAIL_SMTP"],
    variables: ["firstName", "verifyUrl"],
    defaults: {
      subject: "Verify your {{siteName}} email address",
      body: '<p>{{greeting}}</p><p>Please confirm your email address by visiting <a href="{{verifyUrl}}">this link</a>.</p>',
    },
  }),
];
