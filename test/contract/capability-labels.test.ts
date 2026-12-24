import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { capabilityLabel } from "../../src/services/authz/capability-labels.js";
import { listGrantableCapabilities } from "../../src/services/authz/role-admin.service.js";

/**
 * Every capability the core declares has a name (#20 D14, D-012 G): a message
 * in English and in Persian, in the namespace of the unit that declares it.
 */

const PERSIAN = /[\u0600-\u06FF]/;
const inFirstParty = (fn: () => void) => () => runInComposition(firstPartyComposition(), fn);

describe("the capabilities, each by name", () => {
  it(
    "every composed capability has an English and a Persian name",
    inFirstParty(() => {
      const capabilities = listGrantableCapabilities("en").capabilities;
      expect(capabilities.length, "no capabilities composed").toBeGreaterThan(60);
      const wrong = capabilities
        .filter(
          (c) =>
            c.labelKey === null ||
            c.label === c.key ||
            !PERSIAN.test(resolveMessage(c.labelKey, "fa", { fallback: "" })),
        )
        .map((c) => c.key);
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "a capability its unit names nothing for answers its key",
    inFirstParty(() => {
      expect(capabilityLabel("thing:do", "elsewhere", "fa")).toEqual({
        label: "thing:do",
        labelKey: null,
      });
      expect(capabilityLabel("thing:do", "kernel", "fa")).toEqual({
        label: "thing:do",
        labelKey: null,
      });
    }),
  );
});
