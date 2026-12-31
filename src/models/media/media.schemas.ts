import { defineListContract } from "../../utils/list-query.js";
import { labelFilterQueryProperty } from "../labels/label.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";
/**
 * JSON schemas for the media admin API + the public /media proxy. The response
 * shapes mirror {@link import("./media-view.js").AssetDto}.
 */

const assetVariantSchema = {
  type: "object",
  required: ["url", "width", "height"],
  properties: {
    url: {
      type: ["string", "null"],
      examples: ["https://api.example.com/media/clx.../card/blue-vase.webp?v=3f9a1c0b7d2e4f68"],
      description:
        "Use it as it is. `v` names the bytes, so the answer is kept for a year, and a new cut " +
        "has a new address. Null when the asset is private: a variant is opened through a " +
        "signed link.",
    },
    width: { type: "integer" },
    height: { type: "integer" },
    format: {
      type: "string",
      enum: ["webp", "avif", "jpeg", "png"],
      description:
        "The encoding the bytes at `url` are in; absent on a variant made before it was settable, which is webp.",
    },
  },
} as const;

/** The sizes of a picture inside another answer, as `Asset.variants` gives them. */
export const pictureProperties = {
  width: { type: ["integer", "null"], description: "The original's, in pixels." },
  height: { type: ["integer", "null"], description: "The original's, in pixels." },
  variants: {
    type: "object",
    additionalProperties: assetVariantSchema,
    description:
      "Its sizes by name, as on `Asset`. Absent for a picture that is an address somewhere else.",
  },
} as const;

/** What the virus scanner said of a file (#349), on the admin API only. */
export const assetScanSchema = namedSchema("AssetScan", {
  type: "object",
  required: ["status", "scannedAt", "detail"],
  additionalProperties: false,
  properties: {
    status: {
      type: "string",
      enum: ["PENDING", "CLEAN", "INFECTED", "SKIPPED", "FAILED"],
      description:
        "A file is served when CLEAN, or SKIPPED: no scanner was there when it arrived. " +
        "PENDING waits for the verdict, FAILED got none, INFECTED is kept as evidence; those " +
        "three answer 404 at their address and through a signed link.",
    },
    scannedAt: { type: ["string", "null"], format: "date-time" },
    detail: {
      type: ["string", "null"],
      description: "What was found, or why the scan could not be completed.",
    },
  },
  description: "What the virus scanner said of the file. Admin answers only.",
} as const);

/**
 * A media asset: the `Asset` component (#1133). Every media read, upload and
 * confirm answers with one.
 */
export const assetComponentSchema = {
  $id: "Asset",
  type: "object",
  required: [
    "id",
    "kind",
    "mimeType",
    "sizeBytes",
    "originalName",
    "altText",
    "title",
    "caption",
    "isPrivate",
    "url",
    "variants",
    "poster",
    "createdAt",
  ],
  properties: {
    id: { type: "string" },
    kind: { type: "string", enum: ["IMAGE", "VIDEO", "RAW", "SVG"] },
    mimeType: { type: "string", examples: ["image/png", "video/mp4"] },
    sizeBytes: { type: "integer" },
    width: { type: ["integer", "null"] },
    height: { type: ["integer", "null"] },
    durationSec: { type: ["integer", "null"] },
    originalName: { type: "string" },
    altText: {
      type: "object",
      additionalProperties: { type: "string" },
      description:
        "What a screen reader says, by locale. Empty means nobody has written one, which " +
        "is not the same as the image being decorative.",
    },
    title: { type: "object", additionalProperties: { type: "string" }, description: "By locale." },
    caption: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "By locale.",
    },
    folder: {
      type: ["string", "null"],
      description: "The folder an operator filed it under. Admin answers only; null is the root.",
    },
    scan: assetScanSchema,
    isPrivate: {
      type: "boolean",
      description:
        "Whether the file is private (#178). A private file is never served at an address: " +
        "`url` and every variant's `url` are null, and the file is opened through a " +
        "short-lived signed link (`POST /admin/media/{id}/private-link`, or " +
        "`POST /me/media/{id}/private-link` for the person who uploaded it).",
    },
    url: {
      type: ["string", "null"],
      description: "Proxied media URL (never a raw bucket URL). Null when `isPrivate`.",
    },
    variants: {
      type: "object",
      additionalProperties: assetVariantSchema,
      description: "Named image renditions (webp/thumb/card/full); empty for videos.",
    },
    // ⚠️ `fast-json-stringify` strips any property the response schema does not
    // model, so omitting this here would silently delete the focal point from
    // the wire while every service-level test kept passing.
    focalPoint: {
      type: ["object", "null"],
      required: ["x", "y"],
      properties: {
        x: { type: "number", minimum: 0, maximum: 1 },
        y: { type: "number", minimum: 0, maximum: 1 },
      },
      description:
        "Where the subject is, as FRACTIONS of the original's dimensions — not pixels. " +
        "0.5/0.5 is the centre. Apply it as the anchor of any further crop. Null means " +
        "nobody has set one, which is not the same as the centre.",
    },
    poster: {
      type: ["object", "null"],
      required: ["id", "isPrivate", "url", "variants"],
      properties: {
        id: { type: "string" },
        isPrivate: { type: "boolean" },
        url: {
          type: ["string", "null"],
          description: "Proxied URL of the poster image (WebP). Null when the poster is private.",
        },
        variants: {
          type: "object",
          additionalProperties: assetVariantSchema,
          description: "The poster's renditions, so a player can be given the size it needs.",
        },
      },
      description:
        "The image a player shows before this video plays (#1129), supplied by the client. " +
        "Null for a video without one and for every asset that is not a video.",
    },
    createdAt: { type: "string", format: "date-time" },
  },
} as const;

