import { describe, expect, it } from "vitest";
import {
  definePreference,
  type PreferenceDefinition,
} from "../../src/services/account/preferences/define.js";
import {
  buildRegistryForTests,
  preferenceDefinitions,
  silencingPreference,
} from "../../src/services/account/preferences/registry.js";
import { protectionFor } from "../../src/services/account/preferences/silenceable.js";
import {
  NOTIFICATION_GROUPS,
  NOTIFICATION_GROUP_KEYS,
} from "../../src/services/notifications/events/groups.js";
import { everyNotificationEvent } from "../../src/services/notifications/events/registry.js";
import { catalogKeys } from "../../src/i18n/message-catalog.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { selectModules } from "../../src/modules/selection.js";
import { composeFirstParty } from "../helpers/composition.js";

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The preference registry and the one rule it exists to enforce (M34 T34.6a).
 *
 * The task's stated risk is a single sentence — "an opt-out must never suppress
 * a transactional or legal notification" — and it is the kind of rule that is
 * true on the day it is written and false two features later. So it is a
 * function with a test rather than a paragraph in a breakdown.
 */

const definition = (over: Partial<PreferenceDefinition> = {}): PreferenceDefinition =>
  definePreference({
    key: "notifications.example",
    type: "boolean",
    default: true,
    labelKey: "account.preference.order_updates",
    ...over,
  });

describe("what may be switched off is a closed list", () => {
  it("pins the silenceable set — widening it is a diff, not a silence", () => {
    const silenceable = everyNotificationEvent()
      .map((event) => event.key)
      .filter((key) => silencingPreference(key) !== undefined)
      .sort();

    // Every key here is a message a person can stop receiving. Adding one is a
    // product decision with a security edge, and this list is where it has to
    // be argued for rather than noticed later.
    expect(silenceable).toEqual([
      "order.delivered",
      "order.handed_to_courier",
      "order.out_for_delivery",
      "order.shipped",
      "order.state_changed",
      "ugc.approved",
      "ugc.rejected",
      "ugc.replied",
    ]);
  });

  it("leaves the overwhelming majority of events unsilenceable", () => {
    const silenceable = everyNotificationEvent().filter((e) => silencingPreference(e.key)).length;
    // Not a number for its own sake: if a refactor ever made "silenceable" the
    // default, this is what would catch it.
    expect(silenceable).toBeLessThan(everyNotificationEvent().length / 4);
  });

  it("protects the events the owner and the law decided on", () => {
    for (const key of [
      // --- security (D51.1) -------------------------------------------------
      "account.support_access", // the owner's ruling, 2026-08-26
      "account.session_revoked",
      "auth.new_device",
      "auth.2fa_disabled",
      "auth.login.locked", // and admin-audience besides
      // --- money (D51.1) ----------------------------------------------------
      "wallet.credited",
      "membership.charge_failed",
      "claim.finalised", // the refund; the rest of `claim.` is progress
      // --- the message IS the thing (D51.10) --------------------------------
      "newsletter.confirm",
      "content.gated_download",
      "order.download_ready",
      "organization.invitation_sent", // and not the rest of `organization.`
      "account.data_export_ready",
    ]) {
      expect(protectionFor(key), key).not.toBeNull();
      expect(silencingPreference(key), key).toBeUndefined();
    }
  });

  it("lets go of what the owner ruled suppressible (M51 D51.5)", () => {
    // The other half of the same ruling, asserted explicitly rather than left as
    // an absence. Each of these was protected by a PREFIX before M51 and is now
    // suppressible because the owner said so — the order lifecycle by name,
    // having considered order confirmation, shipment and delivery and declined
    // to protect them. A consequence nobody can see in a diff is a consequence
    // nobody reviewed.
    for (const key of [
      "order.confirmation", // considered by the owner and declined
      "order.cancelled",
      "order.withdrawal", // the withdrawal is processed either way
      "case.status_changed",
      "case.document_reviewed",
      "organization.role_changed", // but NOT organization.invitation_sent
      "form.submission_ack",
      "claim.raised", // but NOT claim.finalised
      "privacy.erasure_deferred", // the erasure happens either way
    ]) {
      expect(protectionFor(key), `${key} should be suppressible after D51.5`).toBeNull();
    }
  });

  it("splits two domains a prefix could not have split", () => {
    // The concrete argument for replacing the prefix map rather than trimming
    // it. Both pairs share a dotted prefix and differ in whether a person may
    // switch them off, which no prefix rule can express.
    expect(protectionFor("organization.invitation_sent")).not.toBeNull();
    expect(protectionFor("organization.role_changed")).toBeNull();
    expect(protectionFor("claim.finalised")).not.toBeNull();
    expect(protectionFor("claim.raised")).toBeNull();
  });

  it("protects every admin-audience event without naming one of them", () => {
    const adminEvents = everyNotificationEvent().filter((e) => e.audience.admin);
    expect(adminEvents.length).toBeGreaterThan(5);
    for (const event of adminEvents) {
      // The ops inbox is an organisation's recipient list (#153), not a
      // person's choice. No list is needed to say so.
      expect(protectionFor(event.key), event.key).not.toBeNull();
    }
  });

  it("gives a reason for every mandatory group, and every reason is a sentence", () => {
    // The reason is what a refusal quotes, so it is written for the person who
    // has just been told they may not switch something off. There is no list to
    // iterate here any more — the groups ARE the list (M51 T51.1c).
    const mandatory = NOTIFICATION_GROUP_KEYS.filter((key) => NOTIFICATION_GROUPS[key].mandatory);
    expect(mandatory.length, "the mandatory set must not be empty").toBeGreaterThan(0);
    for (const key of mandatory) {
      const group = NOTIFICATION_GROUPS[key];
      expect(group.mandatory && group.mandatoryReason.length, key).toBeGreaterThan(30);
    }
  });

  it("reads its answer from the groups, with nothing restated (M51 T51.1c)", () => {
    // The property that makes this a projection rather than a second list: for
    // every non-admin event, the protection is EXACTLY the group's own reason.
    // A copy of the text here, or a special case for one event, fails this.
    for (const event of everyNotificationEvent().filter((e) => !e.audience.admin)) {
      const group = NOTIFICATION_GROUPS[event.group];
      expect(protectionFor(event.key), event.key).toBe(
        group.mandatory ? group.mandatoryReason : null,
      );
    }
  });

  it("does not protect the things it is not meant to", () => {
    // A guard that returned a reason for everything would pass every assertion
    // above and make the registry unusable — which is exactly how such a guard
    // gets quietly widened.
    expect(protectionFor("order.shipped")).toBeNull();
    expect(protectionFor("ugc.replied")).toBeNull();
  });
});

