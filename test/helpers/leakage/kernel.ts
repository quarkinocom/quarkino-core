import { prisma } from "../db.js";
import { uid, type RowFactoryKit } from "./kit.js";
import { generateStorefrontKey } from "../../../src/services/organization/storefront-key.service.js";

/**
 * One row of each of the kernel's organisation-scoped tables, in the organisation it
 * is asked for (M33 T33.5b; split by owner in M72 T72.7). The leakage matrix
 * (`test/integration/organization-leakage-matrix.test.ts`) reads every unit's
 * kit, composed or not, and fails on a scoped model whose owner's kit has no
 * factory for it.
 */
export const KERNEL_ROW_FACTORIES: RowFactoryKit = {
  // --- #984: the organisation surface itself -------------------------------
  //
  // These three were declared instance-wide until #984, on reasons that were
  // facts about the ROW ("it names its organisation by relation") rather than
  // about the reads — so the whole organisation surface was outside the matrix
  // and outside the scope scanner, and the matrix's own first assertion is what
  // demanded these three factories the moment the declaration changed.
  Membership: async (organizationId) => {
    const user = await prisma.user.create({ data: { email: `m-${uid()}@x.test`, role: "ADMIN" } });
    const role = await prisma.role.create({
      data: { key: `r-${uid()}`, name: "R", level: 10 },
    });
    return prisma.membership.create({
      data: { organizationId, userId: user.id, roleId: role.id, status: "ACTIVE" },
    });
  },
  PersonIntroduction: async (organizationId) => {
    const user = await prisma.user.create({ data: { email: `n-${uid()}@x.test` } });
    return prisma.personIntroduction.create({
      data: { organizationId, userId: user.id, email: user.email, introducedById: "operator" },
    });
  },
  OrganizationInvitation: async (organizationId) => {
    const inviter = await prisma.user.create({
      data: { email: `i-${uid()}@x.test`, role: "ADMIN" },
    });
    return prisma.organizationInvitation.create({
      data: {
        organizationId,
        email: `invitee-${uid()}@x.test`,
        tokenHash: `hash-${uid()}${uid()}`,
        invitedByUserId: inviter.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
  },
  StorefrontKey: (organizationId) =>
    prisma.storefrontKey.create({
      data: { organizationId, key: generateStorefrontKey(), label: "storefront" },
    }),
  // #181 — a team. Both sides use the SAME key, which is the interesting case:
  // `sales` in one organisation must not be `sales` in the other. Its members
  // are scoped through it, so they need no factory of their own.
  Department: (organizationId) =>
    prisma.department.create({
      data: { organizationId, key: "sales", name: { en: "Sales" } },
    }),
  // Keyed `(organizationId, key)`, so the KEY must differ per organisation or
  // the two rows would be one row written twice.
  OrganizationSetting: (organizationId, side) =>
    prisma.organizationSetting.create({
      data: { organizationId, key: `setting-${side}-${uid()}`, value: { on: true } },
    }),
  // M42 T42.1a — an export or import run belongs to the organisation the
  // operator ran it in. Both sides can hold a job for the same DEFINITION, which
  // is the interesting case: two tenants exporting their own customers must not
  // see each other's runs, and the definition key is identical in both.
  TransferJob: (organizationId, _side, parents) =>
    prisma.transferJob.create({
      data: {
        organizationId,
        direction: "EXPORT",
        format: "CSV",
        definitionKey: "people.customers",
        requestedById: parents.userId,
      },
    }),
  // M57 T57.10 — where a scheduled export delivers, and the standing
  // instruction that delivers there. Both sides can hold one for the SAME
  // exporter pointed at a bucket with the same label, which is the interesting
  // case: two tenants archiving their own customers nightly must not see each
  // other's destinations, and neither the label nor the exporter key
  // distinguishes them.
  ExportDestination: (organizationId, _side, parents) =>
    prisma.exportDestination.create({
      data: {
        organizationId,
        label: `Nightly archive ${uid()}`,
        endpoint: "https://s3.example.com",
        bucket: "archive",
        credentialsSealed: `sealed-${uid()}`,
        credentialsFingerprint: uid().slice(0, 12),
        createdById: parents.userId,
      },
    }),
  ExportSchedule: async (organizationId, _side, parents) => {
    const destination = await prisma.exportDestination.create({
      data: {
        organizationId,
        label: `For schedule ${uid()}`,
        endpoint: "https://s3.example.com",
        bucket: "archive",
        credentialsSealed: `sealed-${uid()}`,
        credentialsFingerprint: uid().slice(0, 12),
        createdById: parents.userId,
      },
    });
    return prisma.exportSchedule.create({
      data: {
        organizationId,
        name: "Nightly customers",
        exporterKey: "people.customers",
        cadence: "DAILY",
        signature: uid(),
        nextRunAt: new Date(),
        createdById: parents.userId,
        destinationId: destination.id,
      },
    });
  },
  // M60 T60.2. The POLICY is instance-wide by design (D36.3), so both sides
  // share one — which is exactly the case that makes this row worth testing:
  // the grant's organisation cannot be inferred from anything it points at.
  UploadGrant: (organizationId, _side, parents) =>
    prisma.uploadGrant.create({
      data: {
        organizationId,
        uploadPolicyId: parents.uploadPolicyId,
        requestedById: parents.userId,
        storageKey: `uploads/${uid()}.png`,
        originalName: "upload.png",
        declaredMimeType: "image/png",
        declaredSizeBytes: 1,
        expiresAt: new Date(Date.now() + 900_000),
      },
    }),
  Asset: (organizationId) =>
    prisma.asset.create({
      data: {
        organizationId,
        kind: "IMAGE",
        storageKey: `k-${uid()}`,
        mimeType: "image/png",
        sizeBytes: 1,
        originalName: "a.png",
        checksum: uid(),
      },
    }),
  // M43 T43.3c. A standing disclosure belongs to the organisation whose figures
  // it sends, so it is exactly the shape the matrix exists for: the creator is
  // that tenant's operator and the signature is unique per organisation.
  ReportSchedule: (organizationId, _side, parents) =>
    prisma.reportSchedule.create({
      data: {
        organizationId,
        createdById: parents.userId,
        name: `S-${uid()}`,
        reportKey: "commerce.sales_by_period",
        cadence: "DAILY",
        signature: uid(),
        nextRunAt: new Date(),
      },
    }),
};