/** An asset, by reference to the `Asset` component. */
export const assetSchema = { $ref: "Asset#" } as const;

/**
 * Setting a video's poster (#1129). `null` clears it.
 */
export const posterBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["posterAssetId"],
  properties: {
    posterAssetId: {
      type: ["string", "null"],
      minLength: 1,
      // An asset id is a cuid. The bound is the conformance sweep's: an
      // unbounded string on a request is a field anybody may fill with a
      // megabyte.
      maxLength: 40,
      description: "An IMAGE asset in your organisation, with the video's privacy; null clears.",
    },
  },
} as const;

/**
 * Setting the focal point (M60 T60.8 AC 3).
 *
 * Both axes required together: a hotspot with one coordinate is not a hotspot,
 * and allowing one would make "is it set" a question with three answers.
 * `null` for the whole body is how it is CLEARED — distinguishable from
 * 0.5/0.5, which is a person saying the middle is right.
 */
export const focalPointBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["focalPoint"],
  properties: {
    focalPoint: {
      type: ["object", "null"],
      additionalProperties: false,
      required: ["x", "y"],
      properties: {
        x: { type: "number", minimum: 0, maximum: 1 },
        y: { type: "number", minimum: 0, maximum: 1 },
      },
    },
  },
} as const;

export const assetResponseSchema = {
  type: "object",
  required: ["asset"],
  properties: { asset: assetSchema },
} as const;

export const editorMediaResponseSchema = {
  type: "object",
  required: ["assetId", "kind", "isPrivate", "url"],
  properties: {
    assetId: { type: "string" },
    kind: { type: "string", enum: ["IMAGE", "VIDEO", "RAW", "SVG"] },
    isPrivate: {
      type: "boolean",
      description: "True when the library's rule keeps files private; then `url` is null.",
    },
    url: {
      type: ["string", "null"],
      description: "Proxied media URL to embed (WebP for images). Null for a private file.",
    },
  },
} as const;

/**
 * What a public form's FILE upload answers (#158).
 *
 * `url` is null when the file is PRIVATE (#178; it was left out before). A form
 * file is private by default (the `form_file` rule), and its `/media/<id>`
 * address answers 404 to everybody — handing it back was a link that could
 * never work. A private file is reached by an operator through a signed link.
 */
export const formFileUploadResponseSchema = {
  type: "object",
  required: ["assetId", "kind", "isPrivate", "url"],
  properties: {
    assetId: { type: "string" },
    kind: { type: "string", enum: ["IMAGE", "VIDEO", "RAW", "SVG"] },
    isPrivate: {
      type: "boolean",
      description: "Whether the upload rule keeps this file private; then `url` is null.",
    },
    url: {
      type: ["string", "null"],
      description: "Proxied media URL (WebP for images); null for a private file.",
    },
  },
  additionalProperties: false,
} as const;

