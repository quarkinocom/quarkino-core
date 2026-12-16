import { FALLBACK_LOCALE } from "../i18n/locales.js";
import { resolveMessage } from "../i18n/message-catalog.js";
import { ValidationError } from "./app-error.js";

/**
 * Several independent refusals, answered as one (#1099).
 *
 * A validator that checks each section of a config separately collects a
 * `ValidationError` per offending section and owes the caller ONE response. The
 * merge is not a concatenation, because of how `details.fields` is rendered:
 * the error handler localises each VALUE as a message key, using the ERROR's
 * `params` — the ones written for the one-line banner. A merged error has one
 * `params` and its fields came from several throws, so a value that
 * interpolates reaches the panel with the brace still in it.
 *
 * 🔴 That is not hypothetical: the first version of this merge threw
 * `validation.failed` with no params at all, and the scenario asserting three
 * offending sections at once got `config.specFormKey` →
 * `config.specFormKey "{key}" must reference a real active spec form.` The
 * guard in `test/helpers/contract.ts` caught it, which is why that guard exists.
 *
 * So each field is carried across in the form that survives the journey:
 *
 * - a failure with **no** params keeps its message KEY, and the handler
 *   localises it in the reader's locale exactly as before;
 * - a failure WITH params is rendered here, against its own params, because
 *   there is nowhere downstream that still knows which failure a field came
 *   from. The cost is that those sentences are English — the same trade
 *   `fieldErrors` in `src/services/fields/render.ts` makes, for the same
 *   reason, and it is paid only on the plural path.
 *
 * A single failure is re-thrown UNCHANGED, message, params and all: one mistake
 * is the common case, and "Reverse relation `x` names no field" is worth much
 * more to the operator than "Some fields need your attention".
 */
export function throwMergedValidation(failures: readonly ValidationError[]): void {
  const [first, ...rest] = failures;
  if (!first) return;
  if (rest.length === 0) throw first;

  const fields: Record<string, string> = {};
  for (const failure of failures) {
    const params = failure.messageParams;
    for (const [path, key] of Object.entries(failure.fields)) {
      fields[path] = params ? resolveMessage(key, FALLBACK_LOCALE, { params, fallback: key }) : key;
    }
  }
  throw new ValidationError(fields, { messageKey: "validation.failed" });
}
