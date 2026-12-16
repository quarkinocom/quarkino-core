import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import { Transform, type Readable } from "node:stream";
import { createDeflateRaw, deflateRawSync } from "node:zlib";
import { crc32 } from "./crc32.js";

/**
 * The ZIP half of an XLSX writer (M42 T42.1b).
 *
 * An `.xlsx` is a ZIP of XML parts, so writing one streaming means writing a
 * ZIP streaming. That is the whole reason this file exists rather than a
 * dependency: every archive library expands or buffers an entry to learn its
 * size, and T42.1b's flat-memory assertion is the one thing this milestone
 * must not concede. DEFLATE and the checksum are borrowed (`node:zlib`,
 * `crc32.ts`); the container is what we keep control of.
 *
 * ## Two passes over disk, not a data descriptor
 *
 * A ZIP local header states the entry's CRC and both sizes BEFORE its bytes,
 * and none of the three is known until the bytes have been through DEFLATE.
 * The one-pass answer is the data descriptor (general-purpose bit 3), which
 * writes the three afterwards — and which some readers, Excel among the
 * historically awkward ones, handle badly.
 *
 * So a large entry is compressed to a TEMPORARY FILE first, which is where its
 * CRC and sizes come from, and copied into the archive behind a complete
 * header. Peak memory is one chunk either way; the cost is one file's worth of
 * scratch disk, which is the right thing to spend.
 *
 * ## No ZIP64
 *
 * The sizes and offsets in these headers are 32-bit, so the format tops out at
 * 4 GiB. {@link ZipWriter.finish} throws rather than truncating — a silently
 * corrupt archive is worse than a refused one, and an export that large is a
 * different conversation than a wider column.
 */

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;

const METHOD_DEFLATE = 8;
const VERSION_NEEDED = 20;
/** Bit 11: the file name is UTF-8 rather than the legacy code page. */
const FLAG_UTF8_NAMES = 0x0800;

/** The largest value any 32-bit size or offset field can carry. */
const MAX_UINT32 = 0xffffffff;

/**
 * Every entry is stamped 1980-01-01 00:00:00, the earliest a DOS timestamp can
 * express.
 *
 * Deliberately not the clock. Two exports of the same rows should produce the
 * same bytes — that is what lets a test assert an output rather than assert
 * around it, and what stops a diff of two archives being entirely timestamps.
 * The date an export was taken is on its job row, which is where somebody
 * would actually look for it.
 */
const DOS_DATE = 0x0021;
const DOS_TIME = 0x0000;

interface CentralEntry {
  name: Buffer;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function localHeader(
  name: Buffer,
  entry: Omit<CentralEntry, "name" | "localHeaderOffset">,
): Buffer {
  const header = Buffer.allocUnsafe(30);
  header.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_NEEDED, 4);
  header.writeUInt16LE(FLAG_UTF8_NAMES, 6);
  header.writeUInt16LE(METHOD_DEFLATE, 8);
  header.writeUInt16LE(DOS_TIME, 10);
  header.writeUInt16LE(DOS_DATE, 12);
  header.writeUInt32LE(entry.crc, 14);
  header.writeUInt32LE(entry.compressedSize, 18);
  header.writeUInt32LE(entry.uncompressedSize, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, name]);
}

function centralHeader(entry: CentralEntry): Buffer {
  const header = Buffer.allocUnsafe(46);
  header.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_NEEDED, 4);
  header.writeUInt16LE(VERSION_NEEDED, 6);
  header.writeUInt16LE(FLAG_UTF8_NAMES, 8);
  header.writeUInt16LE(METHOD_DEFLATE, 10);
  header.writeUInt16LE(DOS_TIME, 12);
  header.writeUInt16LE(DOS_DATE, 14);
  header.writeUInt32LE(entry.crc, 16);
  header.writeUInt32LE(entry.compressedSize, 20);
  header.writeUInt32LE(entry.uncompressedSize, 24);
  header.writeUInt16LE(entry.name.length, 28);
  header.writeUInt16LE(0, 30); // extra field length
  header.writeUInt16LE(0, 32); // comment length
  header.writeUInt16LE(0, 34); // disk number
  header.writeUInt16LE(0, 36); // internal attributes
  header.writeUInt32LE(0, 38); // external attributes
  header.writeUInt32LE(entry.localHeaderOffset, 42);
  return Buffer.concat([header, entry.name]);
}

function endOfCentralDirectory(count: number, size: number, offset: number): Buffer {
  const record = Buffer.allocUnsafe(22);
  record.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
  record.writeUInt16LE(0, 4); // this disk
  record.writeUInt16LE(0, 6); // disk with the central directory
  record.writeUInt16LE(count, 8);
  record.writeUInt16LE(count, 10);
  record.writeUInt32LE(size, 12);
  record.writeUInt32LE(offset, 16);
  record.writeUInt16LE(0, 20); // comment length
  return record;
}

/** What compressing one entry to scratch disk learned about it. */
export interface DeflatedFile {
  path: string;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
}

