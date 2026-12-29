import { describe, expect, it } from "vitest";
import { MODULES } from "../../../src/modules/index.js";
import { CHANNEL_KIND_FEATURE } from "../../../src/services/notifications/channels/kinds.js";
import { everyNotificationEvent } from "../../../src/services/notifications/events/registry.js";
import { gatesIn, sourceGates, stringConstants, type FeatureGate } from "./feature-gates.js";
import { composeFirstParty } from "../../helpers/composition.js";

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Every optional feature is read by something (M72 T72.9).
 *
 * `two_factor`, `sms_notifications` and `web_push_notifications` were
 * declared, shown on the panel, and read by nothing: an operator switched one
 * off and every surface it names went on answering. Nothing noticed, because
 * nothing asked the question. This asks it of every optional feature every
 * first-party unit declares: switching it off changes something, through a
 * route group, a schedule, an event, a channel kind, or a gate in the source.
 */

type Source = { feature: string; where: string };

/** What the manifests and registries say each feature gates, read as data. */
function declaredGates(): Source[] {
  return [
    ...MODULES.units.flatMap((unit) =>
      unit.routes.flatMap((group) =>
        group.feature
          ? [{ feature: group.feature, where: `${unit.id} route ${group.prefix}` }]
          : [],
      ),
    ),
    ...MODULES.units.flatMap((unit) =>
      unit.schedules.flatMap((schedule) =>
        schedule.feature ? [{ feature: schedule.feature, where: `schedule ${schedule.key}` }] : [],
      ),
    ),
    ...everyNotificationEvent().flatMap((event) =>
      typeof event.feature === "string"
        ? [{ feature: event.feature, where: `event ${event.key}` }]
        : [],
    ),
    ...Object.entries(CHANNEL_KIND_FEATURE).flatMap(([kind, feature]) =>
      feature ? [{ feature, where: `channel kind ${kind}` }] : [],
    ),
  ];
}

const optional = MODULES.units.flatMap((unit) =>
  unit.features.filter((feature) => !feature.core).map((feature) => feature.key),
);

/** The optional features nothing reads. */
const unread = (features: readonly string[], gates: readonly Source[]) => {
  const read = new Set(gates.map((gate) => gate.feature));
  return features.filter((feature) => !read.has(feature));
};

describe("every optional feature is read by something (M72 T72.9)", () => {
  const gates: Source[] = [...declaredGates(), ...sourceGates()];

  it("is asked of every optional feature, not a sample", () => {
    // The population is the features the units declare, read from them.
    expect(optional.length).toBeGreaterThan(20);
    expect(optional).toEqual(expect.arrayContaining(["two_factor", "catalog", "reviews"]));
  });

  it("finds nothing that no gate reads", () => {
    const offenders = unread(optional, gates);
    expect(
      offenders,
      "these features can be switched off and nothing reads the switch. Gate their route group " +
        "(`feature` on the manifest), a route (`requireFeature`), a schedule, an event, or the " +
        "service that does their work (`isFeatureEnabled`):\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("names where each feature no route group gates is enforced", () => {
    // Each is enforced below a route group, which a reading of the manifests
    // alone cannot see; these are the sites, so moving one is a decision.
    const where = (feature: string) =>
      gates
        .filter((gate) => gate.feature === feature)
        .map((gate) => gate.where.replace(/:\d+$/, ""))
        .filter((site, index, all) => all.indexOf(site) === index)
        .sort();
    // The enrolment routes, and the policy an account is shown.
    expect(where("two_factor")).toEqual([
      "src/routes/auth/me-security.routes.ts",
      "src/services/security/two-factor-policy.ts",
    ]);
    expect(where("web_push_notifications")).toEqual([
      "channel kind push",
      "src/routes/account/inbox.routes.ts",
      // The public key a browser subscribes with is null while it is off (F-241).
      "src/services/config/config.service.ts",
    ]);
    expect(where("sms_notifications")).toEqual(["channel kind sms"]);
    expect(where("scheduled_exports")).toEqual(["src/services/export/schedule.service.ts"]);
    expect(where("content_automation")).toEqual([
      "src/services/automation/invoke.ts",
      // The start of a translation run asks it before anything is written (F-333).
      "src/services/automation/start-guard.ts",
    ]);
    expect(where("image_description")).toEqual(["src/services/assist/assist.service.ts"]);
    // …and the attachment upload, which either of the two keeps open (F-085).
    // The `popular` sort counts ratings only while reviews are on (#65).
    expect(where("reviews")).toEqual([
      "src/routes/ugc/ugc-content.routes.ts",
      "src/services/catalog/product-ranking.service.ts",
      "src/services/ugc/ugc-attachment.service.ts",
    ]);
    expect(where("comments")).toEqual([
      "src/routes/ugc/ugc-content.routes.ts",
      "src/services/ugc/ugc-attachment.service.ts",
    ]);
  });

  it("reports a feature nothing reads (the positive control)", () => {
    expect(unread([...optional, "probe_unread"], gates)).toEqual(["probe_unread"]);
    // And a gate resolved through a constant is what keeps scheduled exports
    // off the list: without its file, it is reported.
    const withoutExports = gates.filter(
      (gate) => !gate.where.startsWith("src/services/export/schedule.service.ts"),
    );
    expect(unread(optional, withoutExports)).toEqual(["scheduled_exports"]);
  });
});

describe("the scanner reads a gate in every shape one is written", () => {
  const scan = (text: string): string[] =>
    gatesIn("src/probe.ts", text, stringConstants(new Map([["src/probe.ts", text]]))).map(
      (gate: FeatureGate) => `${gate.call}:${gate.feature}`,
    );

  it("finds a literal, a constant, a method and a route hook", () => {
    expect(
      scan(`
        const K = "d";
        if (await isFeatureEnabled("a")) {}
        fastify.post("/x", { onRequest: requireFeature("b") }, handler);
        await fastify.register(featureGated("c", routes));
        await assertFeatureEnabled(K);
        await flags.isFeatureEnabled("e");
      `),
    ).toEqual([
      "isFeatureEnabled:a",
      "requireFeature:b",
      "featureGated:c",
      "assertFeatureEnabled:d",
      "isFeatureEnabled:e",
    ]);
  });

  it("leaves a comment, a string, a variable and an ambiguous constant alone", () => {
    expect(
      scan(`
        // await isFeatureEnabled("f");
        const text = 'isFeatureEnabled("g")';
        await isFeatureEnabled(feature);
        await isFeatureEnabled(def.feature);
        const DUP = "h";
        function other() { const DUP = "i"; return isFeatureEnabled(DUP); }
        otherCall("j");
      `),
    ).toEqual([]);
  });
});
