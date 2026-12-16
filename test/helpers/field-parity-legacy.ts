import { validateContentData } from "../../src/services/content/field-validation.js";
import { validateSubmission } from "../../src/services/form/validation.js";
import { validateSpecValues } from "../../src/services/spec/spec-validation.js";
import { validateSettingValue } from "../../src/services/settings/setting-value.js";
import type {
  ContentFieldConfig,
  ResolvedContentField,
} from "../../src/models/content/field.types.js";
import type { PublicFormFieldDTO } from "../../src/models/form/form.types.js";
import type { ResolvedSpecKey } from "../../src/models/spec/spec.types.js";
import type { SettingConfig } from "../../src/models/settings/setting.types.js";
import type {
  AssetKind,
  ContentFieldType,
  FormFieldType,
} from "../../src/generated/prisma/enums.js";
import type { SettingType, SpecKeyType } from "../../src/generated/prisma/enums.js";
import {
  normalise,
  PARITY_RESOLUTION,
  type ParityProbe,
  type ParitySurface,
  type Verdict,
} from "./field-parity.js";

/**
 * The four old validators, behind one signature (M35 T35.1e).
 *
 * This file exists to be DELETED. It is how the baseline in
 * `test/fixtures/field-parity-baseline.json` was captured while the four
 * validators still held their own logic — the milestone's own test note is that
 * "a parity suite written after the port only proves the port agrees with
 * itself", and the only defence against that is a record taken beforehand.
 *
 * Everything here reads the OLD code. Nothing imports the registry.
 */

const PROBE_KEY = "probe";
const PROBE_ID = "probe-id";

function contentConfig(probe: ParityProbe): ContentFieldConfig {
  const config: ContentFieldConfig = {};
  if (probe.options) config.options = probe.options.map((value) => ({ value }));
  if (probe.min !== undefined) config.min = probe.min;
  if (probe.max !== undefined) config.max = probe.max;
  return config;
}

async function runContent(enumValue: string, probe: ParityProbe): Promise<Verdict> {
  const field: ResolvedContentField = {
    key: PROBE_KEY,
    label: "Probe",
    type: enumValue as ContentFieldType,
    required: Boolean(probe.required),
    minLength: probe.minLength ?? null,
    maxLength: probe.maxLength ?? null,
    config: contentConfig(probe),
  };
  const { values, errors } = await validateContentData(
    [field],
    { [PROBE_KEY]: probe.raw },
    {
      resolveReferenceTypes: () => Promise.resolve(PARITY_RESOLUTION.referenceTypes),
      resolveAssetKinds: () =>
        Promise.resolve(PARITY_RESOLUTION.assetKinds as Map<string, AssetKind>),
    },
  );
  const accepted = Object.keys(errors).length === 0;
  return { accepted, value: accepted ? normalise(values[PROBE_KEY]) : null };
}

function runForm(enumValue: string, probe: ParityProbe): Verdict {
  const field: PublicFormFieldDTO = {
    key: PROBE_KEY,
    label: "Probe",
    type: enumValue as FormFieldType,
    required: Boolean(probe.required),
    placeholder: null,
    helpText: null,
    options: probe.options ? probe.options.map((value) => ({ value, label: value })) : null,
    minLength: probe.minLength ?? null,
    maxLength: probe.maxLength ?? null,
    sortOrder: 0,
    visibleWhen: null,
  };
  const { cleaned, errors } = validateSubmission([field], { [PROBE_KEY]: probe.raw });
  const accepted = Object.keys(errors).length === 0;
  return { accepted, value: accepted ? normalise(cleaned[0]?.value) : null };
}

function runSpec(enumValue: string, probe: ParityProbe): Verdict {
  const key: ResolvedSpecKey = {
    id: PROBE_ID,
    key: PROBE_KEY,
    label: "Probe",
    type: enumValue as SpecKeyType,
    unit: null,
    options: probe.options ?? [],
    config: {
      ...(probe.required !== undefined ? { required: probe.required } : {}),
      ...(probe.maxLength !== undefined ? { maxLength: probe.maxLength } : {}),
      ...(probe.min !== undefined ? { min: probe.min } : {}),
      ...(probe.max !== undefined ? { max: probe.max } : {}),
    },
  };
  const { values, errors } = validateSpecValues([key], { [PROBE_ID]: probe.raw });
  const accepted = Object.keys(errors).length === 0;
  return { accepted, value: accepted ? normalise(values[PROBE_ID]) : null };
}

function runSetting(enumValue: string, probe: ParityProbe): Verdict {
  const config: SettingConfig = {};
  if (probe.options) config.options = probe.options.map((value) => ({ value }));
  if (probe.maxLength !== undefined) config.maxLength = probe.maxLength;
  const result = validateSettingValue(enumValue as SettingType, probe.raw, config);
  return result.ok
    ? { accepted: true, value: normalise(result.value) }
    : { accepted: false, value: null };
}

/** One probe through the validator its surface used before the port. */
export async function legacyVerdict(
  surface: ParitySurface,
  enumValue: string,
  probe: ParityProbe,
): Promise<Verdict> {
  switch (surface) {
    case "content":
      return runContent(enumValue, probe);
    case "form":
      return runForm(enumValue, probe);
    case "spec":
      return runSpec(enumValue, probe);
    case "setting":
      return runSetting(enumValue, probe);
  }
}