/**
 * Compress a readable to `destination`, measuring it on the way past.
 *
 * The two `Transform`s do nothing but count and checksum — one before DEFLATE
 * for the uncompressed size and the CRC (which the format specifies over the
 * ORIGINAL bytes), one after it for the compressed size. Neither retains a
 * chunk, which is what keeps this flat.
 */
export async function deflateToFile(source: Readable, destination: string): Promise<DeflatedFile> {
  let crc = 0;
  let uncompressedSize = 0;
  let compressedSize = 0;

  const measureInput = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      crc = crc32(chunk, crc);
      uncompressedSize += chunk.length;
      done(null, chunk);
    },
  });
  const measureOutput = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      compressedSize += chunk.length;
      done(null, chunk);
    },
  });

  await pipeline(
    source,
    measureInput,
    createDeflateRaw(),
    measureOutput,
    createWriteStream(destination),
  );
  return { path: destination, crc, compressedSize, uncompressedSize };
}

/**
 * Assemble a ZIP archive at `path`.
 *
 * Entries are added in order and the central directory is written on
 * {@link finish}. A caller that abandons a writer must call {@link discard} —
 * the archive is invalid without its directory, and a half-written export file
 * must not be left where a download could find it (T42.1c AC6).
 */
export class ZipWriter {
  readonly #path: string;
  readonly #entries: CentralEntry[] = [];
  readonly #out: WriteStream;
  #offset = 0;
  #closed = false;

  constructor(path: string) {
    this.#path = path;
    this.#out = createWriteStream(path);
  }

  /**
   * Write a header or a small part, respecting backpressure.
   *
   * The offset is tracked here rather than read back from the file: the
   * central directory records each entry's byte position, and asking the
   * filesystem for it after every write would be a syscall per header for a
   * number this already knows.
   */
  async #write(buffer: Buffer): Promise<void> {
    if (!this.#out.write(buffer)) await once(this.#out, "drain");
    this.#offset += buffer.length;
  }

  #record(name: Buffer, deflated: Omit<DeflatedFile, "path">, offset: number): void {
    this.#entries.push({
      name,
      crc: deflated.crc,
      compressedSize: deflated.compressedSize,
      uncompressedSize: deflated.uncompressedSize,
      localHeaderOffset: offset,
    });
  }

  /**
   * Add a small part whose bytes are already in hand.
   *
   * The XML parts around the sheet — the content types, the relationships, the
   * workbook — are a few hundred bytes each, so compressing them in memory
   * costs nothing and saves a temporary file apiece.
   */
  async addBuffer(name: string, contents: Buffer): Promise<void> {
    const compressed = deflateRawSync(contents);
    const nameBytes = Buffer.from(name, "utf8");
    const measured = {
      crc: crc32(contents),
      compressedSize: compressed.length,
      uncompressedSize: contents.length,
    };
    const offset = this.#offset;
    await this.#write(localHeader(nameBytes, measured));
    await this.#write(compressed);
    this.#record(nameBytes, measured, offset);
  }

  /**
   * Add an entry already compressed to scratch disk by {@link deflateToFile}.
   *
   * `{ end: false }` is load-bearing: the archive stream must stay open for
   * the central directory that follows. The temporary file is REMOVED once
   * copied — it holds the same rows as the export, so leaving it behind would
   * be a second, unmanaged copy of whatever the export contains.
   */
  async addDeflatedFile(name: string, deflated: DeflatedFile): Promise<void> {
    const nameBytes = Buffer.from(name, "utf8");
    const offset = this.#offset;
    await this.#write(localHeader(nameBytes, deflated));
    await pipeline(createReadStream(deflated.path), this.#out, { end: false });
    this.#offset += deflated.compressedSize;
    this.#record(nameBytes, deflated, offset);
    await unlink(deflated.path);
  }

  /** Write the central directory and close. Returns the archive's byte length. */
  async finish(): Promise<number> {
    const directoryOffset = this.#offset;
    for (const entry of this.#entries) {
      if (
        entry.compressedSize > MAX_UINT32 ||
        entry.uncompressedSize > MAX_UINT32 ||
        entry.localHeaderOffset > MAX_UINT32
      ) {
        await this.discard();
        throw new Error(
          `Archive entry "${entry.name.toString("utf8")}" exceeds the 4 GiB ZIP limit; ` +
            "ZIP64 is not implemented. Export a narrower column set or a smaller filter.",
        );
      }
      await this.#write(centralHeader(entry));
    }
    await this.#write(
      endOfCentralDirectory(this.#entries.length, this.#offset - directoryOffset, directoryOffset),
    );
    this.#closed = true;
    this.#out.end();
    await once(this.#out, "finish");
    return this.#offset;
  }

  /** Abandon the archive, leaving nothing behind for a download to find. */
  async discard(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    // `end()` and wait — destroying a stream with writes still queued throws
    // `ERR_STREAM_DESTROYED` from the filesystem callback, asynchronously and
    // outside any catch. See `CsvWriter.discard`.
    this.#out.end();
    await once(this.#out, "close").catch(() => {});
    await unlink(this.#path).catch(() => {});
  }
}
