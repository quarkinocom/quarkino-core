import type {
  ProviderContext,
  TranslateBatchInput,
  TranslateBatchResult,
  TranslationProvider,
} from "./types.js";

/**
 * A provider that translates nothing, visibly (M45 T45.2a).
 *
 * It exists for two reasons, and neither is "to pretend".
 *
 * **The second implementation.** D45.4 requires the port to be satisfied twice —
 * an interface nobody has ever had to implement more than once is an interface
 * shaped around its single implementation. This one is the cheapest honest
 * second, and `T45.2a AC6` (a second provider selectable with no change to the
 * calling code) is asserted against it rather than against a mock.
 *
 * **Bringing an instance up before a vendor is named.** D45.4's open item is
 * the domestic provider's details. Until they arrive an operator can still
 * exercise the whole path — the job, the drafts, the coverage, the review — and
 * see exactly which fields a machine touched.
 *
 * ## Why the output is deliberately ugly
 *
 * It returns `[fa] <the source text>`, not the source text. A provider that
 * returned the source unchanged would put text into a sister that LOOKS like a
 * translation to anybody skimming, and D45.1's human review is a person reading
 * quickly. The tag makes untranslated output unmistakable at a glance, so this
 * provider cannot be shipped by accident.
 */
export const echoTranslationProvider: TranslationProvider = {
  key: "echo",
  label: "Echo (development — marks text instead of translating it)",
  labelKey: "automation.adapter.echo",
  credentialFields: [],
  settingFields: [],
  // It answers from this process: nothing is sent and nobody charges for it.
  metered: false,

  translate(input: TranslateBatchInput, _context: ProviderContext): Promise<TranslateBatchResult> {
    return Promise.resolve({
      items: input.items.map((item) => ({
        key: item.key,
        text: `[${input.targetLocale}] ${item.text}`,
      })),
      usage: {
        units: input.items.reduce((sum, item) => sum + item.text.length, 0),
        unitKind: "characters",
      },
    });
  },
};
