import { prisma } from "./db.js";
import { claimEvidenceIntent } from "../../src/services/media/asset-intent.js";

/**
 * One evidence asset, written exactly as `POST /me/orders/{id}/claims/evidence`
 * would write it (#1022).
 *
 * A fixture rather than a call through the endpoint, for the service-level
 * suites that have no app. What it must not do is drift from the endpoint: the
 * four columns below are the four the citation rule reads, and a fixture that
 * set three of them would make its scenario pass for a reason the product does
 * not have. The endpoint suites upload through the real route.
 */
export async function evidenceAssetFor(input: {
  orderId: string;
  userId: string;
  organizationId?: string;
  label?: string;
}): Promise<string> {
  const unique = `${input.label ?? "evidence"}-${Math.random().toString(16).slice(2)}`;
  const asset = await prisma.asset.create({
    data: {
      ...(input.organizationId ? { organizationId: input.organizationId } : {}),
      kind: "IMAGE",
      storageKey: `media/${unique}.png`,
      mimeType: "image/png",
      sizeBytes: 64,
      originalName: `${unique}.png`,
      checksum: unique,
      // Private, like the policy the endpoint uploads under.
      isPrivate: true,
      createdById: input.userId,
      uploadIntent: claimEvidenceIntent(input.orderId),
    },
  });
  return asset.id;
}
