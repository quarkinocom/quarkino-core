/** English catalog — organisations, memberships and invitations (M33 T33.4c). */
export const enOrganization: Readonly<Record<string, string>> = {
  "organization.not_found": "Organization not found.",
  "organization.member_not_found": "That person is not a member of this organization.",
  "organization.key_already_exists": "An organization with the key “{key}” already exists.",
  "organization.suspend_before_deleting":
    "Suspend this organization before deleting it. Deleting removes {members} member(s), {orders} order(s), {entries} content entry/entries and everything else belonging to it, and cannot be undone.",
  "organization.root_cannot_be_deleted": "The root organization cannot be deleted.",
  "organization.root_cannot_be_rekeyed": "The root organization's key cannot be changed.",
  "organization.root_cannot_be_suspended": "The root organization cannot be suspended.",
  "organization.cannot_leave_root":
    "Members cannot be removed from the root organization; suspend them instead.",
  "organization.would_leave_no_administrator":
    "This would leave the organization with no administrator.",
  "organization.already_a_member": "That address already belongs to this organization.",
  "organization.invitation_email_required": "An invitation needs an email address.",
  "organization.invitation_already_pending":
    "An invitation is already pending for that address. Revoke it before sending another.",
  "organization.invitation_not_found": "Invitation not found.",
  "organization.invitation_already_accepted": "That invitation has already been accepted.",
  "organization.invitation_revoked": "That invitation was revoked.",
  "organization.invitation_expired": "That invitation has expired. Ask for a new one.",
  "organization.invitation_organization_inactive": "That organization is not active.",
  "organization.invitation_membership_suspended":
    "Your membership of that organization is suspended. One of its administrators can reactivate it.",
  "organization.instance_only":
    "This is shared by every organisation. Act in the instance's own organisation to work with it.",
  "organization.platform_admin_required": "Only a platform administrator may do that.",
  "organization.storefront_key_not_found": "Storefront key not found.",
  "organization.form_store_unavailable":
    "This needs a form, and this instance cannot read forms right now: the module that keeps them is not enabled. Choose another option.",
  "storefront.unknown_key":
    "This storefront key is not recognised. Check the key the storefront sends in x-storefront-key.",
};
