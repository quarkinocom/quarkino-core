/** English catalog — admin (bulk / saved views) (M27 T27.9 batch D). */
export const enAdmin: Readonly<Record<string, string>> = {
  "admin.provide_at_least_one_id": "Provide at least one id.",
  "admin.saved_view_query_is_too_large":
    "This view holds too many filters to be saved. Remove some and try again.",
  "saved_view.sort_invalid": "A saved view's `sort` must be a non-empty string.",
  "saved_view.columns_invalid": "A saved view's `columns` must be a list of column keys.",
  "saved_view.filters_invalid": "A saved view's `filters` must be an object.",
  "saved_view.filter_unknown": "The list has no filter `{filter}`.",
  "saved_view.filter_invalid": "The list does not accept this value for the filter `{filter}`.",
  "admin.saved_view_not_found": "Saved view not found.",
  // A report favourite names a report the caller may run (#406). One message
  // for "no such report" and "not yours to run", as the report catalogue hides both.
  "admin.saved_view_report_unknown": "There is no report with this key that you can run.",
  "admin.only_the_owner_may_modify_a": "Only the owner may modify a saved view.",
  "admin.a_saved_view_needs_a_name": "A saved view needs a name.",
  "admin.a_saved_view_with_that_name": "A saved view with that name already exists.",
  "admin.params_status_must_be_a_status": "`params.status` must be a status key.",
  "admin.params_status_must_be_a_valid": "`params.status` must be a valid order status.",
  "admin.params_status_must_be_a_valid_2": "`params.status` must be a valid submission status.",
  "admin.unknown_resource": 'Unknown resource: "{resource}"',
  "admin.missing_capability_resource": 'Missing capability for resource "{resource}".',
  "admin.unknown_action": 'Unknown action "{action}" for resource "{resource}".',
  "admin.missing_capability_action": 'Missing capability for action "{action}".',
  "admin.unknown_nav_item": 'Unknown or forbidden nav item: "{key}"',
  "admin.unknown_nav_group": 'Unknown nav group: "{group}"',
  "admin.too_many_ids": "Too many ids (max {max}).",
  "admin.selection_not_visible": "Selection contains {count} record(s) you may not see.",
  "role.not_found": "Role not found.",
  "role.key_already_exists": 'A role with the key "{key}" already exists.',
  "role.unknown_capability": "Unknown capability: {capabilities}",
  // #989 \u2014 one capability, named twice with two scopes. Refused rather than
  // resolved: the primary key is the capability, so only one row can exist.
  "role.capability_granted_twice":
    "Each capability may be granted once. Granted more than once: {capabilities}",
  "role.unknown_role": "Unknown role: {roles}",
  "role.still_assigned":
    "This role is still in use: {count} person(s) hold it or have an open invitation to it. Choose another role for them first.",
  "role.system_role_cannot_be_deleted":
    "A system role cannot be deleted — it is provisioned by the instance.",
  "role.system_role_edit_would_be_undone":
    "The {fields} of a system role are set by the instance, and the next update would restore them. Make a role of your own to change them.",
  "role.reassignment_target_not_found": "The role to reassign holders to was not found.",
  "role.cannot_reassign_to_itself": "A role cannot be reassigned to itself.",
  "role.cannot_grant_capability_you_lack":
    "You cannot grant a capability you do not hold yourself: {capabilities}",
  "role.cannot_act_on_role_at_or_above_your_level":
    'You cannot act on the role "{role}" — it ranks at or above your own.',
  "role.system_role_cannot_be_rekeyed":
    "A system role's key cannot be changed — code and seeds address it by key.",
  "role.would_lock_the_instance_out":
    "Refused: this change would leave no account able to administer the instance.",
  "impersonation.not_permitted_against_this_account": "You may not sign in as this account.",
  "impersonation.subject_disabled":
    "This account is disabled, so a support session on it would reach nothing. Enable it first.",
  "role.assignment_not_found": "This account does not hold that role.",
  "audit.log_not_found": "That audit entry does not exist.",
  "privacy.requests_instance_only":
    "Privacy requests are the whole instance's. Act in the instance's own organisation to read them.",
  // F-588: the labels of the bulk menu, by resource and action.
  "admin.bulk_label.case_documents.approve": "Approve documents",
  "admin.bulk_label.case_documents.reject": "Reject documents",
  "admin.bulk_label.cases.apply_label": "Apply label",
  "admin.bulk_label.cases.remove_label": "Remove label",
  "admin.bulk_label.cases.set_status": "Set case status",
  "admin.bulk_label.coupons.delete": "Delete",
  "admin.bulk_label.entries.apply_label": "Apply label",
  "admin.bulk_label.entries.delete": "Delete",
  "admin.bulk_label.entries.duplicate": "Duplicate",
  "admin.bulk_label.entries.pin": "Pin",
  "admin.bulk_label.entries.publish": "Publish",
  "admin.bulk_label.entries.remove_label": "Remove label",
  "admin.bulk_label.entries.unpin": "Unpin",
  "admin.bulk_label.entries.unpublish": "Unpublish",
  "admin.bulk_label.media.delete": "Delete",
  "admin.bulk_label.orders.advance": "Advance fulfillment stage",
  "admin.bulk_label.orders.apply_label": "Apply label",
  "admin.bulk_label.orders.remove_label": "Remove label",
  "admin.bulk_label.submissions.mark_read": "Mark read",
  "admin.bulk_label.submissions.mark_unread": "Mark unread",
  "admin.bulk_label.submissions.set_status": "Set lead status",
  "admin.bulk_label.ugc.approve": "Approve UGC",
  "admin.bulk_label.ugc.reject": "Reject UGC",
  "admin.bulk_label.ugc.spam": "Spam UGC",
  "admin.bulk_label.users.apply_label": "Apply label",
  "admin.bulk_label.users.deactivate": "Deactivate",
  "admin.bulk_label.users.delete": "Delete (GDPR erasure)",
  "admin.bulk_label.users.reactivate": "Reactivate",
  "admin.bulk_label.users.remove_label": "Remove label",
  "admin.bulk_label.users.set_customer_group": "Set customer group",
  // The system roles' names and descriptions, as an instance is seeded (#221).
  "role.seed.developer.name": "Developer",
  "role.seed.developer.description":
    "The install/owner tier: everything, including the root settings a super-admin cannot reach.",
  "role.seed.super_admin.name": "Super admin",
  "role.seed.super_admin.description":
    "Every administrative capability except the developer-only tier.",
  "role.seed.editor.name": "Editor",
  "role.seed.editor.description": "Content, media, forms, menus, taxonomy and specs.",
  "role.seed.fulfillment.name": "Fulfillment",
  "role.seed.fulfillment.description": "Orders, the order desk, shipping and coupons.",
  "role.seed.support.name": "Support",
  "role.seed.support.description": "Leads, newsletter, user cases and community moderation.",
  "role.seed.support_agent.name": "Support agent",
  "role.seed.support_agent.description":
    "Works the helpdesk queues of their departments, and what is assigned to them.",
  "role.seed.support_lead.name": "Support lead",
  "role.seed.support_lead.description":
    "Everything an agent does, over the whole organisation's helpdesk, with assignment, moderation and reports.",
};
