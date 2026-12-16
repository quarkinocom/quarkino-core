import { composedDerived } from "../../modules/composed.js";
import { systemPolicies, type SystemPolicySpec } from "./policy-defaults.js";
import { normalizeUploadPolicy, type KindMaxBytes, type RenditionSet } from "./upload-policy.js";

/**
 * An upload policy a unit declares (M81 T81.19).
 *
 * The system policies were a function in `policy-defaults.ts` and their keys a
 * constant beside it, so a module that accepts a person's file for a record of
 * its own had two choices: borrow a policy written for something else, or ask
 * an operator to create one by hand before its first upload worked. A unit now
 * declares its policy through `uploadPolicies`: which types, how large,
 * private or public, how many. The kernel contributes its six the same way.
 *
 * A declared policy becomes a row. The reference sync writes every policy
 * composed where it runs (`media.upload-policies`), as a system policy and
 * with every limit a default: an operator may tighten a module's policy as
 * they may the kernel's, and a sync never loosens it back. `acceptUpload`
 * reads the row, never this declaration, so the limits an upload is judged by
 * are the ones an operator can see.
 *
 * The kernel's keys are the six it always had. A module's is
 * `<unit>_<name>`, checked where the units are composed.
 */
export interface UploadPolicyDefinition {
  readonly key: string;
  /** The policy's name in the panel, in English. */
  readonly name: string;
  readonly description: string;
  /** How many files one field or record takes. */
  readonly minFiles: number;
  readonly maxFiles: number;
  /** Whole bytes. */
  readonly minBytes: number;
  readonly maxBytes: number;
  /** Caps that override `maxBytes` for the kinds they name. */
  readonly kindMaxBytes: KindMaxBytes;
  readonly allowedMimeTypes: readonly string[];
  /** Where set, the file's name must end in one of these as well. */
  readonly allowedExtensions: readonly string[];
  /** Of `IMAGE`, `SVG`, `VIDEO`, `RAW`. */
  readonly allowedKinds: readonly string[];
  /** A private asset is served only through its own access-checked route. */
  readonly isPrivate: boolean;
  readonly renditionSet: RenditionSet;
  /** The Persian name and description, synced into the translation store. */
  readonly fa?: { readonly name: string; readonly description: string };
}

/** What a module writes: the limits that have a safe default may be left out. */
export type UploadPolicyDeclaration = Omit<
  UploadPolicyDefinition,
  "minFiles" | "minBytes" | "kindMaxBytes" | "allowedExtensions" | "renditionSet"
> &
  Partial<
    Pick<
      UploadPolicyDefinition,
      "minFiles" | "minBytes" | "kindMaxBytes" | "allowedExtensions" | "renditionSet"
    >
  >;

export function assertUploadPolicy(policy: UploadPolicyDefinition): void {
  const name = `Upload policy "${String(policy?.key)}"`;
  if (typeof policy?.key !== "string") throw new Error(`${name}: it must have a key.`);
  if (typeof policy.description !== "string" || policy.description.trim() === "") {
    throw new Error(`${name}: it must say what is uploaded under it.`);
  }
  if (typeof policy.isPrivate !== "boolean") {
    throw new Error(
      `${name}: \`isPrivate\` is said, never defaulted. A private asset is served only through ` +
        "its own access-checked route; a public one by anybody holding its id.",
    );
  }
  for (const list of ["allowedMimeTypes", "allowedKinds"] as const) {
    if (!Array.isArray(policy[list]) || policy[list].length === 0) {
      throw new Error(`${name}: \`${list}\` names at least one. A policy is an allow-list.`);
    }
  }
  for (const field of ["minFiles", "maxFiles", "minBytes", "maxBytes"] as const) {
    if (!Number.isInteger(policy[field]))
      throw new Error(`${name}: \`${field}\` is a whole number.`);
  }
  if (policy.fa !== undefined && (!policy.fa.name?.trim() || !policy.fa.description?.trim())) {
    throw new Error(`${name}: its Persian copy has a name and a description, or is left out.`);
  }
  // The same rules an operator's policy is saved under: a key's shape, known
  // kinds, type/subtype without parameters, an ordered size range, a bounded
  // rendition set. Its refusals are message keys, so the field is named too.
  try {
    normalizeUploadPolicy({
      key: policy.key,
      name: policy.name,
      minFiles: policy.minFiles,
      maxFiles: policy.maxFiles,
      minBytes: policy.minBytes,
      maxBytes: policy.maxBytes,
      kindMaxBytes: policy.kindMaxBytes,
      allowedMimeTypes: [...policy.allowedMimeTypes],
      allowedExtensions: [...policy.allowedExtensions],
      allowedKinds: [...policy.allowedKinds],
      isPrivate: policy.isPrivate,
      renditionSet: policy.renditionSet,
    });
  } catch (error) {
    const refused = error as { fields?: Record<string, string>; message?: string };
    const detail = refused.fields
      ? Object.entries(refused.fields)
          .map(([field, key]) => `${field} (${key})`)
          .join(", ")
      : String(refused.message);
    throw new Error(`${name}: an operator could not save this policy either: ${detail}.`, {
      cause: error,
    });
  }
}

/** Declare a policy, with the defaults of the limits it leaves out. Frozen. */
export function defineUploadPolicy(policy: UploadPolicyDeclaration): UploadPolicyDefinition {
  const defined: UploadPolicyDefinition = {
    minFiles: 0,
    minBytes: 0,
    kindMaxBytes: {},
    allowedExtensions: [],
    renditionSet: {},
    ...policy,
  };
  assertUploadPolicy(defined);
  return Object.freeze(defined);
}

/**
 * The kernel's six, as `systemPolicies()` declares them: the same objects the
 * migration and the tests read, so what is contributed cannot drift from what
 * an installation was seeded with.
 */
export const KERNEL_UPLOAD_POLICIES: readonly SystemPolicySpec[] = Object.freeze(systemPolicies());

const POLICIES = composedDerived<
  UploadPolicyDefinition,
  ReadonlyMap<string, UploadPolicyDefinition>
>("uploadPolicies", KERNEL_UPLOAD_POLICIES, (policies) => {
  const map = new Map<string, UploadPolicyDefinition>();
  for (const policy of policies) {
    assertUploadPolicy(policy);
    if (map.has(policy.key)) throw new Error(`Two upload policies are keyed "${policy.key}".`);
    map.set(policy.key, policy);
  }
  return map;
});

/**
 * Every policy declared here, the kernel's first and in its order: what the
 * reference sync writes. The kernel's six where nothing is composed.
 */
export function declaredUploadPolicies(): readonly UploadPolicyDefinition[] {
  return [...POLICIES().values()];
}

/** The policy declared here under this key. */
export function declaredUploadPolicy(key: string): UploadPolicyDefinition | undefined {
  return POLICIES().get(key);
}

export {
  defineAssetIntent,
  declaredAssetIntents,
  KERNEL_ASSET_INTENTS,
  type AssetIntentDefinition,
} from "./asset-intent.js";
