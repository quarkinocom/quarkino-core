import type { GenerationProvider, TranslationProvider, VisionProvider } from "./types.js";

/**
 * An automation provider, held to its port before a configuration can name it
 * (M72 T72.4). Three ports, one per purpose, for the reason each has its own
 * registry: a provider that can translate is not thereby one that can generate
 * or see an image.
 */

const KEY = /^[a-z][a-z0-9_]*$/;

interface Common {
  key: string;
  label: string;
  credentialFields: readonly string[];
}

function assertCommon(kind: string, provider: Common, method: string): void {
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
