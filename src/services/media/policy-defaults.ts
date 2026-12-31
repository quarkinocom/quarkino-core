import { DEFAULT_IMAGE_RENDITIONS, MAX_IMAGE_BYTES } from "./image-pipeline.js";
import { MAX_VIDEO_BYTES } from "./video.js";
import { DEFAULT_DOCUMENT_MAX_BYTES, DEFAULT_DOCUMENT_MIME } from "../settings/media-settings.js";
import type { KindMaxBytes, RenditionSet } from "./upload-policy.js";

/**
 * The policies an installation starts with (M36 T36.1a).
 *
 * One per upload path that exists today, each declared so that the path it
 * replaces behaves identically: the media library, a form's FILE field, and a
 * public-post attachment. "Nothing changes on upgrade" is the milestone's fifth
 * exit criterion, and it is only provable if the seeded values are DERIVED from
 * the constants the old code used rather than retyped beside them — which is
 * why every number below is an import.
 *
 * The migration writes the same rows in SQL, reading the instance's live
 * settings for the two document values (D36.4). This module is what the seed
 * and the tests read; `upload-policy-seed.test.ts` asserts the two agree.
 */

/** Accepted upload types for a form FILE field: images (optimized) + PDFs. */
export const FORM_FILE_MIME = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
export const MAX_FORM_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

/**
 * The two spreadsheet formats an import accepts (M42 T42.2f).
 *
 * `text/plain` is here because browsers send it for a `.csv` more often than
 * they send `text/csv`, and refusing the file an operator actually has is not
 * security. What keeps that from being a hole is the EXTENSION list beside it:
 * the pair means "a file called .csv or .xlsx, whatever the browser guessed".
 *
 * The legacy `.xls` is deliberately ABSENT. The reader cannot parse OLE2, so
 * accepting it here would trade a clear "this type is not allowed" for a
 * confusing "that file is not a spreadsheet workbook" one layer in.
 */
export const IMPORT_FILE_MIME = [
  "text/csv",
  "application/csv",
  "text/plain",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  // M57 T57.6 — newline-delimited JSON. A browser guesses `application/json`
  // or `text/plain` for a `.jsonl`, so both have to be here; the EXTENSION
  // below is what actually decides, on the same reasoning `text/plain` needed
  // a paired extension in the first place.
  "application/x-ndjson",
  "application/jsonl",
  "application/json",
];

/**
 * 25 MB, which is a large spreadsheet and a small upload.
 *
 * The bound that matters for an import is not this one — it is the row and cell
 * limits in the readers and the decompression guard in the ZIP reader, because
 * a 2 MB XLSX can expand to gigabytes. This is the outer envelope that stops
 * the process buffering something absurd before any of those get a chance.
 */
export const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024;

/** Image types the pipeline accepts, plus the vector type stored beside them. */
const IMAGE_MIME = ["image/jpeg", "image/png", "image/webp"];
const SVG_MIME = "image/svg+xml";
const VIDEO_MIME = ["video/mp4", "video/webm"];

/**
 * The variant set the pipeline produces today, as a policy declaration.
 *
 * Derived from `IMAGE_VARIANT_WIDTHS` so the two cannot drift: T36.4a AC3 is
 * "the default policy produces exactly what the constant produces now", and a
 * hand-copied `{ thumb: 200 }` here would make that assertion vacuous.
 */
export const DEFAULT_RENDITION_SET: RenditionSet = DEFAULT_IMAGE_RENDITIONS;

/** What a private picture gets: a list and a preview for the operator who opens it, no `srcset`. */
const PRIVATE_RENDITION_SET: RenditionSet = Object.fromEntries(
  ["webp", "thumb", "card", "full"].map((name) => [name, DEFAULT_IMAGE_RENDITIONS[name]!]),
);

/**
 * The per-kind caps that make one policy able to reproduce three numbers.
 *
 * A media-library upload is capped at 15 MB for an image, 200 MB for a video
 * and the document setting for everything else. `maxBytes` carries the document
 * number — that is what makes "the seeded default equals the setting" true of
 * the row — and these override it for the kinds they name.
 */
export const DEFAULT_KIND_MAX_BYTES: KindMaxBytes = {
  IMAGE: MAX_IMAGE_BYTES,
  SVG: MAX_IMAGE_BYTES,
  VIDEO: MAX_VIDEO_BYTES,
};