export const assetListResponseSchema = {
  type: "object",
  required: ["assets", "total", "page", "pageSize"],
  properties: {
    assets: { type: "array", items: assetSchema },
    total: { type: "integer" },
    totalBytes: {
      type: "integer",
      description:
        "With `withSize`: the original files of every asset the filters match, in bytes.",
    },
    page: { type: "integer" },
    pageSize: { type: "integer" },
    scanningEnabled: {
      type: "boolean",
      description:
        "Whether this instance checks files for malware (`media_scan_enabled`). While false, " +
        '`POST /admin/media/{id}/rescan` is 409 `media.scanning_off`: offer no "Check again".',
    },
  },
} as const;

/** What the media library can be sorted and bounded by (#544 T544.3). */
export const mediaListContract = defineListContract({
  model: "Asset",
  sortable: {
    createdAt: "createdAt",
    name: "originalName",
    size: "sizeBytes",
  },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

/** A text map: a locale code to a text, each bounded (the conformance sweep's rule). */
const textMapSchema = (maxLength: number) =>
  ({
    type: "object",
    maxProperties: 20,
    propertyNames: { pattern: "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$", maxLength: 16 },
    additionalProperties: { type: "string", maxLength },
  }) as const;

/**
 * An asset's alt text, title, caption and folder (#1470 D3). A map that is sent
 * replaces the stored one; a property left out is not touched. An empty folder
 * clears it.
 */
export const assetMetadataBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    altText: { ...textMapSchema(500), description: "By locale; replaces the stored map." },
    title: { ...textMapSchema(200), description: "By locale; replaces the stored map." },
    caption: { ...textMapSchema(1000), description: "By locale; replaces the stored map." },
    folder: {
      type: ["string", "null"],
      maxLength: 120,
      description: "A label, not a tree. Null or blank puts the asset back at the root.",
    },
  },
} as const;

