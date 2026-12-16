import type { KindMaxBytes, RenditionSet } from "../../services/media/upload-policy.js";

/** An upload policy as the admin API returns it (M36 T36.1d). */
export interface UploadPolicyDTO {
  id: string;
  key: string;
  name: string;
  /** The caller's locale, resolved from `titles` when it has one (M27). */
  displayTitle: string;
  description: string | null;
  minFiles: number;
  maxFiles: number;
  minBytes: number;
  maxBytes: number;
  kindMaxBytes: KindMaxBytes;
  allowedMimeTypes: string[];
  allowedExtensions: string[];
  allowedKinds: string[];
  isPrivate: boolean;
  /** The named storage target objects go to, or null for the default (M60 T60.9). */
  storageTarget: string | null;
  /** Seeded by the installer; non-deletable. */
  isSystem: boolean;
  renditionSet: RenditionSet;
  /** How many assets were accepted under it — what a deletion answers for. */
  assetCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateUploadPolicyBody {
  key: string;
  name: string;
  description?: string | null;
  minFiles?: number;
  maxFiles?: number;
  minBytes?: number;
  maxBytes: number;
  kindMaxBytes?: Record<string, number>;
  allowedMimeTypes?: string[];
  allowedExtensions?: string[];
  allowedKinds?: string[];
  isPrivate?: boolean;
  storageTarget?: string | null;
  renditionSet?: Record<string, unknown>;
}

/**
 * `key` is absent, and deliberately: it is the address every field
 * configuration points at, so renaming it would silently re-point them all at
 * nothing. The honest way to change it is a new policy and a decision about the
 * fields naming the old one.
 */
export type UpdateUploadPolicyBody = Partial<Omit<CreateUploadPolicyBody, "key">> & {
  key?: never;
};
