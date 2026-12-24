import { Ajv, type ValidateFunction } from "ajv";
import { getFieldType } from "../../fields/registry.js";
import { FORBIDDEN_PRESENTATION_KEYS } from "../../fields/metadata.js";
import { isValidPattern } from "../../fields/types/helpers.js";
import { ValidationError } from "../../../utils/app-error.js";
import { CHECKSUM_ALGORITHMS, isChecksumAlgorithm } from "../../../utils/check-digit.js";

/**
 * A definition's `config`, checked against its own type's schema (M35 T34.5a).
 *
 * The content surface answers this with a `switch` over sixteen enum values
 * (`src/services/content/config-validation.ts`). This one has no switch and no
 * knowledge of any type, because every registry type already declares a
 * `configSchema` — a field that was written in T35.1b with the note that a type
 * without one "could be validated but not described". This is the first thing
 * to read them, and it is what makes AC1 of this task ("no field-specific code")
 * true of definitions as well as of values.
 *
 * Compiled once per type and cached: AJV compilation is the expensive part, the
 * schemas are frozen at module load, and an admin editing a form of definitions
 * would otherwise recompile the same schema on every keystroke's worth of save.
 */

const ajv = new Ajv({ allErrors: true, strict: false });
const compiled = new Map<string, ValidateFunction>();

function validatorFor(typeKey: string): ValidateFunction | null {
  const cached = compiled.get(typeKey);
  if (cached) return cached;
  const schema = getFieldType(typeKey)?.configSchema;
  if (!schema) return null;
  const validate = ajv.compile(schema);
  compiled.set(typeKey, validate);
  return validate;
}

/**
 * Refuse a config its type cannot describe.
 *
 * A type with no `configSchema` takes no config, so anything but an empty
 * object is a mistake worth naming — silently storing it would leave a key
 * nothing ever reads, which is how a definition comes to look configured and
 * behave as though it is not.
 */
export function assertProfileFieldConfig(typeKey: string, config: unknown): void {
  if (config === undefined || config === null) return;
  if (typeof config !== "object" || Array.isArray(config)) {
    throw new ValidationError(
      { config: "profile_field.config_invalid" },
      { messageKey: "profile_field.config_invalid" },
    );
  }

  assertNoPresentationKeys(config);

  const validate = validatorFor(typeKey);
  if (!validate) {
    if (Object.keys(config).length > 0) {
      throw new ValidationError(
        { config: "profile_field.config_not_supported" },
        { messageKey: "profile_field.config_not_supported", params: { type: typeKey } },
      );
    }
    return;
  }

  // #146: a text field's `pattern` is an expression, and one that does not
  // compile is refused when the definition is written, not on every value.
  if ("pattern" in config) {
    // Whether the type declares a `pattern` setting is read from its schema,
    // not from its name: this file has no knowledge of any type.
    const props = getFieldType(typeKey)?.configSchema?.properties as
      Record<string, unknown> | undefined;
    const takesPattern = props !== undefined && "pattern" in props;
    if (!takesPattern || !isValidPattern((config as { pattern?: unknown }).pattern)) {
      throw new ValidationError(
        { "config.pattern": "profile_field.pattern_invalid" },
        { messageKey: "profile_field.pattern_invalid" },
      );
    }
  }

  // A check digit, likewise: named where the definition is written, and only
  // on a type whose schema declares the setting.
  if ("checksum" in config) {
    const props = getFieldType(typeKey)?.configSchema?.properties as
      Record<string, unknown> | undefined;
    const takesChecksum = props !== undefined && "checksum" in props;
    if (!takesChecksum || !isChecksumAlgorithm((config as { checksum?: unknown }).checksum)) {
      throw new ValidationError(
        { "config.checksum": "profile_field.checksum_invalid" },
        {
          messageKey: "profile_field.checksum_invalid",
          params: { algorithms: CHECKSUM_ALGORITHMS.join(", ") },
        },
      );
    }
  }

  if (!validate(config)) {
    const first = validate.errors?.[0];
    // The failing path, not AJV's whole sentence: the message is localised and
    // AJV's is not, so quoting it would leak English into every locale.
    //
    // That same path is now the `details.fields` pointer (#833), turned from
    // AJV's `/renditions/0/width` into the `config.renditions[0].width` a panel
    // addresses its inputs by — so the refusal lands on the input the operator
    // typed in rather than on the form.
    const at = first?.instancePath || "";
    throw new ValidationError(
      { [`config${pointerToPath(at)}`]: "profile_field.config_invalid_at" },
      { messageKey: "profile_field.config_invalid_at", params: { at: at || "/" } },
    );
  }
}

/**
 * Refuse a presentation key in a definition's config (#1015 AC4).
 *
 * The document is stripped on the way out too
 * (`src/services/fields/metadata.ts`), and the two are not alternatives. The
 * strip covers every surface and every row already stored; this covers the one
 * person who can still do something about it. Without it an author sets `icon`,
 * gets a 201, reads the definition back and finds their key gone, with nothing
 * anywhere saying why — a silent drop is the worst of the three outcomes.
 *
 * Every offender is named in one answer rather than the first one found: an
 * operator who pasted a panel's style object has several, and reporting them
 * one refusal at a time is a loop they have to run.
 */
function assertNoPresentationKeys(config: object): void {
  const offenders: Record<string, string> = {};

  const walk = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((child, index) => walk(child, `${path}[${index}]`));
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const at = `${path}.${key}`;
      if (FORBIDDEN_PRESENTATION_KEYS.includes(key)) {
        offenders[at] = "profile_field.config_presentation_key";
        continue;
      }
      walk(child, at);
    }
  };

  walk(config, "config");
  if (Object.keys(offenders).length === 0) return;
  throw new ValidationError(offenders, {
    messageKey: "profile_field.config_presentation_key",
    params: { keys: Object.keys(offenders).join(", ") },
  });
}

/**
 * An AJV JSON-Pointer as the dotted path a panel addresses its inputs by.
 *
 * `/renditions/0/width` → `.renditions[0].width`. AJV speaks pointers because
 * the spec says so; a form speaks property paths, and `details.fields` is read
 * by the form.
 */
function pointerToPath(pointer: string): string {
  if (!pointer) return "";
  return pointer
    .split("/")
    .filter(Boolean)
    .map((segment) => (/^\d+$/.test(segment) ? `[${segment}]` : `.${segment}`))
    .join("");
}
