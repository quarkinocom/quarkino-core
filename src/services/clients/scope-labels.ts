import { resolveMessage } from "../../i18n/message-catalog.js";
import { clientScopeUnit, type ClientScope } from "./define.js";

/**
 * A client scope's name and description in the reader's language (#221).
 *
 * The shape of the capabilities' names: each is a message of the unit that
 * declares the scope, `<unit>_client_scope.<verb>.label` and `.description`,
 * written with each unit's prefix spelled out so the message reachability
 * census sees the family. The scope's own `label` and `description` are the
 * English, and a unit whose catalogue has no message for one answers it with
 * its key null; the contract test holds every composed scope to both.
 */
const KEY_OF: Readonly<Record<string, (rest: string) => string>> = {
  kernel: (rest) => `kernel_client_scope.${rest}`,
  commerce: (rest) => `commerce_client_scope.${rest}`,
  content: (rest) => `content_client_scope.${rest}`,
  engagement: (rest) => `engagement_client_scope.${rest}`,
  wallet: (rest) => `wallet_client_scope.${rest}`,
  payments: (rest) => `payments_client_scope.${rest}`,
  helpdesk: (rest) => `helpdesk_client_scope.${rest}`,
};

/** The message keys of a scope's name and description. */
export function clientScopeKeys(key: string): { labelKey: string; descriptionKey: string } {
  const unit = clientScopeUnit(key);
  const verb = key.slice(key.indexOf(":") + 1);
  const keyOf = KEY_OF[unit] ?? ((rest: string) => `${unit}_client_scope.${rest}`);
  return { labelKey: keyOf(`${verb}.label`), descriptionKey: keyOf(`${verb}.description`) };
}

/** A scope as an operator reads it: its words in their language, and the keys beside them. */
export function clientScopeInLocale(
  scope: ClientScope,
  locale: string,
): {
  key: string;
  label: string;
  labelKey: string | null;
  description: string;
  descriptionKey: string | null;
} {
  const { labelKey, descriptionKey } = clientScopeKeys(scope.key);
  const has = (key: string) => resolveMessage(key, "en", { fallback: "" }) !== "";
  return {
    key: scope.key,
    label: has(labelKey)
      ? resolveMessage(labelKey, locale, { fallback: scope.label })
      : scope.label,
    labelKey: has(labelKey) ? labelKey : null,
    description: has(descriptionKey)
      ? resolveMessage(descriptionKey, locale, { fallback: scope.description })
      : scope.description,
    descriptionKey: has(descriptionKey) ? descriptionKey : null,
  };
}
