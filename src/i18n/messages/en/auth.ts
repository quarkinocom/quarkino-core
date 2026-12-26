/** English catalog — auth / OTP / token / session-identity (M27 T27.6 batch A). */
export const enAuth: Readonly<Record<string, string>> = {
  "auth.user_gone": "User no longer exists.",
  "auth.current_password_incorrect": "Current password is incorrect.",
  "auth.password_reset_invalid": "This password reset link is no longer valid. Request a new one.",
  "auth.refresh_invalid": "Invalid refresh token.",
  "auth.handoff_invalid": "That sign-in link is not valid any more. Ask for a new one.",
  "auth.refresh_expired": "Refresh token has expired.",
  "auth.refresh_missing": "Missing refresh token.",
  "auth.otp.wrong_code": "That code is not right. Check it and try again.",
  "auth.otp.expired": "That code is no longer valid. Ask for a new one.",
  "auth.otp.too_many_attempts": "Too many wrong codes. Ask for a new one.",
  "auth.otp.too_soon": "A code was just sent. You can ask for another in {seconds} seconds.",
  "auth.otp.identifier_not_allowed": "A sign-in code cannot be sent to that kind of address here.",
  "auth.otp.identifier_invalid": "That is not an email address or a phone number.",
  "auth.otp.channel_unavailable": "A sign-in code cannot be sent that way right now.",
  "auth.otp.code_length": "The code has {length} digits.",
  "auth.otp_no_active_code": "No active code for this email. Request a new one.",
  // Session / admin-area guards + Google credential (M27 T27.9 batch D).
  "auth.origin_not_allowed": "This request comes from a site that may not act on your behalf.",
  "auth.missing_or_invalid_access_token": "Missing or invalid access token.",
  "auth.access_expired": "The access token has expired. Refresh the session.",
  "auth.two_transports":
    "This request carries both a session cookie and an Authorization header. Send one.",
  "auth.administrator_access_required": "Administrator access required.",
  "auth.you_do_not_have_permission_to": "You do not have permission to access this area.",
  "auth.invalid_or_expired_google_credential": "Invalid or expired Google credential.",
  "auth.google_credential_is_missing_required_profile":
    "Google credential is missing required profile fields.",
  "auth.this_google_account_s_email_address":
    "This Google account's email address is not verified.",
  "auth.refresh_reused":
    "This session was signed out as a precaution, because one of its sign-in tokens was used twice. Please sign in again.",
  "auth.invalid_credentials": "Invalid email or password.",
  "auth.impersonated_session_cannot_be_refreshed":
    "A support session cannot be extended. Stop impersonating and sign in again.",
  "auth.support_session_cannot_use_the_admin_area":
    "A support session cannot use the admin area. Stop impersonating first.",
  "auth.support_session_has_ended": "This support session has ended.",
  "auth.this_is_not_a_support_session": "This is not a support session.",
  "auth.the_support_session_could_not_be_ended":
    "The support session could not be ended. Try again.",
  "auth.a_support_session_may_not_do_this":
    "A support session cannot change this account's credentials or identity.",
  "auth.this_sign_in_method_is_not_available": "This sign-in method is not available on this site.",
  "auth.password_too_short": "Password is too short.",
  "auth.password_too_long": "Password is too long.",
  "auth.password_needs_lower_case": "Password needs a lower-case letter.",
  "auth.password_needs_upper_case": "Password needs an upper-case letter.",
  "auth.password_needs_a_digit": "Password needs a digit.",
  "auth.password_needs_a_symbol": "Password needs a symbol.",
  "auth.password_is_known_to_be_breached":
    "This password appears in public breach lists. Choose another.",
  "auth.password_was_used_recently":
    "You have used this password recently. Choose a different one.",
  "auth.password_has_expired":
    "Your password has expired and must be changed before you can sign in.",
  "auth.password_change_required":
    "Your password was set for you. Choose your own before continuing.",
  "auth.new_password_must_differ": "Choose a password different from your current one.",
  "auth.password_sign_in_is_not_offered": "Passwords are not used to sign in on this site.",
  "auth.current_password_required": "Enter your current password to change it.",
  "auth.operator_password_is_changed_in_the_panel":
    "A staff account's password is changed in the admin panel.",
  "auth.password_changed_meanwhile":
    "Your password was changed by another request while this one was running. Try again.",
  "auth.password_is_the_only_way_in":
    "Your password is the only way to sign in to this account. Add an email address or a phone number that can receive a sign-in code before removing it.",
};
