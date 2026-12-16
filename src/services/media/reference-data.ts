import {
  defineReferenceData,
  type ReferenceFields,
  type ReferenceStore,
} from "../../data/reference/define.js";
import { tableStore } from "../../data/reference/stores.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { whereForOrg } from "../authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { declaredUploadPolicies } from "./define.js";

/**
 * The media library's reference data (M71 T71.3).
 *
 * - **Placeholder assets**: records with deterministic keys that settings and
 *   recipes can point at. No bytes are fetched; an operator uploads the real
 *   ones through the library.
 * - **The system upload policies** (M36 T36.1a), from the same declaration the
 *   migration used, so a fresh database and a migrated one hold the same
 *   rules. Every limit is a default: a policy is a security boundary an
 *   operator may have tightened, and a sync must never loosen it back. Since
 *   M81 T81.19 the rows are the policies composed where the sync runs: the
 *   kernel's six and those the enabled modules declare (`uploadPolicies`).
 *   A module that is switched off leaves its row, as it leaves its tables.
 * - **Their Persian copy**, in the translation store, as a default: wording.
 * - **The attachment field sets** a document attachment is described with.
 */

const SINCE = "1.0.0";

/** The placeholder images, by name, with the size a layout reserves for them. */
export const PLACEHOLDER_ASSETS = [
  { name: "logo", width: 400, height: 120 },
  { name: "hero", width: 1600, height: 900 },
  { name: "product", width: 1200, height: 1500 },
] as const;

export function placeholderVariants(checksum: string, width: number, height: number) {
  const variant = (name: string, w: number, h: number) => ({
    key: `media/${checksum}/${name}.webp`,
    url: "",
    width: w,
    height: h,
  });
  return {
    webp: variant("webp", width, height),
    thumb: variant("thumb", Math.round(width * 0.2), Math.round(height * 0.2)),
    card: variant("card", Math.round(width * 0.5), Math.round(height * 0.5)),
    full: variant("full", width, height),
  };
}

const ASSET_FIELDS = [
  "kind",
  "storageKey",
  "mimeType",
  "sizeBytes",
  "width",
  "height",
  "originalName",
  "variants",
];

// Keyed by checksum with no policy: `storageKey` is not unique since #739, and
// the compound unique's NULL half cannot be named in a `where`. The
// placeholders are the install's, so they live in the root organisation, and a
// tenant's upload that happens to share a checksum is never mistaken for one.
const ROOT = whereForOrg("own_org", ROOT_ORGANIZATION_ID);

const placeholderStore: ReferenceStore = {
  async read(tx, keys) {
    const rows = await tx.asset.findMany({
      where: {
        checksum: { in: keys.map((name) => `seed-${name}`) },
        uploadPolicyId: null,
        ...ROOT,
      },
    });
    return new Map<string, ReferenceFields>(
      rows.map((row) => [
        (row.checksum ?? "").replace(/^seed-/, ""),
        Object.fromEntries(ASSET_FIELDS.map((field) => [field, row[field as keyof typeof row]])),
      ]),
    );
  },
  async create(tx, row) {
    const fields = row.fields as unknown as Prisma.AssetUncheckedCreateInput;
    await tx.asset.create({
      data: { ...fields, organizationId: ROOT_ORGANIZATION_ID, checksum: `seed-${row.key}` },
    });
  },
  async update(tx, key, fields) {
    await tx.asset.updateMany({
      where: { checksum: `seed-${key}`, uploadPolicyId: null, ...ROOT },
      data: fields as never,
    });
  },
};

export const placeholderAssets = defineReferenceData({
  key: "media.placeholder-assets",
  owner: "kernel",
  description:
    "Placeholder images settings and recipes can name before an operator uploads real ones.",
  since: SINCE,
  converge: ["kind", "storageKey"],
  default: ["mimeType", "sizeBytes", "width", "height", "originalName", "variants"],
  rows: () =>
    PLACEHOLDER_ASSETS.map(({ name, width, height }) => {
      const checksum = `seed-${name}`;
      return {
        key: name,
        fields: {
          kind: "IMAGE",
          storageKey: `media/${checksum}.png`,
          mimeType: "image/png",
          sizeBytes: 1024,
          width,
          height,
          originalName: `${name}.png`,
          variants: placeholderVariants(checksum, width, height),
        },
      };
    }),
  store: placeholderStore,
});

