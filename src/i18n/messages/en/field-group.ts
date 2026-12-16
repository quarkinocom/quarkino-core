/**
 * English catalog — the field GROUPS a panel renders as tabs (M58 T58.7, #175).
 *
 * A group is a small closed vocabulary declared in code, like a capability, so
 * its label resolves through the catalogue every other declared vocabulary
 * uses rather than through a second i18n path built for one screen.
 */
export const enFieldGroup: Readonly<Record<string, string>> = {
  "field_group.general": "General",
  "field_group.contact": "Contact",
  "field_group.address": "Address",
  "field_group.billing": "Billing",
  "field_group.preferences": "Preferences",
  "field_group.internal": "Internal",
};
