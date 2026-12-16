import { BadRequestError } from "../../../utils/app-error.js";
import { collectPlaceholders } from "./interpolate.js";

/**
 * Returns the placeholder names in `subject`/`body` that are NOT in the event's
 * declared `variables` — i.e. references an admin isn't allowed to use (they
 * could leak or misname data). Empty means the template is valid.
 */
export function findUndeclaredVariables(
  subject: string,
  body: string,
  allowed: string[],
): string[] {
  const allowedSet = new Set(allowed);
  const used = new Set([...collectPlaceholders(subject), ...collectPlaceholders(body)]);
  return [...used].filter((name) => !allowedSet.has(name));
}

/**
 * Throws a 400 if a template references any variable the event didn't declare.
 * Used by the M11 save path so you can't author a template that reaches for
 * undeclared/secret data.
 */
export function assertTemplateVariables(subject: string, body: string, allowed: string[]): void {
  const undeclared = findUndeclaredVariables(subject, body, allowed);
  if (undeclared.length > 0) {
    throw new BadRequestError({
      messageKey: "notification.template_undeclared_vars",
      params: { undeclared: undeclared.join(", "), allowed: allowed.join(", ") || "(none)" },
    });
  }
}
