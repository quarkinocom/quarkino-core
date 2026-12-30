import { resolveMessage } from "../../../i18n/message-catalog.js";
import { getDefaultLocale } from "../../i18n/locale-settings.js";

/**
 * What a claim's state or its reason is called in a message: the shipped name in
 * the claim's language, else in the instance's; a name the shop wrote, as it is.
 */
export async function claimWord(
  named: { name: string; nameKey: string | null },
  locale?: string | null,
): Promise<string> {
  if (!named.nameKey) return named.name;
  return resolveMessage(named.nameKey, locale ?? (await getDefaultLocale()), {
    fallback: named.name,
  });
}
