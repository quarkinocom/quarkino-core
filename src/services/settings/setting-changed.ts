import type { Prisma } from "../../generated/prisma/client.js";
import { SETTING_CHANGED } from "../../modules/kernel/public/events.js";
import { emit } from "../events/emit.js";
import { isPubliclyReadable } from "./public-settings.js";
import { settingSpecs } from "./setting-specs.js";

/**
 * `kernel.setting.changed`, in the transaction of the write: a storefront that
 * renders the instance's public settings (its name, its contact, its hours)
 * rebuilds exactly when one of them moved.
 *
 * 🔒 Only a publicly readable key states it, and never its value: what a
 * receiver is told is no more than an anonymous caller can read already. A
 * secret, or a setting the storefront cannot read, changes silently.
 */
export async function stateSettingChanged(
  tx: Prisma.TransactionClient,
  key: string,
  /** The organisation whose override moved; absent for the instance's own value. */
  organizationId?: string,
): Promise<void> {
  if (!isPubliclyReadable(key)) return;
  const row = await tx.setting.findUnique({ where: { key }, select: { group: true } });
  // An override of a key the instance never stored answers with its declared group.
  const group = row?.group ?? settingSpecs().find((spec) => spec.key === key)?.group;
  if (!group) return;
  await emit(tx, SETTING_CHANGED, { key, group, ...(organizationId ? { organizationId } : {}) });
}
