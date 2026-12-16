import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

/**
 * A tiny ZIP reader, for TESTS ONLY.
 *
 * The export half writes archives (`src/lib/spreadsheet/zip-writer.ts`) and
 * does not read them — the bounded, decompression-ratio-guarded reader the
 * IMPORT half needs is a different piece of code with a different job, and
 * shipping it early would put an unused parser on the highest-risk surface in
 * the back office. So the assertions about what our writer produced use this,
 * which lives in the test tree and can be as trusting as it likes.
 *
 * It reads the central directory rather than scanning for local headers, which
 * is also how a real reader must do it: the directory is the authority on what
 * an archive contains, and walking local headers is how a reader is fooled into
 * seeing an entry the directory does not list.
 */

const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;

export interface ZipEntry {
  name: string;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  contents: Buffer;
}

/** Every entry of the archive at `path`, in central-directory order. */
export function readZip(path: string): ZipEntry[] {
  const buffer = readFileSync(path);

  // The end-of-central-directory record is last, and has no comment here, so
  // it sits at exactly 22 bytes from the end. Searching backwards anyway keeps
  // the helper honest if the writer ever grows one.
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== END_OF_CENTRAL_DIRECTORY_SIGNATURE) end -= 1;
  if (end < 0) throw new Error(`${path} has no end-of-central-directory record`);

  const count = buffer.readUInt16LE(end + 10);
  let cursor = buffer.readUInt32LE(end + 16);

  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(cursor) !== CENTRAL_HEADER_SIGNATURE) {
      throw new Error(`${path}: central directory entry ${index} has a bad signature`);
    }
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);

    // The local header repeats the name and may carry its own extra field, so
    // the data starts after both — read from the local header, not from the
    // central one, because their extra-field lengths can differ.
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const contents = inflateRawSync(buffer.subarray(dataStart, dataStart + compressedSize));

    entries.push({ name, crc, compressedSize, uncompressedSize, contents });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** One entry's text, by name. Throws when the archive does not carry it. */
export function readZipEntry(path: string, name: string): string {
  const entry = readZip(path).find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`${path} has no entry "${name}"`);
  return entry.contents.toString("utf8");
}