const POLICY_LIMITS = [
  "name",
  "description",
  "minFiles",
  "maxFiles",
  "minBytes",
  "maxBytes",
  "kindMaxBytes",
  "allowedMimeTypes",
  "allowedExtensions",
  "allowedKinds",
  "isPrivate",
  "renditionSet",
];

export const uploadPolicies = defineReferenceData({
  key: "media.upload-policies",
  owner: "kernel",
  description:
    "The system upload policies: the library's, forms', comments', imports', returns' and receipts'.",
  since: SINCE,
  converge: ["isSystem"],
  default: POLICY_LIMITS,
  rows: () =>
    declaredUploadPolicies().map(({ key, fa: _fa, ...spec }) => ({
      key,
      fields: { ...spec, isSystem: true },
    })),
  store: tableStore({
    table: (tx) => tx.uploadPolicy,
    keyColumn: "key",
    fields: ["isSystem", ...POLICY_LIMITS],
  }),
});

/** `<policy key>:<field>`: one Persian string of one policy. */
const translationStore: ReferenceStore = {
  async read(tx, keys) {
    const policies = await tx.uploadPolicy.findMany({
      where: { key: { in: [...new Set(keys.map((key) => key.split(":")[0]!))] } },
      select: { id: true, key: true },
    });
    const keyById = new Map(policies.map((policy) => [policy.id, policy.key]));
    const rows = await tx.translation.findMany({
      where: { entityType: "uploadPolicy", entityId: { in: [...keyById.keys()] }, locale: "fa" },
    });
    return new Map<string, ReferenceFields>(
      rows.map((row) => [`${keyById.get(row.entityId)}:${row.field}`, { value: row.value }]),
    );
  },
  async create(tx, row) {
    const [policyKey, field] = row.key.split(":") as [string, string];
    const policy = await tx.uploadPolicy.findUniqueOrThrow({ where: { key: policyKey } });
    await tx.translation.create({
      data: {
        entityType: "uploadPolicy",
        entityId: policy.id,
        field,
        locale: "fa",
        value: row.fields.value as string,
      },
    });
  },
  async update(tx, key, fields) {
    const [policyKey, field] = key.split(":") as [string, string];
    const policy = await tx.uploadPolicy.findUniqueOrThrow({ where: { key: policyKey } });
    await tx.translation.update({
      where: {
        entityType_entityId_field_locale: {
          entityType: "uploadPolicy",
          entityId: policy.id,
          field,
          locale: "fa",
        },
      },
      data: { value: fields.value as string },
    });
  },
};

export const uploadPolicyTranslations = defineReferenceData({
  key: "media.upload-policy-translations",
  owner: "kernel",
  description: "The Persian name and description of every system upload policy.",
  dependsOn: ["media.upload-policies"],
  since: SINCE,
  converge: [],
  default: ["value"],
  rows: () =>
    declaredUploadPolicies().flatMap((policy) =>
      Object.entries(policy.fa ?? {}).map(([field, value]) => ({
        key: `${policy.key}:${field}`,
        fields: { value },
      })),
    ),
  store: translationStore,
});

/** What a certificate, a service record or a receipt attached to a record says about itself. */
export const ATTACHMENT_FIELD_SETS = [
  {
    key: "certificate_details",
    name: "Certificate details",
    description:
      "What a certificate of authenticity, a service record or a receipt says about itself.",
    members: [
      { key: "issuer", label: "Issued by", type: "text" },
      { key: "reference", label: "Reference", type: "text" },
      { key: "issued_on", label: "Issued on", type: "date" },
    ],
  },
];

export const attachmentFieldSets = defineReferenceData({
  key: "media.attachment-field-sets",
  owner: "kernel",
  description: "The field sets a document attachment is described with.",
  since: SINCE,
  converge: [],
  default: ["name", "description", "members"],
  rows: () => ATTACHMENT_FIELD_SETS.map(({ key, ...fields }) => ({ key, fields })),
  store: tableStore({
    table: (tx) => tx.fieldSet,
    keyColumn: "key",
    fields: ["name", "description", "members"],
  }),
});

export const MEDIA_REFERENCE_DATA = [
  placeholderAssets,
  uploadPolicies,
  uploadPolicyTranslations,
  attachmentFieldSets,
];
