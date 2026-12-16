import { inflateRaw } from "node:zlib";
import { promisify } from "node:util";

/**
 * Reading a ZIP container, defensively (M42 T42.2a, T42.2f AC2).
 *
 * The mirror of `zip-writer.ts`, and it exists for one reason a library would
 * not have given us: **T42.2f AC2 requires rejecting a decompression bomb
 * WITHOUT EXPANDING IT.** Every general-purpose zip library hands back a stream
 * that is already inflating — by the time you can measure the damage you have
 * done it. Refusing before the first byte is decompressed needs the central
 * directory read directly, which needs the container to be ours.
 *
 * ## The two guards, and why both are necessary
 *
 * The central directory DECLARES each entry's compressed and uncompressed size,
 * so the ratio is knowable for free, before any work. That is the cheap guard
 * and it catches the classic bomb.
 *
 * It is not sufficient, because those numbers are attacker-supplied. A file can
 * declare 1 KB and inflate to a gigabyte. So the actual inflation is ALSO
 * capped, per entry, and the stream is abandoned the moment it passes the
 * bound. The declared-size check is what makes the common case free; the output
 * cap is what makes the guarantee true.
 *
 * ## What this deliberately does not support
 *
 * ZIP64, encryption, multi-disk archives, and any compression method except
 * store and deflate. Each is refused by name rather than mishandled. A
 * spreadsheet that needs ZIP64 has more than 65,535 entries or exceeds 4 GB,
 * and neither is an import this system should accept.
 */

const inflateRawAsync = promisify(inflateRaw);

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

/** The EOCD record without a comment. The comment can add up to 65,535 bytes. */
const EOCD_MIN_SIZE = 22;
const MAX_COMMENT = 0xffff;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

/**
 * Refusals this reader can produce, as message keys.
 *
 * Keys and not sentences: T42.2f AC5 wants every malformed case mapped to a
 * keyed error, and the i18n catalogue renders them. The `detail` beside a key
 * names the offending entry where naming it helps an operator, and never
 * carries file CONTENT.
 */
export class ZipReadError extends Error {
  constructor(
    readonly key: string,
    readonly detail?: string,
  ) {
    super(detail ? `${key}: ${detail}` : key);
    this.name = "ZipReadError";
  }
}

/** The bounds an archive is read under. All of them are refusals, not clamps. */
export interface ZipLimits {
  /** Largest single inflated entry. An XLSX sheet is the big one. */
  maxEntryBytes: number;
  /** Largest total inflation across every entry read. */
  maxTotalBytes: number;
  /** Largest declared uncompressed ÷ compressed, across the whole archive. */
  maxRatio: number;
  /** Most entries an archive may contain. */
  maxEntries: number;
}

/**
 * Defaults sized for a spreadsheet, not for an archive format.
 *
 * A 200 MB sheet is far past anything an operator edits by hand, and the ratio
 * bound sits well above what real spreadsheet XML achieves. Highly repetitive
 * XML compresses around 20:1; office files with shared strings reach higher, so
 * the bound is set where a genuine file cannot plausibly land and a bomb cannot
 * plausibly avoid.
 */
export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntryBytes: 200 * 1024 * 1024,
  maxTotalBytes: 400 * 1024 * 1024,
  maxRatio: 200,
  maxEntries: 512,
};

/** One entry, as the central directory describes it — before anything is read. */
export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/** Find the end-of-central-directory record by scanning backwards for it. */
function findEocd(buffer: Buffer): number {
  const earliest = Math.max(0, buffer.length - EOCD_MIN_SIZE - MAX_COMMENT);
  for (let i = buffer.length - EOCD_MIN_SIZE; i >= earliest; i -= 1) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) return i;
  }
  throw new ZipReadError("transfer.import.zip.not_an_archive");
}

/**
 * Read the central directory. **Nothing is decompressed here.**
 *
 * This is the whole point of the module: after this returns, the sizes of
 * everything inside are known and the archive can be refused without a byte of
 * it having been expanded.
 */
