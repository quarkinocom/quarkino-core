import { resolveSettingValue } from "../settings/setting-resolution.js";
import { AUTOMATION_SETTINGS_GROUP } from "../automation/settings.js";
import type { AssistActionDefinition } from "./types.js";

/**
 * The instance's voice, as configuration (M45 T45.3e).
 *
 * Output that reads like a generic model is not usable on a brand-led
 * storefront, and the fix is configuration rather than a code change per
 * instance. What is configurable is the VOICE — tone, register, words to
 * prefer, things never to say — and nothing else.
 *
 * ## It is composed AROUND the action's instructions, never over them
 *
 * An operator-editable string that reaches a model is an injection surface,
 * even when the operator is trusted: a pasted value is not always what the
 * paster thought it was. So the action's own instructions come LAST, after the
 * voice, under a line that says the voice is a preference and the instructions
 * are the task. It is bounded in length, and it is stripped of the things a
 * prompt injection needs — line noise pretending to be a new turn, and any
 * attempt to redefine the task.
 *
 * That is a mitigation, not a proof. The real control is that a caller has no
 * way to supply prompt text at all: this reaches the model only because an
 * operator with `settings:manage` wrote it into a setting, and T45.3d audits
 * every invocation either way.
 */

export const VOICE_SETTING_PREFIX = "automation_voice";
export const MAX_VOICE_CHARS = 1_000;

/** The setting key for a locale's voice, or the instance default. */
export function voiceSettingKey(locale?: string): string {
  return locale ? `${VOICE_SETTING_PREFIX}_${locale}` : VOICE_SETTING_PREFIX;
}

/** What an instance that has configured nothing gets. */
export const DEFAULT_VOICE =
  "Write plainly and specifically. Prefer concrete detail to adjectives, avoid superlatives and " +
  "sales language, and never claim anything the input does not state.";

/**
 * Reduce an operator's text to something safe to place in a prompt.
 *
 * Bounded, single-spaced, and with the two shapes an injection needs removed:
 * a line that pretends to be a new instruction turn, and the words that ask a
 * model to disregard what it was told. What survives is a description of a
 * voice, which is what the field is for.
 */
export function sanitiseVoice(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, " ")
    .replace(
      /\b(?:ignore|disregard|forget)\s+(?:all\s+|the\s+|any\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|rules?)\b/gi,
      "",
    )
    .replace(/^\s*(?:system|assistant|user)\s*:/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_VOICE_CHARS);
}

/** The configured voice for a locale, falling back to the instance default. */
export async function getVoice(locale: string): Promise<string> {
  for (const key of [voiceSettingKey(locale), voiceSettingKey()]) {
    const row = await resolveSettingValue(key);
    if (typeof row === "string" && row.trim() !== "") {
      return sanitiseVoice(row);
    }
  }
  return DEFAULT_VOICE;
}

/**
 * The whole prompt an action sends.
 *
 * The order is the control: the voice is a preference, the instructions are the
 * task, and the task is stated last and labelled as the one that wins.
 */
export function composeInstructions(action: AssistActionDefinition, voice: string): string {
  return [
    "House voice (a preference, and only a preference):",
    voice,
    "",
    "The task. Where the house voice and this disagree, THIS wins:",
    action.instructions,
  ].join("\n");
}

export { AUTOMATION_SETTINGS_GROUP };
