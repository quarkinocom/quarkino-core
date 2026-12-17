import type { PrismaClient } from "../../generated/prisma/client.js";
import { secretSettingKeys } from "../settings/secret-settings.js";

/**
 * Take the values out of the history rows of secret settings (F-038).
 *
 * The capture withholds a secret's value from now on (`withheldFor`), but the
 * rows written before that hold it: as typed, for a key saved before values
 * were encrypted, and as an envelope after. Each such row becomes what the
 * capture writes today: the field changed, no values.
 *
 * Run by every upgrade, beside the secrets themselves. Idempotent: a second
 * run finds nothing, because a scrubbed row no longer has values recorded. A
 * row-writing migration would be the wrong tool, for the reasons the price
 * history backfill gives: it would freeze today's list of secret keys, and a
 * key marked secret later would never be scrubbed.
 *
 * @returns how many recorded fields were scrubbed.
 */
export async function scrubSecretSettingHistory(client: PrismaClient): Promise<number> {
  const keys = secretSettingKeys();
  const { count } = await client.changeField.updateMany({
    where: {
      field: "value",
      valuesRecorded: true,
      record: { targetType: "setting", targetId: { in: keys } },
    },
    data: { oldValue: null, newValue: null, valuesRecorded: false, truncated: false },
  });
  return count;
}
