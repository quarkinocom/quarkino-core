import type { ChannelConfigField } from "./types.js";

/** How a form draws a field: the one word a client switches on (#135). */
export type ChannelConfigFieldKind = "text" | "secret" | "number" | "boolean" | "select";

/**
 * One config field as the admin API publishes it: the declaration, typed for a
 * form. Declarations only: a stored value, and a secret in particular, is never
 * in here.
 */
export interface ChannelConfigFieldDescription {
  name: string;
  labelKey: string;
  type: ChannelConfigField["type"];
  kind: ChannelConfigFieldKind;
  required: boolean;
  secret: boolean;
  identity: boolean;
  systemOwned: boolean;
  /** Changing this field re-points a stored secret, so it asks for the secret again (#172). */
  scopesSecret: boolean;
  min?: number;
  max?: number;
  options?: string[];
  /** The source of the pattern a string must match, for a client-side check. */
  pattern?: string;
  /** The catalogue key naming the shape `pattern` asks for (#146). */
  patternMessageKey?: string;
}

function kindOf(field: ChannelConfigField): ChannelConfigFieldKind {
  if (field.secret) return "secret";
  if (field.options) return "select";
  if (field.type === "number") return "number";
  if (field.type === "boolean") return "boolean";
  return "text";
}

export function describeConfigField(field: ChannelConfigField): ChannelConfigFieldDescription {
  return {
    name: field.name,
    labelKey: field.labelKey,
    type: field.type,
    kind: kindOf(field),
    required: field.required,
    secret: field.secret === true,
    identity: field.identity === true,
    systemOwned: field.systemOwned === true,
    scopesSecret: field.scopesSecret === true,
    ...(field.min !== undefined ? { min: field.min } : {}),
    ...(field.max !== undefined ? { max: field.max } : {}),
    ...(field.options ? { options: [...field.options] } : {}),
    ...(field.pattern ? { pattern: field.pattern.source } : {}),
    ...(field.pattern && field.patternMessageKey
      ? { patternMessageKey: field.patternMessageKey }
      : {}),
  };
}
