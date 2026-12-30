import type { MessageTerm, PhraseTerm } from "../../utils/app-error.js";

/**
 * How a refusal names one setting of a coupon or a shipping rule (#362): by the
 * label its form shows, not by the key its config stores.
 *
 * `labels` is the prefix of the rule's labels (`shipping.rule_field.flat`), and
 * `path` the place inside the config as the checks write it
 * (`tiers[1].amountMinor`): the label is at the path without its positions, and
 * a position is said as a row, counted from one.
 */
export function settingTerm(labels: string, path: string): PhraseTerm {
  const label = (at: string) => `${labels}.${at.replace(/\[\d+\]/g, "")}`;
  const row = /^(.*)\[(\d+)\](?:\.(.+))?$/.exec(path);
  if (!row) return { key: "validation.setting_named", terms: { name: label(path) } };
  const [, list, position, inner] = row;
  const at = { params: { row: Number(position) + 1 } };
  return inner === undefined
    ? { key: "validation.setting_row", ...at, terms: { list: label(list!) } }
    : { key: "validation.setting_in_row", ...at, terms: { list: label(list!), name: label(path) } };
}

/** A key the rule does not have, as it was sent: there is no label for it. */
export const unknownSettingTerm = (name: string): MessageTerm => ({
  key: "validation.setting_named",
  params: { name },
});
