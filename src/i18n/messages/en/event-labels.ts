/** English catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const enKernelEventLabels: Readonly<Record<string, string>> = {
  "kernel_event.account.absorbed_another.label": "Another account was merged into yours",
  "kernel_event.account.absorbed_another.description":
    "When another account is merged into this one, by an operator or because both have the same proven phone number. Sent to the holder of the account that stays.",
  "kernel_event.account.data_export_ready.label": "Your data export is ready",
  "kernel_event.account.data_export_ready.description":
    "When the copy of their own data that a person asked for is ready to collect. Sent to that person.",
  "kernel_event.account.email_change_confirm.label": "Confirm a new email address",
  "kernel_event.account.email_change_confirm.description":
    "When somebody asks to move their account to a new email address. Sent to the new address, with the link that completes the change.",
  "kernel_event.account.email_change_requested.label": "An email change was requested",
  "kernel_event.account.email_change_requested.description":
    "When a change to another email address is asked for. Sent to the address the account uses now, so its holder learns of a change they did not ask for.",
  "kernel_event.account.email_changed_by_support.label":
    "Your sign-in address was changed by support",
  "kernel_event.account.email_changed_by_support.description":
    "When an operator moves an account to a different email address. Sent to the old address.",
  "kernel_event.account.email_verify.label": "Email verification",
  "kernel_event.account.email_verify.description":
    "When an email address has to be confirmed, for example after signing up. Sent to that address, with the link that confirms it.",
  "kernel_event.account.password_changed.label": "Your password was changed",
  "kernel_event.account.password_changed.description":
    "When the password of an account is changed and its other sessions are ended. Sent to the account's holder.",
  "kernel_event.account.password_removed.label": "Your password was removed",
  "kernel_event.account.password_removed.description":
    "When somebody signed in to an account removes its password, so that it signs in with a one-time code only. Sent to the account's holder.",
  "kernel_event.account.phone_change_confirm.label": "Confirm a phone number",
  "kernel_event.account.phone_change_confirm.description":
    "When somebody confirms a mobile number: a new one for their account, or the one it has that was never confirmed. Sent by text message to that number, with the code that completes it.",
  "kernel_event.account.phone_change_requested.label": "A phone change was requested",
  "kernel_event.account.phone_change_requested.description":
    "When a change to another mobile number is asked for. Sent to the account's email, so its holder learns of a change they did not ask for.",
  "kernel_event.account.phone_changed_by_support.label": "Your phone number was changed by support",
  "kernel_event.account.phone_changed_by_support.description":
    "When an operator removes the mobile number of an account. Sent to the account's email.",
  "kernel_event.account.phone_put_in_force_by_support.label":
    "Support put a new phone number on your account",
  "kernel_event.account.phone_put_in_force_by_support.description":
    "When an operator puts a new mobile number on an account at once, for somebody who lost theirs, and ends its sessions. Sent to the account's email and, by text message, to the number it had.",
  "kernel_event.account.phone_change_started_by_support.label":
    "Support asked to change your phone number",
  "kernel_event.account.phone_change_started_by_support.description":
    "When an operator asks to change the mobile number of an account, before the new number is confirmed. Sent to the account's email and, by text message, to its present number.",
  "kernel_event.account.second_factor_removed_by_support.label":
    "Your second sign-in step was removed by support",
  "kernel_event.account.second_factor_removed_by_support.description":
    "When an operator removes the second sign-in step of an account, usually because its holder lost it. Sent to the account's holder.",
  "kernel_event.account.session_revoked.label": "A session was ended by support",
  "kernel_event.account.session_revoked.description":
    "When an operator ends one or all of the sessions of an account. Sent to the account's holder.",
  "kernel_event.account.support_access.label": "Support accessed your account",
  "kernel_event.account.support_access.description":
    "When an operator signs in as a customer to help them. Sent to that customer.",
  "kernel_event.account.welcome.label": "Welcome",
  "kernel_event.account.welcome.description": "When a customer signs up. Sent to that customer.",
  "kernel_event.admin.bulk_action.label": "Bulk action summary (ops)",
  "kernel_event.admin.bulk_action.description":
    "When an operator runs a bulk action on many records, or one that partly failed. Sent to the operations addresses.",
  "kernel_event.admin.developer_role_changed.label": "Developer tier changed (security)",
  "kernel_event.admin.developer_role_changed.description":
    "When the developer role is given to an administrator or taken from one. Sent to the operations addresses.",
  "kernel_event.admin.feature_toggled.label": "Feature toggled (ops)",
  "kernel_event.admin.feature_toggled.description":
    "When an operator switches a feature on or off. Sent to the operations addresses.",
  "kernel_event.admin.login.failed.label": "Admin sign-in (failed)",
  "kernel_event.admin.login.failed.description":
    "When somebody enters a wrong password for an administrator's account. Sent to the operations addresses.",
  "kernel_event.admin.login.succeeded.label": "Admin sign-in (success)",
  "kernel_event.admin.login.succeeded.description":
    "When an administrator signs in to the panel. Sent to the operations addresses.",
  "kernel_event.admin.secrets_provisioned.label": "Instance secrets provisioned (ops)",
  "kernel_event.admin.secrets_provisioned.description":
    "When the instance makes its own secret keys on its first run. Sent to the operations addresses.",
  "kernel_event.admin.storage_window_alert.label": "Storage fallback or mirror used (ops)",
  "kernel_event.admin.storage_window_alert.description":
    "When a file is missing from its storage and is read from the fallback, or the mirror refuses a file. At most once an hour for each location. Sent to the operations addresses.",
  "kernel_event.auth.2fa_disabled.label": "Two-factor authentication disabled",
  "kernel_event.auth.2fa_disabled.description":
    "When two-factor authentication is switched off on an account. Sent to the account's holder.",
  "kernel_event.auth.2fa_enabled.label": "Two-factor authentication enabled",
  "kernel_event.auth.2fa_enabled.description":
    "When two-factor authentication is switched on for an account. Sent to the account's holder.",
  "kernel_event.auth.admin_password_reset.label": "Administrator password reset link",
  "kernel_event.auth.admin_password_reset.description":
    "When an administrator who cannot sign in asks for a new password. Sent to that administrator, with the link that sets it.",
  "kernel_event.auth.login.locked.label": "Account temporarily locked (security)",
  "kernel_event.auth.login.locked.description":
    "When an account is locked for a while after repeated failed sign-ins. Sent to the operations addresses.",
  "kernel_event.auth.new_device.label": "New device signed in",
  "kernel_event.auth.new_device.description":
    "When an account is signed in to from a device it has not used before. Sent to the account's holder.",
  "kernel_event.auth.otp_code.label": "Login code (OTP)",
  "kernel_event.auth.otp_code.description":
    "When somebody signs in with a one-time code by email. Sent to the address they entered, with the code.",
  "kernel_event.auth.otp_code_sms.label": "Login code (OTP) by text message",
  "kernel_event.auth.otp_code_sms.description":
    "When somebody signs in with a one-time code by phone. Sent by text message to the number they entered, with the code.",
  "kernel_event.auth.passkey_added.label": "Passkey added",
  "kernel_event.auth.passkey_added.description":
    "When a passkey is added to an account. Sent to the account's holder.",
  "kernel_event.auth.passkey_removed.label": "Passkey removed",
  "kernel_event.auth.passkey_removed.description":
    "When a passkey is removed from an account. Sent to the account's holder.",
  "kernel_event.auth.recovery_code_used.label": "Recovery code used to sign in",
  "kernel_event.auth.recovery_code_used.description":
    "When an account is signed in to with one of its recovery codes. Sent to the account's holder.",
  "kernel_event.auth.suspicious_sign_in.label": "Sign-in that did not look like you",
  "kernel_event.auth.suspicious_sign_in.description":
    "When a sign-in does not look like the ones before it: a new address, a new browser, or several failures first. Sent to the account's holder.",
  "kernel_event.automation.provider_down.label": "An automation provider stopped answering",
  "kernel_event.automation.provider_down.description":
    "When a provider of automation fails repeatedly and calls to it are paused. Once each time it goes down. Sent to the operations addresses.",
  "kernel_event.automation.rate_anomaly.label": "Unusual model call rate",
  "kernel_event.automation.rate_anomaly.description":
    "When the model is called unusually often in a short time. Sent to the operations addresses.",
  "kernel_event.automation.sisters_stale.label": "Translations have gone stale",
  "kernel_event.automation.sisters_stale.description":
    "From time to time, with a list of the translations whose original has changed since. Sent to the operations addresses.",
  "kernel_event.automation.spend_threshold.label": "Model spend threshold reached",
  "kernel_event.automation.spend_threshold.description":
    "When this month's cost of the model passes the threshold in the settings. Sent to the operations addresses.",
  "kernel_event.automation.translation_completed.label": "Translation drafts ready",
  "kernel_event.automation.translation_completed.description":
    "When a translation job ends and its drafts are ready for review. Sent to the operations addresses.",
  "kernel_event.automation.translation_failed.label": "Translation job failed",
  "kernel_event.automation.translation_failed.description":
    "When a translation job ends with failures. Sent to the operations addresses, with a list of the fields that failed.",
  "kernel_event.broadcasts.failed.label": "A broadcast could not be sent",
  "kernel_event.broadcasts.failed.description":
    "When a broadcast cannot go on after repeated errors: what was already prepared is sent, the rest is not. Sent to the operator who sent the broadcast.",
  "kernel_event.broadcasts.finished.label": "A broadcast finished",
  "kernel_event.broadcasts.finished.description":
    "When the last message of a broadcast is settled, with how many were reached, failed and passed over. Sent to the operator who sent the broadcast.",
  "kernel_event.broadcasts.marketing.label": "Announcement (marketing)",
  "kernel_event.broadcasts.marketing.description":
    "When an operator sends a marketing broadcast. Sent to the people of its audience who agreed to marketing messages, with a link to stop them.",
  "kernel_event.broadcasts.service.label": "Announcement (service)",
  "kernel_event.broadcasts.service.description":
    "When an operator sends a broadcast about the service people already use. Sent to everybody in its audience, without asking for marketing consent.",
  "kernel_event.export_schedule.disabled.label":
    "A scheduled export was switched off because its creator lost access",
  "kernel_event.export_schedule.disabled.description":
    "When a scheduled export is switched off because the operator who set it up lost access. Sent to the operators who may set it up again.",
  "kernel_event.export_schedule.failing.label":
    "A scheduled export has failed several times running",
  "kernel_event.export_schedule.failing.description":
    "When a scheduled export has failed several times in a row; it keeps trying. Sent to the operations addresses.",
  "kernel_event.media.regeneration_completed.label": "Media renditions rebuilt",
  "kernel_event.media.regeneration_completed.description":
    "When the image sizes of a policy have been made again for the whole library, with how many were done, skipped and failed. Sent to the operations addresses.",
  "kernel_event.media.scan.infected.label": "A scanner found malware in an uploaded file",
  "kernel_event.media.scan.infected.description":
    "When the virus scanner finds malware in an uploaded file; the file is withheld at once. One message for each file. Sent to the operations addresses.",
  "kernel_event.notification.channel_down.label": "A notification channel stopped answering",
  "kernel_event.notification.channel_down.description":
    "When a notification channel fails repeatedly and is paused. Once each time it goes down. Sent to the operations addresses.",
  "kernel_event.notification.rate_anomaly.label": "Unusual notification send rate",
  "kernel_event.notification.rate_anomaly.description":
    "When unusually many notifications are sent in a short time. Sent to the operations addresses.",
  "kernel_event.notification.spend_threshold.label": "Notification spend threshold reached",
  "kernel_event.notification.spend_threshold.description":
    "When this month's cost of paid channels, such as text messages, passes the threshold in the settings. Sent to the operations addresses.",
  "kernel_event.ops.erasure_sweep.stuck.label":
    "A postponed erasure is due and could not be carried out",
  "kernel_event.ops.erasure_sweep.stuck.description":
    "When a postponed erasure is due and cannot be carried out. At most once a day while it lasts. Sent to the operations addresses.",
  "kernel_event.ops.export_quota.exceeded.label":
    "An operator's exports crossed the volume threshold",
  "kernel_event.ops.export_quota.exceeded.description":
    "When one operator's exports pass the number of rows the settings allow for a period; nothing is refused. Once for each operator and period. Sent to the operations addresses.",
  "kernel_event.ops.media_scan.failing.label": "The virus scanner has stopped answering",
  "kernel_event.ops.media_scan.failing.description":
    "When several virus scans in a row end without an answer; new uploads stay out of reach until the scanner is back. Sent to the operations addresses.",
  "kernel_event.ops.upload_sweep.large.label":
    "The abandoned-upload sweep removed an unusual number of objects",
  "kernel_event.ops.upload_sweep.large.description":
    "When the cleaning of abandoned uploads removes unusually many files at once. At most once a day. Sent to the operations addresses.",
  "kernel_event.organization.invitation_accepted.label": "Organization invitation accepted",
  "kernel_event.organization.invitation_accepted.description":
    "When somebody accepts an invitation to an organisation. Sent to the person who invited them.",
  "kernel_event.organization.invitation_sent.label": "Organization invitation sent",
  "kernel_event.organization.invitation_sent.description":
    "When an operator invites somebody to an organisation. Sent to the invited address, with the link to accept.",
  "kernel_event.organization.membership_removed.label": "Organization membership removed",
  "kernel_event.organization.membership_removed.description":
    "When somebody is removed from an organisation. Sent to that person.",
  "kernel_event.organization.membership_suspended.label": "Organization membership suspended",
  "kernel_event.organization.membership_suspended.description":
    "When a member's access to an organisation is suspended. Sent to that member.",
  "kernel_event.organization.role_changed.label": "Organization role changed",
  "kernel_event.organization.role_changed.description":
    "When a member's role in an organisation changes. Sent to that member.",
  "kernel_event.privacy.erasure_deferred.label": "Erasure partly deferred by a legal obligation",
  "kernel_event.privacy.erasure_deferred.description":
    "When a person's data is erased but some records have to be kept by law. Sent to that person, with what is kept and until when.",
  "kernel_event.remark.mention.label": "You were mentioned in a note",
  "kernel_event.remark.mention.description":
    "When a colleague mentions an operator in an internal note. Sent to the operator who was mentioned.",
  "kernel_event.report_schedule.anomaly.label":
    "A scheduled report's figure moved outside its band",
  "kernel_event.report_schedule.anomaly.description":
    "When a watched figure of a scheduled report leaves its band. Once, until it is back. Sent to the recipients of the schedule who may see the report.",
  "kernel_event.report_schedule.delivered.label": "A scheduled report is ready",
  "kernel_event.report_schedule.delivered.description":
    "When a scheduled report has run and its file is ready. Sent to each recipient of the schedule, with a link to it.",
  "kernel_event.report_schedule.disabled.label":
    "A schedule was switched off because its creator lost access",
  "kernel_event.report_schedule.disabled.description":
    "When a scheduled report is switched off because the operator who set it up lost access. Sent to the operators who may set it up again.",
  "kernel_event.report_schedule.failed.label": "A scheduled report did not go out",
  "kernel_event.report_schedule.failed.description":
    "When a scheduled report reached nobody, or fewer people than it should; the schedule stays on. Sent to the operations addresses.",
  "kernel_event.report_schedule.recovered.label":
    "A scheduled report's figure came back inside its band",
  "kernel_event.report_schedule.recovered.description":
    "When a watched figure of a scheduled report is back in its band. Sent to the people who were told that it had left.",
  "kernel_event.security.ip_block.created.label": "Abuse control blocked an address",
  "kernel_event.security.ip_block.created.description":
    "When an address is blocked by itself after repeated failures on a sensitive action. A wave of blocks is one message. Sent to the operations addresses.",
  "kernel_event.system.event_delivery_failed.label": "A domain event could not be delivered",
  "kernel_event.system.event_delivery_failed.description":
    "When a part of the system could not handle an internal event after every attempt; it is kept and can be tried again. Sent to the operations addresses.",
  "kernel_event.system.upgrade_completed.label": "Upgrade completed",
  "kernel_event.system.upgrade_completed.description":
    "When an upgrade of the instance is finished. Sent to the operations addresses.",
  "kernel_event.system.upgrade_failed.label": "Upgrade failed",
  "kernel_event.system.upgrade_failed.description":
    "When an upgrade of the instance stops before it is finished. Sent to the operations addresses.",
  "kernel_event.timeline.node_confirmed.label": "Timeline step confirmed",
  "kernel_event.timeline.node_confirmed.description":
    "When an operator confirms a step on a record, such as a stage of an order. Sent to the person the record belongs to.",
  "kernel_event.webhook_subscription.disabled.label": "A webhook subscription was switched off",
  "kernel_event.webhook_subscription.disabled.description":
    "When a webhook is switched off because its receiver is gone, or has only failed for three days. Sent to the operations addresses.",
};
