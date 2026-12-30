/**
 * English catalog — abuse control: address blocks (M47 T47.3).
 *
 * A blocked person is answered with the ordinary rate-limit response, which
 * says nothing about why or for how long (T47.3c AC4): a message that names
 * the threshold tells an attacker how to stay under it, and one that names the
 * expiry tells them when to come back. These are the operator's words, on the
 * surface where blocks are managed.
 *
 * Moved out of the links milestone's file (M72 T72.6): the blocks are the
 * kernel's security surface, and a namespace has one owner.
 */
export const enIpBlock: Readonly<Record<string, string>> = {
  // --- abuse control (T47.3a, T47.3d) ---------------------------------------
  //
  // Nothing here is shown to a BLOCKED person: the refusal is the ordinary
  // rate-limit response and says nothing about why or for how long. These are
  // operator-facing, on the surface where blocks are managed.
  "ip_block.sensitive_action.auth.sign_in": "Sign in",
  "ip_block.sensitive_action.auth.otp_request": "Request a one-time code",
  "ip_block.sensitive_action.auth.otp_verify": "Verify a one-time code",
  "ip_block.sensitive_action.auth.password_reset": "Reset a password",
  "ip_block.sensitive_action.commerce.payment_attempt": "Attempt a payment",
  "ip_block.sensitive_action.media.public_upload": "Upload a file publicly",
  "ip_block.sensitive_action.engagement.form_submission": "Submit a form",
  "ip_block.sensitive_action.engagement.reaction": "React to content",
  "ip_block.not_found": "That block does not exist.",
  "ip_block.must_confirm":
    "This block covers your own address or a very wide range. Confirm it to go on.",
  "ip_block.already_lifted": "That block has already been lifted.",
  "ip_block.target_exactly_one": "Block either one address or one range, not both and not neither.",
  "ip_block.address_invalid": "That is not a valid IP address.",
  "ip_block.cidr_invalid": "That is not a valid address range.",
  "ip_block.action_unknown": "That is not one of the declared sensitive actions.",
  "ip_block.reason_required": "Give a reason. Somebody will read it months from now.",
  "ip_block.expiry_invalid": "That is not a valid expiry date.",
  "ip_block.expiry_in_past":
    "An expiry must be in the future. A block cannot be permanent \u2014 shared addresses mean blocks reach people who did nothing.",
};
