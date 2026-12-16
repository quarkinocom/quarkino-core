import { loadPolicyByKey } from "../media/policy-resolution.js";
import { POLICY_KEY } from "../media/policy-defaults.js";
import { enforcePolicy, type UploadCandidate } from "../media/policy-enforcement.js";
import { ImportFileError } from "./parse-file.js";

/**
 * The gate an uploaded import file passes BEFORE anything parses it
 * (M42 T42.2f AC1, AC5, AC7).
 *
 * ## Why this is an M36 policy rather than two constants here
 *
 * An import file is an upload, and this instance already has one answer to
 * "how large may an upload be and what types are allowed" — a policy row an
 * operator can see and change. Hard-coding a ceiling here would mean the size
 * limit for the most dangerous upload in the back office is the one limit
 * nobody can inspect, and it would drift from the media limits the first time
 * either moved.
 *
 * ## The order is the security property
 *
 * Size and type are checked against the policy, then the format is decided,
 * and only then does a reader see the bytes. Every guard further in — the
 * decompression ratio, the cell bound, the row bound — is a guard on a file
 * this one has already agreed to hold in memory. Doing it the other way round
 * means the parser is the thing deciding whether the file was too big, which is
 * to say it decides after it has already read it.
 */

/** What the gate concluded about an accepted file. */
export interface AcceptedImportFile {
  format: "csv" | "xlsx" | "jsonl";
  /** The policy row that accepted it, recorded on the job. */
  policyId: string;
  /** The type the bytes were stored as, after sniffing. */
  mimeType: string;
  sizeBytes: number;
}

/**
 * The format an import runs as, from the FILENAME rather than the bytes.
 *
 * The policy has already restricted the extension, so this is a mapping and
 * not a guess. It is deliberately not sniffed: a CSV, a JSONL and a plain-text
 * file are all byte-identical to a sniffer, so sniffing would have to fall back
 * to the extension anyway, and a reader chosen by a sniff that silently
 * disagreed with the operator's filename is how "why did my spreadsheet import
 * as one column" happens.
 */
function formatFor(originalName: string): "csv" | "xlsx" | "jsonl" | null {
  const dot = originalName.lastIndexOf(".");
  if (dot < 0) return null;
  const extension = originalName.slice(dot + 1).toLowerCase();
  if (extension === "csv") return "csv";
  if (extension === "xlsx") return "xlsx";
  // D57.6 — JSONL only, on the import side. A JSON array has to be held whole
  // to be parsed, which would put the memory ceiling back that this engine
  // exists to remove; JSONL is read one line at a time.
  if (extension === "jsonl") return "jsonl";
  return null;
}

/**
 * Bound an uploaded file, or refuse it.
 *
 * Throws the media layer's own errors for a policy breach — `upload.too_large`,
 * `upload.type_not_allowed` — because an operator who has met those messages
 * elsewhere should meet the same ones here, and a second vocabulary for the
 * same refusal is a second thing to translate.
 */
export async function acceptImportUpload(file: UploadCandidate): Promise<AcceptedImportFile> {
  const policy = await loadPolicyByKey(POLICY_KEY.ImportFile);
  const enforcement = enforcePolicy(policy, file);

  const format = formatFor(file.originalName);
  if (!format) {
    // Unreachable while the policy declares its extensions, and kept because
    // the policy is DATA: an operator may edit it, and the failure mode of a
    // widened extension list must be a keyed refusal rather than a reader
    // being handed a `.numbers` file.
    throw new ImportFileError("transfer.import.file.unsupported_format");
  }

  return {
    format,
    policyId: enforcement.policyId,
    mimeType: enforcement.mimeType,
    sizeBytes: file.bytes.length,
  };
}
