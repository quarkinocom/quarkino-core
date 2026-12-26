/** English catalog — account security (2FA / step-up / WebAuthn / sessions). */
export const enSecurity: Readonly<Record<string, string>> = {
  "security.2fa_setup_first": "Start 2FA setup before enabling it.",
  "security.2fa_code_invalid": "That code is invalid. Try the current code from your app.",
  "security.2fa_not_enabled": "Two-factor authentication is not enabled.",
  "security.password_incorrect": "Your password is incorrect.",
  "security.step_up_nothing_to_prove":
    "This account has no password or second step to confirm with. Add one in your security settings first.",
  "security.step_up_phone_code_required":
    "Confirm with the code we send to your phone: ask for one first.",
  "security.step_up_phone_code_invalid": "That code is not right. {attemptsLeft} tries left.",
  "security.step_up_phone_code_expired": "That code has expired or was used up. Ask for a new one.",
  "security.step_up_phone_code_too_often":
    "Too many codes asked for. Wait a little, then try again.",
  "security.step_up_phone_changed_recently":
    "Your phone number was confirmed only recently, so a code to it cannot confirm it is you yet. Sign in again instead.",
  "security.step_up_phone_not_offered":
    "This account confirms with its password or second step, not with a code to its phone.",
  "security.step_up_phone_unavailable": "We cannot send a code to your phone right now.",
  "security.step_up_passkey_only":
    "This account is protected by a passkey. Confirm with one of your recovery codes.",
  "security.code_invalid": "That code is invalid.",
  "security.webauthn_challenge_expired": "Registration challenge expired — start again.",
  "security.webauthn_challenge_used": "This registration was already used — start again.",
  "security.webauthn_challenge_invalid": "Invalid registration challenge.",
  "security.webauthn_verify_failed": "Could not verify the security key.",
  "security.webauthn_credential_not_found": "Credential not found.",
  "security.webauthn_no_passkeys": "No passkeys registered.",
  "security.session_not_found": "Session not found.",
  "security.trusted_device_not_found": "Trusted device not found.",
  "security.invalid_two_factor_challenge": "Invalid or expired two-factor challenge.",
  "security.webauthn_verification_failed": "WebAuthn verification failed.",
  "security.activity.sign_in": "Signed in",
  "security.activity.sign_in_failed": "Failed sign-in attempt",
  "security.activity.sign_in_failed.bad_password": "Failed sign-in — wrong password",
  "security.activity.sign_in_failed.unknown_account": "Failed sign-in — unrecognised account",
  "security.activity.sign_in_failed.inactive": "Failed sign-in — account not active",
  "security.activity.sign_in_failed.twofa_failed": "Failed sign-in — second factor not accepted",
  "security.activity.sign_in_failed.locked": "Failed sign-in — account temporarily locked",
  "security.activity.sign_in_failed.rate_limited": "Failed sign-in — too many attempts",
  "security.activity.sign_in_failed.expired": "Sign-in refused — the password has expired",
  "security.activity.sign_in_failed.twofa_required": "Sign-in waiting for the second step",
  "security.activity.sign_in_failed.risk_challenged": "Sign-in held for a confirmation code",
  "security.activity.sign_in_failed.risk_challenge_failed":
    "Failed sign-in — confirmation code not accepted",
  "security.activity.sign_in_failed.challenge_reused":
    "Failed sign-in — a sign-in step was used twice",
  "security.activity.sign_in_failed.otp_failed": "Failed sign-in — wrong or expired code",
  "security.activity.two_factor_enabled": "Two-factor authentication turned on",
  "security.activity.two_factor_disabled": "Two-factor authentication turned off",
  "security.activity.passkey_added": "A passkey was added",
  "security.activity.passkey_removed": "A passkey was removed",
  "security.activity.recovery_codes_regenerated": "Recovery codes replaced",
  "security.activity.password_reset_requested": "A password reset was requested",
  "security.activity.password_reset_completed": "Password reset completed",
  "security.activity.password_set": "A password was set",
  "security.activity.password_changed": "Password changed",
  "security.activity.password_removed": "Password removed",
  "security.activity.session_ended_by_reuse":
    "A session was signed out because one of its sign-in tokens was used twice",
  "security.activity.support_access_started": "Support signed in to your account",
  "security.activity.support_access_ended": "Support left your account",
  "security.activity.session_ended_by_support": "A sign-in session was ended by support",
  "security.activity.all_sessions_ended_by_support": "All sign-in sessions were ended by support",
  "security.activity.second_factor_removed_by_support":
    "Your second sign-in step was removed by support",
  "security.second_factor_is_the_instances":
    "Removing somebody's second sign-in step is for the instance's own operators.",
  "security.second_factor_not_your_own":
    "You cannot remove your own second step here. Use your account security settings.",
  "security.activity.email_changed": "Email address changed",
  "security.activity.phone_changed_by_support":
    "Phone number changed by support, or a change asked for",
  "security.activity.phone_put_in_force_by_support": "Phone number put in force by support",
  "security.activity.account_reactivated": "Account reactivated",
  "security.activity.account_deactivated": "Account deactivated",
  "security.support_visit_not_found": "No such support visit.",
  "security.instance_only":
    "Sign-in attempts and address blocks are the whole instance's. Act in the instance's own organisation to work with them.",
  "security.support_visit.recording_counted":
    "Actions taken during the visit are recorded. What support READ is only counted (how many records, of which kinds), never kept as content. An empty list means no action was recorded, not that nothing happened.",
  "security.support_visit.recording_none":
    "Actions taken during the visit are recorded. No reads were counted for this visit. An empty list means no action was recorded, not that nothing happened.",
};
