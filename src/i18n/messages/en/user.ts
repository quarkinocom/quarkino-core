/** English catalog — admin user management (M27 T27.6 batch A). */
export const enUser: Readonly<Record<string, string>> = {
  "user.not_found": "User not found.",
  "user.instance_only":
    "An account belongs to the person, not to one organisation. Act in the instance's own organisation to work with it.",
  "user.unnamed": "Unnamed account {reference}",
  "user.merged": "This account was merged into another one.",
  "user.password_required_promote": "A password is required to promote a user to admin.",
  "user.no_self_demote": "You cannot demote your own account.",
  "user.last_admin": "At least one active admin is required.",
  "user.no_self_deactivate": "You cannot deactivate your own account.",
  "user.no_self_delete": "You cannot delete your own account.",
  "user.last_instance_admin": "Refused: this is the last account able to administer the instance.",
};
