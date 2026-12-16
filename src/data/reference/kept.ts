import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import type { CompositionUnit } from "../../modules/types.js";

/**
 * What the database keeps for the modules an instance does not run (M72
 * T72.3).
 *
 * The rule: a key stored in data that belongs to a disabled module is kept,
 * never deleted. The module's routes and workers are gone, reads that meet the
 * key degrade to "unavailable", and re-enabling the module finds everything
 * where it was. Kept is not the same as seen, so every install and upgrade
 * says what is being kept, per module, and the operator is never surprised by
 * data the panel does not show.
 *
 * Read from each disabled module's own contributions, so nothing here needs
 * the module to run.
 */

export interface KeptForModule {
  module: string;
  /** One line per kind of stored key, with how many rows hold one. */
  kept: Array<{ what: string; count: number }>;
}

const keysOf = (entries: readonly { key: string }[] | undefined) =>
  (entries ?? []).map((entry) => entry.key);

async function transitionsNaming(
  client: PrismaClient,
  table: "order_transitions" | "claim_transitions",
  effects: readonly string[],
): Promise<number> {
  if (effects.length === 0) return 0;
  // A reference is `<key>` or `<key>:<arg>`: match on the key part of any of
  // the four lists.
  const [row] = await client.$queryRaw<[{ count: bigint }]>`
    SELECT count(*)::bigint AS count FROM ${Prisma.raw(`"${table}"`)} t
    WHERE EXISTS (
      SELECT 1 FROM unnest(t.guard_keys || t.pre_effect_keys || t.effect_keys || t.post_effect_keys) AS ref
      WHERE split_part(ref, ':', 1) = ANY(${effects as string[]})
    )`;
  return Number(row.count);
}

export async function keptForDisabledModules(
  client: PrismaClient,
  disabled: readonly Pick<CompositionUnit, "id" | "contributes">[],
): Promise<KeptForModule[]> {
  const out: KeptForModule[] = [];
  for (const unit of disabled) {
    const events = keysOf(unit.contributes.notificationEvents);
    const scanners = keysOf(unit.contributes.reminderScanners);
    const preferences = keysOf(unit.contributes.preferences);
    const fieldTypes = keysOf(unit.contributes.fieldTypes);
    const orderEffects = keysOf(unit.contributes.orderEffects);
    const claimEffects = keysOf(unit.contributes.claimEffects);
    const capabilities = keysOf(unit.contributes.capabilities);

    const answered = await Promise.all(
      preferences.map(
        (key) => client.$queryRaw<[{ count: bigint }]>`
          SELECT count(*)::bigint AS count FROM users WHERE jsonb_exists(preferences, ${key})`,
      ),
    );
    const counts: Array<{ what: string; count: number }> = [
      {
        what: "notification events, with their routes and templates",
        count: events.length
          ? await client.notificationEvent.count({ where: { key: { in: events } } })
          : 0,
      },
      {
        what: "reminders",
        count: scanners.length
          ? await client.notificationReminder.count({ where: { trigger: { in: scanners } } })
          : 0,
      },
      {
        what: "people's answers to its preferences",
        count: answered.reduce((sum, [row]) => sum + Number(row.count), 0),
      },
      {
        what: "profile fields of its field types",
        count: fieldTypes.length
          ? await client.profileFieldDefinition.count({ where: { type: { in: fieldTypes } } })
          : 0,
      },
      {
        what: "order transitions naming its effects",
        count: await transitionsNaming(client, "order_transitions", orderEffects),
      },
      {
        what: "claim transitions naming its effects",
        count: await transitionsNaming(client, "claim_transitions", claimEffects),
      },
      {
        // System roles' and custom roles' alike (M72 T72.5): not listed in the
        // role editor, not dropped by an edit, and back in force with the module.
        what: "role grants of its capabilities",
        count: capabilities.length
          ? await client.roleCapability.count({ where: { capability: { in: capabilities } } })
          : 0,
      },
    ];
    const kept = counts.filter((entry) => entry.count > 0);
    if (kept.length > 0) out.push({ module: unit.id, kept });
  }
  return out;
}
