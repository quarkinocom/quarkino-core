import type {
  GenerateInput,
  GenerateResult,
  GenerationProvider,
  ProviderContext,
} from "./types.js";

/**
 * A generation provider that generates nothing, visibly (M45 T45.3a).
 *
 * The second implementation the port needs (D45.4), and the way an instance can
 * exercise the whole assist path — the permission, the input construction, the
 * suggestion, the acceptance, the marking — before a vendor is named.
 *
 * Its output says what it is. A provider that echoed a plausible sentence would
 * put text in front of an editor that reads like a suggestion, and the whole
 * point of a suggestion is that somebody decides whether to keep it.
 */
export const echoGenerationProvider: GenerationProvider = {
  key: "echo",
  label: "Echo (development — describes the request instead of answering it)",
  labelKey: "automation.adapter.echo",
  credentialFields: [],
  settingFields: [],
  // It answers from this process: nothing is sent and nobody charges for it.
  metered: false,

  generate(input: GenerateInput, _context: ProviderContext): Promise<GenerateResult> {
    const fields = Object.keys(input.input).sort().join(", ");
    return Promise.resolve({
      suggestions: [`[no provider configured] ${input.actionKey} would have been given: ${fields}`],
      usage: {
        units: Object.values(input.input).reduce((sum, value) => sum + value.length, 0),
        unitKind: "characters",
      },
    });
  },
};