describe("the registry refuses a definition that would be silently wrong", () => {
  it("refuses two preferences with one key", () => {
    expect(() => buildRegistryForTests([definition(), definition()])).toThrow(/Duplicate/);
  });

  it("refuses two preferences claiming one event", () => {
    expect(() =>
      buildRegistryForTests([
        definition({ silences: ["order.shipped"] }),
        definition({ key: "notifications.other", silences: ["order.shipped"] }),
      ]),
    ).toThrow(/already silences/);
  });

  it("refuses a silencing preference that defaults to off", () => {
    // Otherwise every account that never opened its settings quietly stops
    // being told its parcel moved.
    expect(() => definition({ default: false, silences: ["order.shipped"] })).toThrow(
      /must default to true/,
    );
  });

  it("refuses a malformed key and an empty silences list", () => {
    expect(() => definition({ key: "NotAKey" })).toThrow(/dotted snake_case/);
    expect(() => definition({ silences: [] })).toThrow(/empty/);
  });

  it("accepts a well-formed one, so the refusals above are the RULES", () => {
    const registry = buildRegistryForTests([definition({ silences: ["order.shipped"] })]);
    expect(registry.get("notifications.example")?.silences).toEqual(["order.shipped"]);
  });
});

/**
 * The two refusals that need the events: checked where a preference is
 * composed with the events it silences, since the registry holds no list of
 * them (M76 D76.4). A module from outside the core contributes the preference.
 */
describe("the composition refuses a preference its events make wrong", () => {
  const composedWith = (silences: string[]) =>
    composeUnits(
      selectModules([
        "content",
        "commerce",
        "engagement",
        defineModule({
          id: "probe",
          label: "Probe",
          description: "A preference to compose.",
          dependsOn: ["commerce"],
          contributes: { preferences: [definition({ silences })] },
        }),
      ]).units,
    );

  it("refuses a switch wired to an event that does not exist", () => {
    expect(() => composedWith(["order.teleported"])).toThrow(
      '"probe" contributes "notifications.example" to preferences, which its registry refuses: ' +
        'it silences "order.teleported", which no unit composed here sends.',
    );
  });

  it("refuses a switch that would silence a protected notification", () => {
    // The failure this whole file exists for. The message quotes the reason, so
    // whoever hits it learns why rather than that they may not.
    expect(() => composedWith(["account.support_access"])).toThrow(
      /may not silence "account.support_access": .*attacker silences first/s,
    );
    // A money event, quoting the money group's reason — so the refusal names the
    // category and not merely the rule.
    expect(() => composedWith(["wallet.credited"])).toThrow(/unexplained debit/);
    // And an event addressed to an organisation's inbox, not to a person.
    const adminEvent = everyNotificationEvent().find((event) => event.audience.admin)!;
    expect(() => composedWith([adminEvent.key])).toThrow(/an inbox an organisation names/);
  });

  it("composes a well-formed one, so the refusals above are the rules", () => {
    // One a person may silence and no core preference silences yet.
    const free = everyNotificationEvent().find(
      (event) => !protectionFor(event.key) && !silencingPreference(event.key),
    )!;
    expect(() => composedWith([free.key])).not.toThrow();
  });
});

describe("every declared preference is describable to a person", () => {
  it("has its label and hint in both catalogs", () => {
    const en = new Set(catalogKeys("en"));
    const fa = new Set(catalogKeys("fa"));
    for (const def of preferenceDefinitions()) {
      for (const key of [def.labelKey, def.descriptionKey].filter(Boolean) as string[]) {
        // A missing key resolves to the key itself, which is how a customer
        // ends up reading `account.preference.order_updates` on their screen.
        expect(en.has(key), `en ${key}`).toBe(true);
        expect(fa.has(key), `fa ${key}`).toBe(true);
      }
    }
  });

  it("registers more than nothing — the assertions above must have a corpus", () => {
    expect(preferenceDefinitions().length).toBeGreaterThan(1);
  });
});
