/**
 * Reading a stored setting that WIDENS a security boundary (#757).
 *
 * Its own module because the rule is general — any future setting that permits
 * something normally refused reads through here — and because a rule with a
 * name is a rule the next person can find before reinventing it.
 */

/**
 * 🔴 Only a literal `true` counts. Not `Boolean(value)`.
 *
 * The difference is the whole function, and it was found by a sabotage that
 * **passed**: swapping `=== true` for `Boolean(…)` broke no test, because none
 * distinguished them.
 *
 * They differ exactly where it matters. A `BOOLEAN` setting's stored JSON is
 * whatever last wrote it, and a form that posts its checkboxes as strings
 * stores the **string** `"false"` — which is truthy. Under a truthiness test
 * that instance silently switches the opt-out ON, having been told it was off,
 * and nothing anywhere reports a difference.
 *
 * So the rule is inverted from the usual one: every value except a literal
 * `true` — unset, null, `0`, `1`, `"false"`, `"no"`, `"off"`, even `"true"` —
 * means the boundary stands. A setting nobody deliberately turned on has not
 * been turned on, and for a control whose failure mode is "reaches the private
 * network", that is the only safe reading of "I do not know".
 *
 * The strict reading also fails in the direction an operator can SEE: a
 * storefront that stops revalidating is noticed within a deploy, and the error
 * names the setting. An opt-out that switched itself on is noticed by nobody.
 */
export function readSecurityOptIn(value: unknown): boolean {
  return value === true;
}
