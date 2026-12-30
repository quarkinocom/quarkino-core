import { assertConfigFieldShape } from "../../notifications/providers/define.js";
import type {
  AutomationAdapter,
  GenerationProvider,
  TranslationProvider,
  VisionProvider,
} from "./types.js";

/**
 * An automation provider, held to its port before a configuration can name it
 * (M72 T72.4). Three ports, one per purpose, for the reason each has its own
 * registry: a provider that can translate is not thereby one that can generate
 * or see an image.
 */

const KEY = /^[a-z][a-z0-9_]*$/;

function assertCommon(kind: string, provider: AutomationAdapter, method: string): void {
  const name = `${kind} provider "${String(provider.key)}"`;
  if (typeof provider.key !== "string" || !KEY.test(provider.key)) {
    throw new Error(`${name}: its key must be lower snake_case.`);
  }
  if (typeof provider.label !== "string" || !provider.label.trim()) {
    throw new Error(`${name} needs a label: it is what an operator picks it by.`);
  }
  if (
    !Array.isArray(provider.credentialFields) ||
    provider.credentialFields.some((field) => typeof field !== "string")
  ) {
    throw new Error(`${name} declares its credential fields as something other than names.`);
  }
  const seen = new Set<string>();
  for (const field of provider.settingFields ?? []) {
    if (seen.has(field.name))
      throw new Error(`${name} declares the setting "${field.name}" twice.`);
    seen.add(field.name);
    assertConfigFieldShape(name, field, provider.settingFields ?? []);
  }
  if (typeof (provider as unknown as Record<string, unknown>)[method] !== "function") {
    throw new Error(`${name} does not implement \`${method}\`.`);
  }
}

export function defineTranslationProvider(provider: TranslationProvider): TranslationProvider {
  assertCommon("Translation", provider, "translate");
  if (provider.supportsGlossary !== undefined && typeof provider.supportsGlossary !== "boolean") {
    throw new Error(
      `Translation provider "${provider.key}" declares \`supportsGlossary\` as a ` +
        `${typeof provider.supportsGlossary}, not a boolean.`,
    );
  }
  return provider;
}

export function defineGenerationProvider(provider: GenerationProvider): GenerationProvider {
  assertCommon("Generation", provider, "generate");
  return provider;
}

export function defineVisionProvider(provider: VisionProvider): VisionProvider {
  assertCommon("Vision", provider, "describeImage");
  return provider;
}
