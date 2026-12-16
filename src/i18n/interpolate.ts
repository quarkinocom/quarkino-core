/**
 * Minimal, injection-safe placeholder interpolation for message templates
 * (M27 T27.3). Replaces `{name}` tokens with the matching param, stringified.
 *
 * Policy:
 *   - a missing/undefined param leaves its `{name}` token LITERAL (a visible,
 *     non-destructive signal that a producer forgot a param);
 *   - substitution is single-pass — a param value that itself contains `{x}` or
 *     `${x}` is inserted verbatim and never re-scanned, so a hostile value can
 *     never trigger further interpolation (no `eval`, no template injection).
 */
export function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (token, name: string) => {
    const value = params[name];
    return value === undefined || value === null ? token : String(value);
  });
}