/** The seeded policy keys, referenced by name wherever an upload path names one. */
export const POLICY_KEY = {
  /** The media library, and the fallback where a field names no policy. */
  Default: "default",
  /** A form's FILE field. */
  FormFile: "form_file",
  /** A comment or review attachment — private until the post is approved. */
  UgcAttachment: "ugc_attachment",
  /** A spreadsheet an operator uploads to import (M42 T42.2f). */
  ImportFile: "import_file",
  /** A photograph or document a customer sends with a return (#1022). */
  ClaimEvidence: "claim_evidence",
  /** Proof of a bank transfer a customer sends with an offline payment (#1091). */
  PaymentReceipt: "payment_receipt",
} as const;

export interface SystemPolicySpec {
  key: string;
  name: string;
  description: string;
  minFiles: number;
  maxFiles: number;
  minBytes: number;
  maxBytes: number;
  kindMaxBytes: KindMaxBytes;
  allowedMimeTypes: string[];
  allowedExtensions: string[];
  allowedKinds: string[];
  isPrivate: boolean;
  renditionSet: RenditionSet;
  /**
   * The Persian copy the seed writes into the translation store.
   *
   * NOT a column. A policy's `name` and `description` are the kernel's
   * `uploadPolicy` translatable type, like every other small model's
   * human-readable fields, so this is seed DATA for that store rather than a
   * second i18n mechanism — which a milestone about removing duplicate
   * mechanisms must not add.
   */
  fa: { name: string; description: string };
}

/**
 * The seeded policies, built from the document limits an instance actually has.
 *
 * The parameters exist because the migration reads them out of the settings
 * table before deleting it, and the seed reads them out of the code defaults on
 * a fresh install. Both call this, so neither can disagree with the other about
 * what a `default` policy is.
 */