export const assetFoldersQuerySchema = {
  type: "object",
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

export const assetFoldersResponseSchema = {
  type: "object",
  required: ["folders", "total", "page", "pageSize"],
  properties: {
    folders: {
      type: "array",
      items: {
        type: "object",
        required: ["name", "count"],
        properties: { name: { type: "string" }, count: { type: "integer" } },
      },
    },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const listMediaQuerySchema = {
  type: "object",
  properties: {
    ...mediaListContract.queryProperties,
    label: labelFilterQueryProperty,
    kind: { type: "string", enum: ["IMAGE", "VIDEO", "RAW", "SVG"] },
    q: {
      type: "string",
      minLength: 1,
      maxLength: 120,
      description:
        "Words in the file name or folder (any case), or in an alt text, title or caption " +
        "under an enabled locale (exact case).",
    },
    folder: { type: "string", minLength: 1, maxLength: 120 },
    unfiled: { type: "boolean", description: "Only assets in no folder. Not with `folder`." },
    mimeFamily: {
      type: "string",
      enum: ["image", "video", "audio", "application", "text", "font"],
    },
    withSize: {
      type: "boolean",
      description: "Answer `totalBytes` beside the page: the size of every asset it matches.",
    },
    missingAltText: {
      type: "boolean",
      description:
        "Only pictures (`IMAGE`, `SVG`) with no alt text in the instance's default language, " +
        "which is what a reader of any language without one is given.",
    },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

export const idParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

/**
 * The two proxy routes take different parameters, so they get one schema each
 * (#1131). A shared schema declared `variant` on `/media/{assetId}` too, and a
 * path parameter that is not in its path template makes the document invalid.
 */
export const mediaProxyParamsSchema = {
  type: "object",
  required: ["assetId"],
  properties: { assetId: { type: "string" } },
  additionalProperties: false,
} as const;

export const mediaVariantParamsSchema = {
  type: "object",
  required: ["assetId", "variant"],
  properties: {
    assetId: { type: "string" },
    variant: { type: "string", examples: ["webp", "thumb", "card", "full", "original"] },
  },
  additionalProperties: false,
} as const;

/** A size's address with the picture's name at its end, for people and search engines. */
export const mediaNamedVariantParamsSchema = {
  type: "object",
  required: ["assetId", "variant", "name"],
  properties: {
    ...mediaVariantParamsSchema.properties,
    name: {
      type: "string",
      examples: ["blue-vase.webp"],
      description: "Read by nobody: any name answers the same bytes.",
    },
  },
  additionalProperties: false,
} as const;

/** The version an address of a size carries. Any other value is a page's older copy. */
export const mediaVersionQuerySchema = {
  type: "object",
  properties: {
    v: {
      type: "string",
      description:
        "The version the size's `url` carries. With the current one the answer is kept for a year " +
        "(`immutable`); without it, or with an older one, it is today's bytes and asks again.",
    },
  },
} as const;

/** `GET /media/private/{token}` (#158 E): the signed link is the whole credential. */
export const privateLinkParamsSchema = {
  type: "object",
  required: ["token"],
  // Unbounded on purpose: the router caps a segment at 512 (a 414), and a bound here
  // would answer a malformed link with a 400 where every other failure is the same 404.
  properties: { token: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

/** `POST /admin/media/{id}/private-link`: which cut the link opens. */
export const privateLinkBodySchema = {
  type: "object",
  properties: {
    variant: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      default: "original",
      description: "`original`, or the name of one of the asset's renditions.",
    },
  },
  additionalProperties: false,
} as const;

export const privateLinkResponseSchema = {
  type: "object",
  required: ["url", "expiresAt", "expiresInSeconds", "variant"],
  properties: {
    url: {
      type: "string",
      description: "A path on this API; open it without a session before it expires.",
    },
    expiresAt: { type: "string", format: "date-time" },
    expiresInSeconds: { type: "integer" },
    variant: { type: "string" },
  },
  additionalProperties: false,
} as const;

/**
 * Where an asset is used (M36 T36.2c). Not paginated: it is the list an
 * operator reads BEFORE deciding whether to force a deletion, and page 2 of
 * "what will break" is not an answer anybody can act on.
 */
export const assetUsagesResponseSchema = {
  type: "object",
  properties: {
    usages: {
      type: "array",
      items: {
        type: "object",
        properties: {
          ownerType: { type: "string" },
          ownerId: { type: "string" },
          group: { type: "string" },
          sortOrder: { type: "integer" },
        },
      },
    },
    total: { type: "integer" },
  },
} as const;

/** `force` proceeds despite the usages, and is audited. */
export const deleteMediaQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    force: {
      type: "boolean",
      default: false,
      description: "Confirms deleting a file that is still used somewhere. Audited.",
    },
  },
} as const;

/** The orphan report's paging (M56 T56.4, #212). */
export const orphanAssetsQuerySchema = {
  type: "object",
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

/**
 * Assets nothing references (M56 T56.4, #212).
 *
 * `definition` is not decoration. "Orphan" has two meanings in this tree — an
 * `Asset` row nothing points at, and a storage object with no `Asset` row — and
 * a report that did not say which it meant would be read as whichever the
 * reader had in mind.
 */
export const orphanAssetsResponseSchema = {
  type: "object",
  required: [
    "definition",
    "graceDays",
    "total",
    "totalBytes",
    "byKind",
    "contentScanComplete",
    "assets",
    "page",
    "pageSize",
  ],
  properties: {
    definition: { type: "string" },
    graceDays: { type: "integer" },
    total: { type: "integer" },
    totalBytes: { type: "integer" },
    byKind: { type: "object", additionalProperties: { type: "integer" } },
    // False when more candidates existed than the scan looks at, so `total` is
    // an upper bound rather than a measurement.
    contentScanComplete: { type: "boolean" },
    assets: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "kind", "sizeBytes", "originalName", "createdAt", "ageDays"],
        properties: {
          id: { type: "string" },
          kind: { type: "string" },
          sizeBytes: { type: "integer" },
          originalName: { type: "string" },
          createdAt: { type: "string", format: "date-time" },
          ageDays: { type: "integer" },
          // No `storageKey` and no URL, deliberately: a report that counts
          // private files must not become a way to fetch them.
        },
      },
    },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;
