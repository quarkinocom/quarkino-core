import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  composeRegistry,
  compositionCalls,
  type SlotSpec,
} from "../../src/modules/compose-registry.js";
import { composeUnits, SLOT_SPECS } from "../../src/modules/composition.js";
import { SLOT_CATALOGUE, type SlotName } from "../../src/modules/contributions.js";
import {
  definePreference,
  type PreferenceDefinition,
} from "../../src/services/account/preferences/define.js";
import { notificationPreferences } from "../../src/services/account/preferences/notification.preferences.js";
import { preferenceDefinitions } from "../../src/services/account/preferences/registry.js";
import { renderExtensionPoints } from "../../scripts/extension-points/render.js";
import { asUser } from "../helpers/actors.js";
import { resetDatabase } from "../helpers/db.js";

/**
 * The contribution protocol (M72 T72.1): how every open extension point turns
 * the kernel's and the enabled modules' entries into one frozen registry.
 *
 * The first half drives `composeRegistry` with units written here, so each
 * rule is tested on its own. The second holds the real slots to the manifests,
 * and the real app to what its modules contribute.
 */

const preference = (key: string): PreferenceDefinition =>
  definePreference({ key, type: "boolean", default: true, labelKey: `test.${key}` });

const spec: SlotSpec<PreferenceDefinition> = {
  slot: "preferences",
  keyOf: (entry) => entry.key,
  validate: (entry) => definePreference(entry),
};

const unit = (id: string, preferences: readonly PreferenceDefinition[]) => ({
  id,
  contributes: { preferences },
});

describe("composeRegistry (T72.1)", () => {
  it("holds the kernel's entries, then each module's, in the order given, frozen (AC1)", () => {
    const composed = composeRegistry(spec, [
      unit("kernel", [preference("kernel.one"), preference("kernel.two")]),
      unit("alpha", [preference("alpha.one")]),
      unit("beta", [preference("beta.one")]),
    ]);
    expect(composed.map(({ owner, entry }) => `${owner}:${entry.key}`)).toEqual([
      "kernel:kernel.one",
      "kernel:kernel.two",
      "alpha:alpha.one",
      "beta:beta.one",
    ]);
    expect(Object.isFrozen(composed)).toBe(true);
    expect(() => (composed as unknown as unknown[]).push(null)).toThrow(TypeError);
  });

  it("refuses an entry its registry's define* would refuse, naming the unit, the slot and the key (AC2)", () => {
    const handmade = { key: "Not A Key", type: "boolean", default: true, labelKey: "x" } as const;
    expect(() => composeRegistry(spec, [unit("alpha", [handmade])])).toThrow(
      /"alpha" contributes "Not A Key" to preferences, which its registry refuses: .*dotted snake_case/,
    );
  });

  it("refuses one key from two owners, naming both, whichever they are (AC3)", () => {
    const shared = () => preference("shared.key");
    expect(() =>
      composeRegistry(spec, [unit("kernel", [shared()]), unit("alpha", [shared()])]),
    ).toThrow('"shared.key" is contributed to preferences twice: by "kernel" and by "alpha".');
    expect(() =>
      composeRegistry(spec, [unit("alpha", [shared()]), unit("beta", [shared()])]),
    ).toThrow('"shared.key" is contributed to preferences twice: by "alpha" and by "beta".');
  });

  it("composes a unit with nothing to contribute as nothing", () => {
    expect(composeRegistry(spec, [{ id: "kernel", contributes: {} }])).toEqual([]);
  });
});

describe("the open slots and the manifests", () => {
  it("catalogues exactly the slots it composes, and M71's two", () => {
    const open = SLOT_CATALOGUE.filter((slot) => slot.status === "open").map((slot) => slot.slot);
    expect(open.sort()).toEqual(
      [...(Object.keys(SLOT_SPECS) as SlotName[]), "referenceData"].sort(),
    );
  });

  it("composes, with every module, the same preferences the registry falls back to", () => {
    const composed = composeUnits(MODULES.units).slot<PreferenceDefinition>("preferences");
    // By identity: the manifests list the definitions themselves.
    expect(new Set(composed.entries)).toEqual(new Set(notificationPreferences));
    expect(composed.owned.map(({ owner, entry }) => `${owner}:${entry.key}`)).toEqual([
      "commerce:notifications.order_updates",
      "engagement:notifications.community_replies",
    ]);
  });

  it("leaves a disabled module's entries out (AC4)", () => {
    // Each with the units it knows beside it, as an entry point composes (M76 D76.4).
    const content = selectModules(["content"]);
    expect(composeUnits(content.units, content.known).slot("preferences").entries).toEqual([]);
    const shop = selectModules(["content", "commerce"]);
    expect(
      composeUnits(shop.units, shop.known)
        .slot<PreferenceDefinition>("preferences")
        .entries.map((entry) => entry.key),
    ).toEqual(["notifications.order_updates"]);
  });

  it("catalogues every slot on the page, and each open slot's entries with their owners (AC5)", () => {
    const page = renderExtensionPoints(MODULES.units);
    for (const slot of SLOT_CATALOGUE) expect(page).toContain(`| \`${slot.slot}\` |`);
    expect(page).toMatch(/\| `notifications\.order_updates` +\| commerce +\|/);
    expect(page).toMatch(/\| `notifications\.community_replies` +\| engagement +\|/);
  });

  it("falls back to every entry where nothing is composed", () => {
    expect(preferenceDefinitions().map((entry) => entry.key)).toEqual(
      notificationPreferences.map((entry) => entry.key),
    );
  });
});

describe("an app answers from its own composition", () => {
  let app: FastifyInstance;
  let before: number;

  beforeAll(async () => {
    before = compositionCalls().get("preferences") ?? 0;
    app = await buildApp({ modules: ["content"] });
    await app.ready();
  });
  afterAll(async () => app?.close());
  beforeEach(async () => {
    await resetDatabase();
  });

  it("lists no preference of a module it does not run (AC4)", async () => {
    const user = await asUser(app);
    const res = await app.inject({
      method: "GET",
      url: "/me/preferences",
      headers: { cookie: user.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toContain("notifications.order_updates");
  });

  it("composed each slot once, at boot, however many requests read it (AC6)", async () => {
    const user = await asUser(app);
    for (let i = 0; i < 3; i += 1) {
      await app.inject({ method: "GET", url: "/me/preferences", headers: { cookie: user.cookie } });
    }
    // Once for what it runs, and once for every unit it knows (M76 D76.4).
    expect(compositionCalls().get("preferences")).toBe(before + 2);
  });
});
