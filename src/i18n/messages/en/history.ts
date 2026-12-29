/**
 * English catalog — change history, timelines, remarks and labels (M37).
 *
 * One domain file for the whole milestone rather than four, which is what the
 * parallel-milestone protocol asks for: two sessions each adding a whole file
 * cannot conflict, and two sessions editing one shared file always can. The
 * key PREFIXES still follow the noun they belong to (`history.`, `timeline.`,
 * `remark.`, `label.`) — the file is the milestone's, the keys are the domain's.
 *
 * ## Why the field labels are here
 *
 * A change record stores a COLUMN name — `stateKey`, `totalCents` — and an
 * operator reading "who changed this" should see "Order status" and "Total".
 * M35's field-metadata contract is the codebase's answer for authored field
 * DEFINITIONS on five surfaces (content types, forms, specs, settings, profile
 * fields); it does not describe table columns, and inventing definitions for
 * them purely to acquire a label would be the second label source this is
 * supposed to avoid. So a column's label resolves through the mechanism every
 * other user-facing string in this codebase already uses — this catalog — under
 * a deterministic `history.field.<targetType>.<column>` key, and a column with
 * no entry falls back to its own name rather than to blank.
 */
export const enHistory: Readonly<Record<string, string>> = {
  // --- the read surface -----------------------------------------------------
  "history.target_not_tracked": "“{targetType}” does not keep a change history.",
  "history.target_not_found": "That record does not exist.",
  "history.not_restorable": "Records of type “{targetType}” cannot be restored.",
  "history.values_not_recorded":
    "That field is recorded as changed without its values, so there is nothing to restore.",
  "history.value_truncated":
    "That value was recorded cut short, so restoring it would store half of it.",
  "history.creation_not_restorable":
    "That change created the record; there is no earlier value to restore.",
  "history.value_no_longer_valid":
    "The recorded value does not fit the setting's rules as they are now.",
  "history.restore_belongs_to_the_instance":
    "Restoring a setting changes the instance's own value; it is done outside an organisation.",
  "history.field_values_not_recorded": "The field “{field}” cannot be searched by value.",
  "history.batch_not_found": "That change does not exist.",
  "history.field_not_in_batch": "“{field}” did not change in that batch.",
  "history.nothing_to_restore": "Nothing in that change can be restored.",

  // --- field labels ---------------------------------------------------------
  //
  // `history.field.<targetType>.<column>`. A column absent here renders as its
  // own name, which is ugly and honest — never blank.
  "history.field.user.email": "Email address",
  "history.field.user.pendingEmail": "Pending email address",
  "history.field.user.firstName": "First name",
  "history.field.user.lastName": "Last name",
  "history.field.user.phone": "Phone number",
  "history.field.user.username": "Username",
  "history.field.user.panelLocale": "Panel language",
  "history.field.user.marketingConsent": "Marketing consent",
  "history.field.user.locale": "Site language",
  "history.field.user.status": "Account status",
  "history.field.user.role": "Account role",

  "history.field.order.stateKey": "Order status",
  "history.field.order.paymentStatus": "Payment status",
  "history.field.order.totalCents": "Total",
  "history.field.order.subtotalCents": "Subtotal",
  "history.field.order.discountCents": "Discount",
  "history.field.order.shippingCents": "Shipping",
  "history.field.order.vatCents": "VAT",
  "history.field.order.couponCode": "Coupon",
  "history.field.order.currency": "Currency",
  "history.field.order.deliveryType": "Delivery type",
  "history.field.order.shippingMethodTitle": "Shipping method",
  "history.field.order.shippingCourier": "Courier",
  "history.field.order.shipTo": "Delivery address",
  "history.field.order.deliveryRequest": "Delivery request",
  "history.field.order.email": "Order email address",
  "history.field.order.phone": "Order phone number",

  "history.field.entry.title": "Title",
  "history.field.entry.slug": "Slug",
  "history.field.entry.status": "Status",
  "history.field.entry.locale": "Language",
  "history.field.entry.publishedAt": "Published at",
  "history.field.entry.scheduledPublishAt": "Scheduled to publish",
  "history.field.entry.scheduledUnpublishAt": "Scheduled to unpublish",
  "history.field.entry.sortOrder": "Sort order",
  "history.field.entry.authorId": "Author",
  "history.field.entry.deletedAt": "Moved to trash",

  "history.field.role_assignment.roleId": "Role",
  "history.field.role_assignment.userId": "Account",
  "history.field.role_assignment.expiresAt": "Grant expires",

  "history.field.role_capability.roleId": "Role",
  "history.field.role_capability.capability": "Permission",

  "history.field.address.label": "Label",
  "history.field.address.firstName": "First name",
  "history.field.address.lastName": "Last name",
  "history.field.address.company": "Company",
  "history.field.address.address1": "Address line 1",
  "history.field.address.address2": "Address line 2",
  "history.field.address.city": "City",
  "history.field.address.province": "Province",
  "history.field.address.zip": "Postal code",
  "history.field.address.countryCode": "Country",
  "history.field.address.phone": "Phone",
  "history.field.address.secondPhone": "Second phone",
  "history.field.address.latitude": "Latitude",
  "history.field.address.longitude": "Longitude",
  "history.field.address.userPhoneId": "Contact number",
  "history.field.address.divisionId": "Place",
  "history.field.address.isDefault": "Default address",

  "history.field.setting.value": "Value",
  "history.field.setting.group": "Group",
  "history.field.setting.label": "Label",
  "history.field.setting.isPublic": "Publicly readable",

  // --- timelines (M37 T37.2) ------------------------------------------------
  "timeline.target_not_supported": "No timeline is kept for “{targetType}”.",
  "timeline.target_not_found": "That record does not exist.",
  "timeline.node_not_found": "That timeline entry does not exist.",
  "timeline.kind_not_declared": "“{kind}” is not a declared timeline entry for {targetType}.",
  "timeline.kind_not_confirmable": "“{kind}” is not something that can be confirmed.",
  "timeline.already_confirmed": "That entry has already been confirmed.",
  "timeline.order.fulfilment.packed": "Packed",
  "timeline.order.fulfilment.handed_to_courier": "Handed to the courier",
  "timeline.order.note.recorded": "Note recorded",
  "timeline.case.review.documents_received": "Documents received",
  "timeline.case.note.recorded": "Note recorded",
  "timeline.entry.review.requested": "Review requested",
  "timeline.entry.review.approved": "Review approved",
  "timeline.entry.note.recorded": "Note recorded",

  // --- remarks (M37 T37.3) --------------------------------------------------
  "remark.target_not_supported": "Remarks are not kept on “{targetType}”.",
  "remark.target_not_found": "That record does not exist.",
  "remark.not_found": "That remark does not exist.",
  "remark.parent_not_found": "The remark being replied to does not exist on this record.",
  "remark.not_yours": "Only the author may change or remove a remark.",

  // --- labels (M37 T37.4) ---------------------------------------------------
  "label.not_yours_to_use":
    "The label “{key}” is restricted to particular operators, and you are not one of them.",
  "label.unknown_operator": "One of those accounts is not an administrator.",
  "label.operators_instance_only":
    "Who may use a label is decided for the whole instance. Act in the instance's own organisation to see or change it.",
  "label.not_found": "That label does not exist.",
  "label.owner_not_found": "That record does not exist.",
  "label.parent_not_found": "The parent label does not exist.",
  "label.key_exists": "A label with the key “{key}” already exists.",
  "label.key_must_be_snake_case": "A label key must be lower snake case.",
  "label.unknown_owner_type": "That is not a record type labels can be applied to.",
  "label.not_applicable": "This label is not declared for that record type.",
  "label.not_applicable_to": "The label “{key}” cannot be applied to {ownerType}.",
  "label.too_deep": "Labels may be nested at most {max} levels deep.",
  "label.bulk_requires_label": "A bulk label action needs a `label` parameter.",
};
