import { notify } from "../../notifications/notify.js";
import { isSaleRulesChangedAlertEnabled } from "../../settings/notification-settings.js";
import { logger } from "../../../lib/logger.js";
import type { SaleRuleChange } from "./admin.service.js";

/**
 * Ops alert when a sale-rule panel changes (M29 T29.18c). Strictly opt-in
 * (default off) and, when on, fired once per changed PANEL and deduped
 * `type:panel:minute` — a burst of edits inside a minute collapses to one email,
 * so tuning a shop never storms the inbox (AC3/AC4).
 *
 * Fire-and-forget: `notify` never throws into the save path. The payload names
 * WHO changed WHICH panel on WHICH type and lists the changed field KEYS only —
 * never a from/to value, so no rule blob or secret can leak (AC11).
 */
export async function notifySaleRulesChanged(input: {
  typeKey: string;
  actor: string;
  changes: SaleRuleChange[];
  at?: Date;
}): Promise<void> {
  try {
    if (input.changes.length === 0) return;
    if (!(await isSaleRulesChangedAlertEnabled())) return;

    const at = input.at ?? new Date();
    const minute = at.toISOString().slice(0, 16); // YYYY-MM-DDTHH:MM

    // Group the changed keys by the panel that owns them.
    const byPanel = new Map<string, string[]>();
    for (const change of input.changes) {
      (byPanel.get(change.panel) ?? byPanel.set(change.panel, []).get(change.panel)!).push(
        change.key,
      );
    }

    for (const [panel, keys] of byPanel) {
      await notify(
        "commerce.sale_rules.changed",
        {
          type: input.typeKey,
          panel,
          changedKeys: keys.join(", "),
          actor: input.actor,
        },
        { dedupeKey: `sale-rules-changed:${input.typeKey}:${panel}:${minute}` },
      );
    }
  } catch (err) {
    logger.error({ err }, "sale-rules-changed alert failed");
  }
}
