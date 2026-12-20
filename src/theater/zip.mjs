// Streaming STORE-method ZIP writer for Firn Theater downloads.
//
// Dependency-free: builds headers and data descriptors by hand, computes
// CRC-32 incrementally with a standard table, and streams one source file at a
// time with backpressure. Entries use UTF-8 names (GP flag bit 11) and data
// descriptors (GP flag bit 3) so CRCs are filled in after each file. ZIP64 is
// emitted for oversized entries/offsets/archives, or when forceZip64 is set.

import { createReadStream } from "node:fs";
import { crc32 as nativeCrc32 } from "node:zlib";

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const DATA_DESCRIPTOR_SIG = 0x08074b50;
const CENTRAL_DIR_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EXTRA_ID = 0x0001;

// Bit 3: data descriptor follows file data. Bit 11: UTF-8 file name.
const FLAGS = 0x0808;
const METHOD_STORE = 0;
const VERSION_DEFAULT = 20;
const VERSION_ZIP64 = 45;
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffffn;

const EMPTY = Buffer.alloc(0);
const ABORTED = Symbol("aborted");

const CRC32_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[n] = c >>> 0;
}

const HAS_NATIVE_CRC = typeof nativeCrc32 === "function";

function crc32Update(crc, buf) {
  let c = crc;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

// Node 22.2+ ships a native zlib.crc32 that is an order of magnitude faster
// than the JS table loop — important when zipping multi-GB video folders.
function crcStart() {
  return HAS_NATIVE_CRC ? 0 : 0xffffffff;
}

function crcFeed(crc, buf) {
  return HAS_NATIVE_CRC ? nativeCrc32(buf, crc) >>> 0 : crc32Update(crc, buf);
}

function crcFinish(crc) {
  return HAS_NATIVE_CRC ? crc >>> 0 : (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(mtimeMs) {
  let d = new Date(Number.isFinite(mtimeMs) ? mtimeMs : Date.now());
  if (Number.isNaN(d.getTime())) d = new Date();

  let year = d.getFullYear();
  let month = d.getMonth() + 1;
  let day = d.getDate();
  let hours = d.getHours();
  let minutes = d.getMinutes();
  let seconds = Math.floor(d.getSeconds() / 2);

  if (year < 1980) {
    year = 1980;
    month = 1;
    day = 1;
    hours = 0;
    minutes = 0;
    seconds = 0;
  } else if (year > 2107) {
    year = 2107;
    month = 12;
    day = 31;
    hours = 23;
    minutes = 59;
    seconds = 29;
  }

  const time = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const date = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { time, date };
}

function encodeName(name) {
  if (typeof name !== "string" || name.length === 0) {
    throw new TypeError("ZIP entry name must be a non-empty string");
  }
  const nameBytes = Buffer.from(name, "utf8");
  if (nameBytes.length > U16_MAX) {
    throw new RangeError(`ZIP entry name is too long: ${nameBytes.length} bytes`);
  }
  return nameBytes;
}

function normalizeSize(size) {
  let value;
  if (typeof size === "bigint") {
    value = size;
  } else if (typeof size === "number" && Number.isFinite(size)) {
    value = BigInt(Math.trunc(size));
  } else {
    throw new TypeError("ZIP entry size must be a non-negative number");
  }
  if (value < 0n || value > 0xffffffffffffffffn) {
    throw new RangeError("ZIP entry size is out of range");
  }
  return value;
}

function zip64LocalExtra(size) {
  const extra = Buffer.allocUnsafe(20);
  extra.writeUInt16LE(ZIP64_EXTRA_ID, 0);
  extra.writeUInt16LE(16, 2);
  extra.writeBigUInt64LE(size, 4); // original (uncompressed) size
  extra.writeBigUInt64LE(size, 12); // compressed size (STORE)
  return extra;
}

function zip64CentralExtra(size, offset) {
  const extra = Buffer.allocUnsafe(28);
  extra.writeUInt16LE(ZIP64_EXTRA_ID, 0);
  extra.writeUInt16LE(24, 2);
  extra.writeBigUInt64LE(size, 4); // original size
  extra.writeBigUInt64LE(size, 12); // compressed size
  extra.writeBigUInt64LE(offset, 20); // local header offset
  return extra;
}

function localHeader(nameBytes, time, date, size, zip64) {
  const extra = zip64 ? zip64LocalExtra(size) : EMPTY;
  const buf = Buffer.allocUnsafe(30 + nameBytes.length + extra.length);
  let o = 0;
  buf.writeUInt32LE(LOCAL_FILE_HEADER_SIG, o); o += 4;
  buf.writeUInt16LE(zip64 ? VERSION_ZIP64 : VERSION_DEFAULT, o); o += 2;
  buf.writeUInt16LE(FLAGS, o); o += 2;
  buf.writeUInt16LE(METHOD_STORE, o); o += 2;
  buf.writeUInt16LE(time, o); o += 2;
  buf.writeUInt16LE(date, o); o += 2;
  buf.writeUInt32LE(0, o); o += 4; // CRC lives in the data descriptor
  buf.writeUInt32LE(zip64 ? 0xffffffff : 0, o); o += 4; // compressed size
  buf.writeUInt32LE(zip64 ? 0xffffffff : 0, o); o += 4; // uncompressed size
  buf.writeUInt16LE(nameBytes.length, o); o += 2;
  buf.writeUInt16LE(extra.length, o); o += 2;
  nameBytes.copy(buf, o); o += nameBytes.length;
  extra.copy(buf, o);
  return buf;
}

function dataDescriptor(crc, size, zip64) {
  const buf = Buffer.allocUnsafe(zip64 ? 24 : 16);
  let o = 0;
  buf.writeUInt32LE(DATA_DESCRIPTOR_SIG, o); o += 4;
  buf.writeUInt32LE(crc >>> 0, o); o += 4;
  if (zip64) {
    buf.writeBigUInt64LE(size, o); o += 8;
    buf.writeBigUInt64LE(size, o);
  } else {
    buf.writeUInt32LE(Number(size), o); o += 4;
    buf.writeUInt32LE(Number(size), o);
  }
  return buf;
}

function centralHeader(rec) {
  const { nameBytes, time, date, crc, size, offset, zip64 } = rec;
  const extra = zip64 ? zip64CentralExtra(size, offset) : EMPTY;
  const buf = Buffer.allocUnsafe(46 + nameBytes.length + extra.length);
  let o = 0;
  buf.writeUInt32LE(CENTRAL_DIR_SIG, o); o += 4;
  buf.writeUInt16LE(zip64 ? VERSION_ZIP64 : VERSION_DEFAULT, o); o += 2; // made by
  buf.writeUInt16LE(zip64 ? VERSION_ZIP64 : VERSION_DEFAULT, o); o += 2; // needed
  buf.writeUInt16LE(FLAGS, o); o += 2;
  buf.writeUInt16LE(METHOD_STORE, o); o += 2;
  buf.writeUInt16LE(time, o); o += 2;
  buf.writeUInt16LE(date, o); o += 2;
  buf.writeUInt32LE(crc >>> 0, o); o += 4;
  buf.writeUInt32LE(zip64 ? 0xffffffff : Number(size), o); o += 4;
  buf.writeUInt32LE(zip64 ? 0xffffffff : Number(size), o); o += 4;
  buf.writeUInt16LE(nameBytes.length, o); o += 2;
  buf.writeUInt16LE(extra.length, o); o += 2;
  buf.writeUInt16LE(0, o); o += 2; // comment length
  buf.writeUInt16LE(0, o); o += 2; // disk number start
  buf.writeUInt16LE(0, o); o += 2; // internal attributes
  buf.writeUInt32LE(0, o); o += 4; // external attributes
  buf.writeUInt32LE(zip64 ? 0xffffffff : Number(offset), o); o += 4;
  nameBytes.copy(buf, o); o += nameBytes.length;
  extra.copy(buf, o);
  return buf;
}

function zip64Eocd(entries, centralSize, centralOffset) {
  const buf = Buffer.allocUnsafe(56);
  let o = 0;
  buf.writeUInt32LE(ZIP64_EOCD_SIG, o); o += 4;
  buf.writeBigUInt64LE(44n, o); o += 8; // size of remaining record
  buf.writeUInt16LE(VERSION_ZIP64, o); o += 2; // made by
  buf.writeUInt16LE(VERSION_ZIP64, o); o += 2; // needed
  buf.writeUInt32LE(0, o); o += 4; // this disk
  buf.writeUInt32LE(0, o); o += 4; // disk with central directory
  buf.writeBigUInt64LE(BigInt(entries), o); o += 8; // entries on this disk
  buf.writeBigUInt64LE(BigInt(entries), o); o += 8; // total entries
  buf.writeBigUInt64LE(centralSize, o); o += 8;
  buf.writeBigUInt64LE(centralOffset, o); o += 8;
  return buf;
}

function zip64Locator(eocd64Offset) {
  const buf = Buffer.allocUnsafe(20);
  buf.writeUInt32LE(ZIP64_LOCATOR_SIG, 0);
  buf.writeUInt32LE(0, 4); // disk with ZIP64 EOCD
  buf.writeBigUInt64LE(eocd64Offset, 8);
  buf.writeUInt32LE(1, 16); // total disks
  return buf;
}

function eocd(entries, centralSize, centralOffset, zip64) {
  const buf = Buffer.allocUnsafe(22);
  buf.writeUInt32LE(EOCD_SIG, 0);
  buf.writeUInt16LE(0, 4); // disk number
  buf.writeUInt16LE(0, 6); // central directory start disk
  buf.writeUInt16LE(zip64 ? U16_MAX : entries, 8);
  buf.writeUInt16LE(zip64 ? U16_MAX : entries, 10);
  buf.writeUInt32LE(zip64 ? 0xffffffff : Number(centralSize), 12);
  buf.writeUInt32LE(zip64 ? 0xffffffff : Number(centralOffset), 16);
  buf.writeUInt16LE(0, 20); // comment length
  return buf;
}

export async function streamZip(outStream, entries, options = {}) {
  if (!outStream || typeof outStream.write !== "function") {
    throw new TypeError("streamZip requires a writable output stream");
  }
  if (entries == null) {
    throw new TypeError("streamZip requires entries");
  }

  const iterator = typeof entries[Symbol.asyncIterator] === "function"
    ? entries[Symbol.asyncIterator]()
    : typeof entries[Symbol.iterator] === "function"
      ? entries[Symbol.iterator]()
      : null;
  if (!iterator) {
    throw new TypeError("entries must be an async iterable or array");
  }

  const forceZip64 = options.forceZip64 === true;
  const state = {
    closed: false,
    error: null,
    abortWaiters: new Set(),
  };

  let activeRead = null;
  let finished = false;
  let iteratorDone = false;
  let iteratorReturnCalled = false;
  let pendingDestroyError = false;

  function notifyAbort() {
    for (const wake of [...state.abortWaiters]) wake();
    state.abortWaiters.clear();
  }

  function destroyActiveRead() {
    if (activeRead) {
      try {
        activeRead.destroy();
      } catch {
        // Best effort; the read loop handles a destroyed source.
      }
    }
  }

  function onClose() {
    if (finished) return;
    state.closed = true;
    notifyAbort();
    destroyActiveRead();
  }

  function onError(err) {
    if (!state.error) state.error = err;
    notifyAbort();
    destroyActiveRead();
  }

  outStream.on("close", onClose);
  outStream.on("error", onError);

  function writeChunk(buf) {
    if (state.closed) return Promise.resolve(false);
    if (state.error) return Promise.reject(state.error);
    if (outStream.destroyed || outStream.closed || outStream.writableEnded) {
      state.closed = true;
      return Promise.resolve(false);
    }

    let ok;
    try {
      ok = outStream.write(buf);
    } catch (err) {
      if (!state.error) state.error = err;
      return Promise.reject(err);
    }
    if (ok) return Promise.resolve(true);
    if (state.closed) return Promise.resolve(false);
    if (state.error) return Promise.reject(state.error);
    if (outStream.destroyed) {
      state.closed = true;
      return Promise.resolve(false);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        outStream.off("drain", onDrain);
        outStream.off("close", onCloseWait);
        outStream.off("error", onErrorWait);
      };
      const settle = (value, isError) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (isError) reject(value);
        else resolve(value);
      };
      const onDrain = () => settle(true, false);
      const onCloseWait = () => settle(false, false);
      const onErrorWait = (err) => settle(err, true);

      outStream.once("drain", onDrain);
      outStream.once("close", onCloseWait);
      outStream.once("error", onErrorWait);

      // Re-check state in case it changed before the listeners were attached.
      if (state.closed) onCloseWait();
      else if (state.error) onErrorWait(state.error);
      else if (outStream.destroyed || outStream.closed) onCloseWait();
      else if (outStream.writableNeedDrain === false) settle(true, false);
    });
  }

  function nextEntry() {
    if (state.closed) return Promise.resolve(ABORTED);
    if (state.error) return Promise.reject(state.error);

    return new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(ABORTED);
      };
      const cleanup = () => {
        state.abortWaiters.delete(onAbort);
      };

      state.abortWaiters.add(onAbort);

      let nextPromise;
      try {
        nextPromise = Promise.resolve(iterator.next());
      } catch (err) {
        cleanup();
        settled = true;
        reject(err);
        return;
      }

      nextPromise.then(
        (step) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(step);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        },
      );
    });
  }

  function returnIterator() {
    if (iteratorDone || iteratorReturnCalled) return;
    iteratorReturnCalled = true;
    if (typeof iterator.return !== "function") return;
    try {
      const result = iterator.return();
      if (result && typeof result.then === "function") {
        result.then(undefined, () => {});
      }
    } catch {
      // Iterator cleanup errors should not mask the stream outcome.
    }
  }

  let offset = 0n;
  let totalBytes = 0n;
  let entriesWritten = 0;
  let anyZip64 = false;
  const centralRecords = [];

  function partialResult() {
    return { entries: entriesWritten, bytes: Number(totalBytes) };
  }

  try {
    if (outStream.destroyed || outStream.closed) {
      state.closed = true;
      return partialResult();
    }

    while (true) {
      if (state.error) throw state.error;
      if (state.closed) break;

      const step = await nextEntry();
      if (step === ABORTED) break;
      if (step.done) {
        iteratorDone = true;
        break;
      }
      if (state.error) throw state.error;
      if (state.closed) break;

      const entry = step.value;
      if (!entry || typeof entry !== "object") {
        throw new TypeError("ZIP entry must be an object");
      }
      const nameBytes = encodeName(entry.name);
      const size = normalizeSize(entry.size);
      const { time, date } = dosDateTime(entry.mtimeMs);
      const localOffset = offset;
      const zip64 = forceZip64 || size >= U32_MAX || localOffset >= U32_MAX;
      if (zip64) anyZip64 = true;

      const header = localHeader(nameBytes, time, date, size, zip64);
      if (!(await writeChunk(header))) break;
      offset += BigInt(header.length);
      if (state.error) throw state.error;
      if (state.closed) break;

      const readStream = createReadStream(entry.path, { highWaterMark: 1024 * 1024 });
      activeRead = readStream;
      let crc = crcStart();
      let entryBytes = 0n;
      let fileAborted = false;
      let fileError = null;

      try {
        for await (const chunk of readStream) {
          if (state.closed) {
            fileAborted = true;
            break;
          }
          if (state.error) throw state.error;

          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          crc = crcFeed(crc, buf);
          const ok = await writeChunk(buf);
          if (!ok) {
            fileAborted = true;
            break;
          }
          offset += BigInt(buf.length);
          entryBytes += BigInt(buf.length);
          totalBytes += BigInt(buf.length);
        }
      } catch (err) {
        if (state.error) fileError = state.error;
        else if (state.closed) fileAborted = true;
        else fileError = err;
      } finally {
        if (activeRead === readStream) activeRead = null;
        if (fileAborted || fileError || state.closed || state.error) {
          try {
            readStream.destroy();
          } catch {
            // Ignore cleanup failure on a destroyed file stream.
          }
        }
      }

      if (state.error) throw state.error;
      if (fileError) throw fileError;
      if (fileAborted || state.closed) break;

      if (entryBytes !== size) {
        throw new Error(
          `Source size changed for ${entry.name}: expected ${size} bytes, read ${entryBytes}`,
        );
      }

      const finalCrc = crcFinish(crc);
      const descriptor = dataDescriptor(finalCrc, size, zip64);
      if (!(await writeChunk(descriptor))) break;
      offset += BigInt(descriptor.length);

      centralRecords.push({
        nameBytes,
        time,
        date,
        crc: finalCrc,
        size,
        offset: localOffset,
        zip64,
      });
      entriesWritten += 1;
    }

    if (state.error) throw state.error;
    if (state.closed) return partialResult();

    const centralOffset = offset;
    for (const rec of centralRecords) {
      const buf = centralHeader(rec);
      if (!(await writeChunk(buf))) {
        if (state.error) throw state.error;
        return partialResult();
      }
      offset += BigInt(buf.length);
    }

    const centralSize = offset - centralOffset;
    const entryCount = centralRecords.length;
    const needsZip64 =
      forceZip64
      || anyZip64
      || entryCount > U16_MAX
      || totalBytes >= U32_MAX
      || centralOffset >= U32_MAX
      || centralSize >= U32_MAX;

    if (needsZip64) {
      const eocd64Offset = offset;
      const eocd64 = zip64Eocd(entryCount, centralSize, centralOffset);
      if (!(await writeChunk(eocd64))) {
        if (state.error) throw state.error;
        return partialResult();
      }
      offset += BigInt(eocd64.length);

      const locator = zip64Locator(eocd64Offset);
      if (!(await writeChunk(locator))) {
        if (state.error) throw state.error;
        return partialResult();
      }
      offset += BigInt(locator.length);
    }

    const end = eocd(entryCount, centralSize, centralOffset, needsZip64);
    if (!(await writeChunk(end))) {
      if (state.error) throw state.error;
      return partialResult();
    }
    offset += BigInt(end.length);

    if (state.error) throw state.error;
    if (state.closed) return partialResult();

    finished = true;
    return { entries: entriesWritten, bytes: Number(totalBytes) };
  } catch (err) {
    let finalError = err;
    if (state.error) finalError = state.error;

    if (outStream && !outStream.destroyed && !state.error) {
      pendingDestroyError = true;
      try {
        outStream.destroy(finalError);
      } catch {
        // The output may already be gone; rejection still reports the cause.
      }
    }
    throw finalError;
  } finally {
    if (activeRead) destroyActiveRead();
    returnIterator();
    outStream.off("close", onClose);
    outStream.off("error", onError);
    if (pendingDestroyError) {
      // Node emits 'error' asynchronously after destroy(err); keep a sink
      // attached so our deliberate failure cannot become an uncaught event.
      outStream.once("error", () => {});
    }
  }
}