export function systemPolicies(
  docMaxBytes: number = DEFAULT_DOCUMENT_MAX_BYTES,
  docMime: readonly string[] = DEFAULT_DOCUMENT_MIME,
): SystemPolicySpec[] {
  return [
    {
      key: POLICY_KEY.Default,
      name: "Default",
      description:
        "The media library: images, vector graphics, video and documents. The fallback where no policy is named.",
      minFiles: 0,
      maxFiles: 1,
      minBytes: 0,
      maxBytes: docMaxBytes,
      kindMaxBytes: DEFAULT_KIND_MAX_BYTES,
      allowedMimeTypes: [...IMAGE_MIME, SVG_MIME, ...VIDEO_MIME, ...docMime],
      allowedExtensions: [],
      allowedKinds: ["IMAGE", "SVG", "VIDEO", "RAW"],
      isPrivate: false,
      renditionSet: DEFAULT_RENDITION_SET,
      fa: {
        name: "پیش‌فرض",
        description:
          "کتابخانهٔ رسانه: تصویر، گرافیک برداری، ویدئو و سند. پیش‌فرض جایی که سیاستی نام برده نشده باشد.",
      },
    },
    {
      key: POLICY_KEY.FormFile,
      name: "Form file upload",
      description: "Files submitted through a form FILE field.",
      minFiles: 0,
      maxFiles: 1,
      minBytes: 0,
      maxBytes: MAX_FORM_FILE_BYTES,
      kindMaxBytes: {},
      allowedMimeTypes: [...FORM_FILE_MIME],
      allowedExtensions: [],
      allowedKinds: ["IMAGE", "RAW"],
      // 🔒 Private (F-222). What a visitor attaches to a form is theirs and often a
      // person's papers; the lead's own download is how an operator opens it.
      isPrivate: true,
      renditionSet: PRIVATE_RENDITION_SET,
      fa: { name: "بارگذاری فایل فرم", description: "فایل‌هایی که از فیلد فایلِ یک فرم می‌آیند." },
    },
    {
      key: POLICY_KEY.ImportFile,
      name: "Import file",
      description:
        "A spreadsheet an operator uploads to import. Private: it is their data, and often " +
        "somebody else's.",
      minFiles: 0,
      maxFiles: 1,
      // A zero-byte file is refused here rather than as "that file is empty"
      // three layers in, where the operator has already waited for a job.
      minBytes: 1,
      maxBytes: MAX_IMPORT_FILE_BYTES,
      kindMaxBytes: {},
      allowedMimeTypes: [...IMPORT_FILE_MIME],
      // The pair that makes `text/plain` safe above: whatever the browser
      // guessed, the file has to be called .csv, .xlsx or .jsonl.
      allowedExtensions: ["csv", "xlsx", "jsonl"],
      allowedKinds: ["RAW"],
      // 🔒 PRIVATE, and not negotiable. An import file is a list of customers or
      // prices that an operator uploaded; serving one from the public proxy
      // because a policy said `false` would be a disclosure with no attacker in
      // it.
      isPrivate: true,
      renditionSet: {},
      fa: {
        name: "فایل ورودی",
        description:
          "صفحه‌گسترده‌ای که کاربر برای وارد کردن داده بارگذاری می‌کند. خصوصی: داده‌های اوست و اغلب داده‌های دیگران.",
      },
    },
    {
      key: POLICY_KEY.ClaimEvidence,
      name: "Return evidence",
      description:
        "Photographs and documents a customer sends with a return. Private: they are about that " +
        "person's own purchase, and a damage photograph is usually taken in their home.",
      minFiles: 0,
      maxFiles: 1,
      // An empty file is refused at the gate rather than becoming "there is
      // nothing to look at" when an inspector opens the claim — the same
      // reasoning `import_file` states for the same value.
      minBytes: 1,
      maxBytes: MAX_FORM_FILE_BYTES,
      kindMaxBytes: {},
      // Derived from the form-file set rather than retyped beside it: "the
      // things a member of the public can send us" is one answer, and two
      // copies of it would drift the first time somebody adds HEIC to one.
      allowedMimeTypes: [...FORM_FILE_MIME],
      allowedExtensions: [],
      allowedKinds: ["IMAGE", "RAW"],
      // 🔒 PRIVATE, and not negotiable. Evidence for a return shows somebody's
      // purchase and usually their home; serving it from the public proxy to
      // anyone holding the id would be a disclosure with no attacker in it.
      isPrivate: true,
      // No renditions, like the other two private policies. A private asset is
      // served through its own access-checked endpoint rather than the variant
      // proxy, so a rendition set here would promise thumbnails nothing serves.
      renditionSet: {},
      fa: {
        name: "مدرک مرجوعی",
        description: "عکس‌ها و اسنادی که مشتری همراه مرجوعی می‌فرستد. خصوصی: دربارهٔ خرید خود اوست.",
      },
    },
    {
      key: POLICY_KEY.PaymentReceipt,
      name: "Payment receipt",
      description:
        "Proof of a bank transfer a customer sends with an offline payment. Private: it is a " +
        "bank document, and it names an account that is not the shop's.",
      minFiles: 0,
      maxFiles: 1,
      // An empty file is refused at the gate rather than becoming "there is
      // nothing to look at" when an operator opens the payment to confirm it —
      // and here that operator is about to decide whether money arrived.
      minBytes: 1,
      maxBytes: MAX_FORM_FILE_BYTES,
      kindMaxBytes: {},
      // The form-file set, derived rather than retyped: "what a member of the
      // public may send us" is one answer, and a receipt is a photograph of a
      // slip or a PDF from a banking app.
      allowedMimeTypes: [...FORM_FILE_MIME],
      allowedExtensions: [],
      allowedKinds: ["IMAGE", "RAW"],
      // 🔒 PRIVATE, and not negotiable. A transfer receipt carries an account
      // number, a name and an amount; serving it from the public proxy to
      // anyone holding the id would be a disclosure with no attacker in it.
      isPrivate: true,
      // No renditions, like the other private policies: a private asset is
      // served through its own access-checked endpoint, so a rendition set here
      // would promise thumbnails nothing serves.
      renditionSet: {},
      fa: {
        name: "رسید پرداخت",
        description:
          "مدرک واریز بانکی که مشتری همراه پرداخت آفلاین می‌فرستد. خصوصی: یک سند بانکی است.",
      },
    },
    {
      key: POLICY_KEY.UgcAttachment,
      name: "Public-post attachment",
      description: "Files attached to a comment or review. Private until the post is approved.",
      minFiles: 0,
      maxFiles: 1,
      minBytes: 0,
      maxBytes: docMaxBytes,
      kindMaxBytes: {},
      allowedMimeTypes: [...docMime],
      allowedExtensions: [],
      allowedKinds: ["RAW"],
      isPrivate: true,
      renditionSet: {},
      fa: {
        name: "پیوست دیدگاه",
        description: "فایل‌های پیوستِ دیدگاه یا نقد. تا تأیید شدن نوشته، خصوصی می‌مانند.",
      },
    },
  ];
}
