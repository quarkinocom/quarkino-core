import { describe, expect, it } from "vitest";
import { baseMessage, catalogKeys } from "../../src/i18n/message-catalog.js";
import { runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";

/**
 * No message an operator or a customer can meet speaks to a programmer (#362).
 *
 * The panel shows the core's sentences as they come, so "config.pathPattern
 * must end with …" was what an operator read under a box called "Page address".
 * A message in either language that holds a literal in backticks, a property's
 * name or a constant fails here, unless it is on the list below with its reason.
 *
 * What a placeholder puts into a sentence is not seen here:
 * `test/endpoint/admin/operator-sentences.test.ts` reads those from requests.
 */

/** What only a program or its author writes, and what it is called in a failure. */
const CODE: readonly (readonly [RegExp, string])[] = [
  [/`/, "a backtick"],
  [/\b[a-z]+[a-z0-9]*[A-Z][A-Za-z0-9]*/, "a camelCase name"],
  [/\b[A-Z][A-Z0-9]*_[A-Z0-9_*]*/, "a SNAKE_CAPS name"],
  [/\w\[[^\]]*\]/, "name[...]"],
  [/\b(?:config|params|rules)\.\w/, "a property path"],
];

/** The code in a message, or null. A placeholder stands for its value. */
function codeIn(message: string): string | null {
  const text = message.replace(/\{\{?\w+\}?\}/g, "0");
  const found = CODE.filter(([pattern]) => pattern.test(text)).map(([, name]) => name);
  return found.length > 0 ? found.join(", ") : null;
}

/** Messages only a developer, or whoever runs the server, can meet; and why. */
const MAY_HOLD_CODE: Readonly<Record<string, readonly string[]>> = {
  "names what the reader types, exactly as it is typed: a command, a server variable, a setting's value or a placeholder of an address":
    [
      "storage.not_initialised",
      "storage.migration_unrecorded",
      "notification.smtp_user_empty",
      "notification.smtp_password_empty",
      "upload_policy.storage_target_unknown",
      "division_packs.cli.usage",
      "settings.payment_link_path_invalid",
      "settings.term_path_needs_slug",
      "settings.term_path_unknown_placeholder",
      "config.path_pattern_unknown_placeholder",
      "config.path_pattern_slug_last",
      "kernel_setting.auth_identifiers.label",
      "kernel_setting.auth_methods.label",
      "kernel_setting.auth_otp_identifiers.label",
      "kernel_setting.auth_required_identifiers.label",
      "kernel_setting.two_factor_policy.label",
      "content_setting.search_provider.label",
      "payments_setting.payments_default_provider.label",
      "commerce_setting.inventory_serial_verification_fields.label",
      "chat_bots.channel.dialect",
      "chat_bots.channel.dialect_pattern",
    ],
  "a body the panel builds and never gets wrong: a saved view, a bulk action, a dashboard widget, a version":
    [
      "saved_view.sort_invalid",
      "saved_view.columns_invalid",
      "saved_view.filters_invalid",
      "saved_view.filter_unknown",
      "saved_view.filter_invalid",
      "admin.params_status_must_be_a_status",
      "admin.params_status_must_be_a_valid",
      "admin.params_status_must_be_a_valid_2",
      "dashboard.invalid_config_expected_a_json_object",
      "collection.version_invalid",
    ],
  "a query or a header only an API client writes": [
    "content.breadcrumb_via_term_invalid",
    "content.breadcrumb_via_taxonomy_unknown",
    "content.breadcrumb_via_term_unknown",
    "content.breadcrumb_via_type_invalid",
    "content.breadcrumb_via_type_unknown",
    "content.breadcrumb_via_entry_unknown",
    "content.filter_in_requires_array",
    "content.filter_contains_string",
    "content.filter_operator_needs_scalar",
    "wallet.idempotency_key_mismatch",
  ],
  "a content type's or a field's settings of the wrong JSON type, which no form can send": [
    "config.auto_short_link_not_boolean",
    "config.card_field_invalid_key",
    "config.card_must_be_an_object",
    "config.case_doc_type_not_object",
    "config.case_transition_not_array",
    "config.config_case_awaitscustomerstatuses_must_be_an",
    "config.config_case_guesttracking_must_be_a",
    "config.config_case_label_must_be_a",
    "config.config_case_must_be_an_object",
    "config.config_case_requireddoctypes_must_be_an",
    "config.config_case_terminalstatuses_must_be_an",
    "config.config_case_transitions_must_be_an",
    "config.config_engagement_must_be_an_object",
    "config.config_hierarchy_must_be_an_object",
    "config.config_inheritsfrom_must_be_an_object",
    "config.config_layout_must_be_an_object",
    "config.config_must_be_an_object",
    "config.config_reverserelations_must_be_an_array",
    "config.config_sale_must_be_an_object",
    "config.config_sale_values_must_be_an_object",
    "config.config_ugc_attachmentmime_must_be_an",
    "config.config_ugc_fields_must_be_an",
    "config.config_ugc_must_be_an_object",
    "config.config_ugc_notify_must_be_an",
    "config.config_ugc_rating_must_be_an",
    "config.engagement_flag_not_boolean",
    "config.hierarchy_composed_urls_not_boolean",
    "config.hierarchy_enabled_not_boolean",
    "config.reverse_relation_label_not_string",
    "config.reverse_relation_not_object",
    "config.sale_enabled_not_boolean",
    "config.sale_invalid_key",
    "config.sale_invalid_value",
    "config.ugc_field_invalid_value",
    "config.ugc_field_unknown",
    "config.ugc_flag_not_boolean",
    "config.ugc_moderation_enum",
    "content.field_facet_not_boolean",
    "content.field_variant_not_boolean",
  ],
};
const LISTED = Object.values(MAY_HOLD_CODE).flat();

describe("the catalogue's sentences", () => {
  it("hold no code, in either language, but for the messages on the list", () => {
    runInComposition(firstPartyComposition(), () => {
      const keys = catalogKeys("en");
      expect(keys.length, "no messages: the test proves nothing").toBeGreaterThan(2000);
      const wrong: string[] = [];
      const needed = new Set<string>();
      for (const key of keys) {
        for (const locale of ["en", "fa"]) {
          const code = codeIn(baseMessage(locale, key) ?? "");
          if (code === null) continue;
          if (LISTED.includes(key)) needed.add(key);
          else wrong.push(`${key} (${locale}) holds ${code}`);
        }
      }
      expect(wrong, "say it with the words of the form, or list it with a reason").toEqual([]);
      expect(
        LISTED.filter((key) => !needed.has(key)),
        "no longer needs its place",
      ).toEqual([]);
      expect(new Set(LISTED).size, "a key is listed twice").toBe(LISTED.length);
    });
  });

  it.each([
    ["Pass `force` to proceed.", "a backtick"],
    ["unpublishAt must be after it.", "a camelCase name"],
    ["Configure MEDIA_TARGET_* for it.", "a SNAKE_CAPS name"],
    ["rules[{index}] is wrong.", "name[...]"],
    ["config.card names it twice.", "a property path"],
  ])("codeIn finds it in %j", (message, name) => {
    expect(codeIn(message)).toBe(name);
  });

  it.each(["SMTP and ClamAV", "{fieldKey} is on the card twice.", "WhatsApp (https://a.test)"])(
    "codeIn accepts %j",
    (message) => {
      expect(codeIn(message)).toBeNull();
    },
  );
});