export function readCentralDirectory(
  buffer: Buffer,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): ZipEntry[] {
  const eocd = findEocd(buffer);

  const entryCount = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);

  // 0xffff / 0xffffffff are the ZIP64 escape values. Refused by name rather
  // than read as a literal count, which is how a ZIP64 file becomes a
  // 65,535-entry archive that does not parse.
  if (entryCount === 0xffff || directoryOffset === 0xffffffff) {
    throw new ZipReadError("transfer.import.zip.zip64_unsupported");
  }
  if (entryCount > limits.maxEntries) {
    throw new ZipReadError("transfer.import.zip.too_many_entries", String(entryCount));
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new ZipReadError("transfer.import.zip.truncated");
  }

  const entries: ZipEntry[] = [];
  let offset = directoryOffset;

  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== SIG_CENTRAL) {
      throw new ZipReadError("transfer.import.zip.truncated");
    }

    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);

    // Bit 0 is the encryption flag. An encrypted entry cannot be read and must
    // not be silently skipped: a sheet we could not open is not a sheet with no
    // rows in it.
    if ((flags & 0x1) !== 0) {
      throw new ZipReadError("transfer.import.zip.encrypted");
    }

    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });

    offset += 46 + nameLength + extraLength + commentLength;
  }

  assertNotABomb(entries, limits);
  return entries;
}

/**
 * The declared-size guard — the one that runs before any inflation.
 *
 * Deliberately whole-archive rather than per-entry. A bomb split across two
 * hundred entries, each individually unremarkable, is the shape a per-entry
 * ratio check misses.
 */
function assertNotABomb(entries: readonly ZipEntry[], limits: ZipLimits): void {
  let compressed = 0;
  let uncompressed = 0;
  for (const entry of entries) {
    compressed += entry.compressedSize;
    uncompressed += entry.uncompressedSize;
    if (entry.uncompressedSize > limits.maxEntryBytes) {
      throw new ZipReadError("transfer.import.zip.entry_too_large", entry.name);
    }
  }
  if (uncompressed > limits.maxTotalBytes) {
    throw new ZipReadError("transfer.import.zip.total_too_large", String(uncompressed));
  }
  // A store-only archive has a ratio of 1 and a zero-byte one has no ratio at
  // all; guarding the divisor keeps an empty archive from reading as infinite.
  if (compressed > 0 && uncompressed / compressed > limits.maxRatio) {
    throw new ZipReadError(
      "transfer.import.zip.ratio_exceeded",
      `${Math.round(uncompressed / compressed)}:1`,
    );
  }
}

/**
 * Inflate one entry, capped at its declared size.
 *
 * The cap is `maxOutputLength`, which makes zlib itself stop rather than
 * trusting a check after the fact — a check afterwards has already allocated
 * the memory it was meant to prevent.
 */
export async function readZipEntry(
  buffer: Buffer,
  entry: ZipEntry,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): Promise<Buffer> {
  const header = entry.localHeaderOffset;
  if (header + 30 > buffer.length || buffer.readUInt32LE(header) !== SIG_LOCAL) {
    throw new ZipReadError("transfer.import.zip.truncated", entry.name);
  }
  // The local header's own name and extra lengths, NOT the central
  // directory's: the two are allowed to differ in the extra field, and using
  // the wrong one lands the read a few bytes into the compressed data, which
  // fails as a corrupt-stream error and looks like a bad file.
  const nameLength = buffer.readUInt16LE(header + 26);
  const extraLength = buffer.readUInt16LE(header + 28);
  const start = header + 30 + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end > buffer.length) {
    throw new ZipReadError("transfer.import.zip.truncated", entry.name);
  }

  const body = buffer.subarray(start, end);

  if (entry.method === METHOD_STORE) {
    if (body.length > limits.maxEntryBytes) {
      throw new ZipReadError("transfer.import.zip.entry_too_large", entry.name);
    }
    return Buffer.from(body);
  }
  if (entry.method !== METHOD_DEFLATE) {
    throw new ZipReadError("transfer.import.zip.unsupported_method", String(entry.method));
  }

  try {
    return await inflateRawAsync(body, { maxOutputLength: limits.maxEntryBytes });
  } catch (error) {
    // zlib reports the cap as ERR_BUFFER_TOO_LARGE. That is a bomb whose
    // DECLARED size was a lie, which is exactly the case the cheap guard
    // cannot catch, so it gets the bomb's own key rather than "corrupt".
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ERR_BUFFER_TOO_LARGE") {
      throw new ZipReadError("transfer.import.zip.entry_too_large", entry.name);
    }
    throw new ZipReadError("transfer.import.zip.corrupt_entry", entry.name);
  }
}

/** Read one named entry, or throw if the archive does not carry it. */
export async function readNamedEntry(
  buffer: Buffer,
  entries: readonly ZipEntry[],
  name: string,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): Promise<Buffer> {
  const entry = entries.find((candidate) => candidate.name === name);
  if (!entry) throw new ZipReadError("transfer.import.zip.missing_entry", name);
  return readZipEntry(buffer, entry, limits);
}
