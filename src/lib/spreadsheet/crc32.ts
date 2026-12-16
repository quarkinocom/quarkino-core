/**
 * CRC-32 (IEEE 802.3), the checksum every ZIP entry header carries.
 *
 * Written here rather than taken from a package because it is the one piece of
 * the ZIP container Node does not already provide — `node:zlib` gives DEFLATE
 * and nothing else — and because it has to run INCREMENTALLY. The writer never
 * holds a whole entry in memory, so it cannot hash one either: each chunk
 * updates a running value on its way past.
 */

/**
 * The standard reversed-polynomial (0xEDB88320) table, built once.
 *
 * A table is 256 entries against 8 shifts per byte, which is the difference
 * between a checksum that keeps up with a stream and one that halves its
 * throughput.
 */
const TABLE: Int32Array = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value;
  }
  return table;
})();

/**
 * Fold one chunk into a running CRC.
 *
 * `previous` is the value this returned last time, or 0 to start. The `^ -1`
 * on both ends is the standard pre/post inversion, applied per call so a
 * caller can keep the plain value between chunks.
 */
export function crc32(chunk: Uint8Array, previous = 0): number {
  let crc = previous ^ -1;
  for (const byte of chunk) {
    crc = (crc >>> 8) ^ TABLE[(crc ^ byte) & 0xff]!;
  }
  return (crc ^ -1) >>> 0;
}
