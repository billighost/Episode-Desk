// Verification for src/theater/zip.mjs.
//
// Builds a temp tree (nested text, zero-byte file, 2 MiB random binary and a
// unicode filename), streams it through streamZip into a real file Writable,
// then validates the bytes with an independent Node ZIP parser, Python's
// zipfile module (testzip + content + extractall) and `unzip -t` when present.
// Also exercises forceZip64 and early output close/abort.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { streamZip } from "../src/theater/zip.mjs";

const LOCAL_SIG = 0x04034b50;
const DESCRIPTOR_SIG = 0x08074b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EXTRA_ID = 0x0001;

function crc32Bytes(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function parseExtraFields(extraBytes) {
  const fields = [];
  let pos = 0;
  while (pos < extraBytes.length) {
    assert.ok(pos + 4 <= extraBytes.length, "truncated extra field header");
    const id = extraBytes.readUInt16LE(pos);
    const len = extraBytes.readUInt16LE(pos + 2);
    assert.ok(pos + 4 + len <= extraBytes.length, "truncated extra field body");
    fields.push({ id, data: extraBytes.subarray(pos + 4, pos + 4 + len) });
    pos += 4 + len;
  }
  assert.equal(pos, extraBytes.length);
  return fields;
}

function parseZipNode(buf, expectedFiles, { expectZip64 }) {
  const expectedMap = new Map(expectedFiles.map((f) => [f.name, f.content]));

  let eocdPos = -1;
  const stopAt = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= stopAt; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocdPos = i;
      break;
    }
  }
  assert.ok(eocdPos >= 0, "EOCD signature not found");
  const eocd = {
    disk: buf.readUInt16LE(eocdPos + 4),
    cdDisk: buf.readUInt16LE(eocdPos + 6),
    entriesDisk: buf.readUInt16LE(eocdPos + 8),
    entriesTotal: buf.readUInt16LE(eocdPos + 10),
    cdSize: buf.readUInt32LE(eocdPos + 12),
    cdOffset: buf.readUInt32LE(eocdPos + 16),
    commentLen: buf.readUInt16LE(eocdPos + 20),
  };
  assert.equal(eocd.disk, 0);
  assert.equal(eocd.cdDisk, 0);
  assert.equal(eocd.commentLen, 0);
  assert.equal(eocdPos + 22, buf.length, "EOCD should be the final record");

  let locator = null;
  let eocd64 = null;
  let entriesTotal = eocd.entriesTotal;
  let cdSize = eocd.cdSize;
  let cdOffset = eocd.cdOffset;

  if (eocdPos >= 20 && buf.readUInt32LE(eocdPos - 20) === ZIP64_LOCATOR_SIG) {
    const locatorPos = eocdPos - 20;
    const offset = buf.readBigUInt64LE(locatorPos + 8);
    locator = {
      position: locatorPos,
      disk: buf.readUInt32LE(locatorPos + 4),
      eocd64Offset: offset,
      totalDisks: buf.readUInt32LE(locatorPos + 16),
    };
    assert.equal(locator.disk, 0);
    assert.equal(locator.totalDisks, 1);

    const zpos = Number(offset);
    assert.ok(zpos >= 0 && zpos + 56 <= locatorPos, "invalid ZIP64 EOCD offset");
    assert.equal(buf.readUInt32LE(zpos), ZIP64_EOCD_SIG);
    eocd64 = {
      position: zpos,
      size: buf.readBigUInt64LE(zpos + 4),
      versionMadeBy: buf.readUInt16LE(zpos + 12),
      versionNeeded: buf.readUInt16LE(zpos + 14),
      disk: buf.readUInt32LE(zpos + 16),
      cdDisk: buf.readUInt32LE(zpos + 20),
      entriesDisk: buf.readBigUInt64LE(zpos + 24),
      entriesTotal: buf.readBigUInt64LE(zpos + 32),
      cdSize: buf.readBigUInt64LE(zpos + 40),
      cdOffset: buf.readBigUInt64LE(zpos + 48),
    };
    assert.equal(eocd64.size, 44n);
    assert.equal(eocd64.versionNeeded, 45);
    assert.equal(eocd64.disk, 0);
    assert.equal(eocd64.cdDisk, 0);
    assert.equal(zpos + 56, locatorPos, "ZIP64 EOCD should sit before locator");
    entriesTotal = Number(eocd64.entriesTotal);
    cdSize = Number(eocd64.cdSize);
    cdOffset = Number(eocd64.cdOffset);
    assert.equal(Number(eocd64.entriesDisk), entriesTotal);
  }

  if (expectZip64) {
    assert.ok(locator && eocd64, "ZIP64 EOCD + locator expected");
    assert.equal(eocd.entriesTotal, 0xffff);
    assert.equal(eocd.entriesDisk, 0xffff);
    assert.equal(eocd.cdSize, 0xffffffff);
    assert.equal(eocd.cdOffset, 0xffffffff);
  } else {
    assert.equal(locator, null, "unexpected ZIP64 locator");
    assert.equal(eocd64, null, "unexpected ZIP64 EOCD");
  }

  assert.equal(entriesTotal, expectedFiles.length, "entry count");
  assert.ok(cdOffset + cdSize <= eocdPos, "central directory fits before EOCD");

  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < entriesTotal; i += 1) {
    assert.ok(pos + 46 <= buf.length, "truncated central directory header");
    assert.equal(buf.readUInt32LE(pos), CENTRAL_SIG, "central header signature");
    const versionMadeBy = buf.readUInt16LE(pos + 4);
    const versionNeeded = buf.readUInt16LE(pos + 6);
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compField = buf.readUInt32LE(pos + 20);
    const uncompField = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const diskStart = buf.readUInt16LE(pos + 34);
    const offsetField = buf.readUInt32LE(pos + 42);
    const nameBytes = buf.subarray(pos + 46, pos + 46 + nameLen);
    const extraBytes = buf.subarray(
      pos + 46 + nameLen,
      pos + 46 + nameLen + extraLen,
    );
    const next = pos + 46 + nameLen + extraLen + commentLen;
    pos = next;

    assert.equal(flags, 0x0808, "central GP flags");
    assert.equal(method, 0, "central method must be STORE");
    assert.equal(diskStart, 0);
    assert.equal(commentLen, 0);
    assert.ok(flags & 0x0800, "UTF-8 flag must be set");

    const fields = parseExtraFields(extraBytes);
    let comp = BigInt(compField);
    let uncomp = BigInt(uncompField);
    let localOffset = BigInt(offsetField);
    const centralZip64 =
      compField === 0xffffffff
      || uncompField === 0xffffffff
      || offsetField === 0xffffffff;

    if (centralZip64) {
      assert.equal(uncompField, 0xffffffff);
      assert.equal(compField, 0xffffffff);
      assert.equal(offsetField, 0xffffffff);
      const z = fields.find((f) => f.id === ZIP64_EXTRA_ID);
      assert.ok(z, "central ZIP64 extra field missing");
      assert.equal(z.data.length, 24, "central ZIP64 extra should hold 3 sizes");
      uncomp = z.data.readBigUInt64LE(0);
      comp = z.data.readBigUInt64LE(8);
      localOffset = z.data.readBigUInt64LE(16);
      assert.equal(versionNeeded, 45);
      assert.equal(versionMadeBy, 45);
      if (expectZip64) assert.ok(true);
    } else {
      assert.equal(versionNeeded, 20);
      assert.equal(versionMadeBy, 20);
      assert.equal(fields.length, 0);
      if (expectZip64) assert.fail("forceZip64 entry was not ZIP64");
    }

    assert.equal(comp, uncomp, "STORE compressed size must equal size");
    const name = nameBytes.toString("utf8");
    entries.push({
      name,
      nameBytes: Buffer.from(nameBytes),
      crc,
      comp,
      uncomp,
      localOffset,
      versionNeeded,
      zip64: centralZip64,
      flags,
      method,
    });
  }
  assert.equal(pos, cdOffset + cdSize, "central directory size mismatch");

  const expectedOrder = expectedFiles.map((f) => f.name);
  assert.deepEqual(entries.map((e) => e.name), expectedOrder, "entry order/names");

  let previousEnd = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const lp = Number(entry.localOffset);
    assert.ok(lp >= previousEnd, "local headers must be in order");
    assert.equal(lp, previousEnd, "no gaps before local header");
    assert.ok(lp + 30 <= cdOffset);
    assert.equal(buf.readUInt32LE(lp), LOCAL_SIG, "local header signature");

    const versionNeeded = buf.readUInt16LE(lp + 4);
    const lFlags = buf.readUInt16LE(lp + 6);
    const lMethod = buf.readUInt16LE(lp + 8);
    const lCrc = buf.readUInt32LE(lp + 14);
    const lCompField = buf.readUInt32LE(lp + 18);
    const lUncompField = buf.readUInt32LE(lp + 22);
    const lNameLen = buf.readUInt16LE(lp + 26);
    const lExtraLen = buf.readUInt16LE(lp + 28);
    const lNameBytes = buf.subarray(lp + 30, lp + 30 + lNameLen);
    const lExtraBytes = buf.subarray(
      lp + 30 + lNameLen,
      lp + 30 + lNameLen + lExtraLen,
    );
    const lFields = parseExtraFields(lExtraBytes);

    assert.equal(lFlags, 0x0808, "local GP flags");
    assert.equal(lMethod, 0);
    assert.equal(lCrc, 0, "local CRC must be zero with data descriptor");
    assert.deepEqual(lNameBytes, entry.nameBytes, "local/central name mismatch");

    if (entry.zip64) {
      assert.equal(versionNeeded, 45);
      assert.equal(lCompField, 0xffffffff);
      assert.equal(lUncompField, 0xffffffff);
      const z = lFields.find((f) => f.id === ZIP64_EXTRA_ID);
      assert.ok(z, "local ZIP64 extra missing");
      assert.equal(z.data.length, 16);
      assert.equal(z.data.readBigUInt64LE(0), entry.uncomp);
      assert.equal(z.data.readBigUInt64LE(8), entry.comp);
    } else {
      assert.equal(versionNeeded, 20);
      assert.equal(lCompField, 0);
      assert.equal(lUncompField, 0);
      assert.equal(lFields.length, 0);
    }

    const dataStart = lp + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + Number(entry.comp);
    assert.ok(dataEnd <= cdOffset, "file data overlaps central directory");
    const data = buf.subarray(dataStart, dataEnd);
    assert.equal(data.length, Number(entry.uncomp));
    assert.equal(crc32Bytes(data), entry.crc, `CRC mismatch for ${entry.name}`);

    const expected = expectedMap.get(entry.name);
    assert.ok(expected, `unexpected entry ${entry.name}`);
    assert.equal(data.length, expected.length, `size mismatch for ${entry.name}`);
    assert.ok(data.equals(expected), `content mismatch for ${entry.name}`);

    const dp = dataEnd;
    assert.equal(buf.readUInt32LE(dp), DESCRIPTOR_SIG, "data descriptor signature");
    const descCrc = buf.readUInt32LE(dp + 4);
    let descComp;
    let descUncomp;
    let descLen;
    if (entry.zip64) {
      descComp = buf.readBigUInt64LE(dp + 8);
      descUncomp = buf.readBigUInt64LE(dp + 16);
      descLen = 24;
    } else {
      descComp = BigInt(buf.readUInt32LE(dp + 8));
      descUncomp = BigInt(buf.readUInt32LE(dp + 12));
      descLen = 16;
    }
    assert.equal(descCrc, entry.crc, `descriptor CRC mismatch for ${entry.name}`);
    assert.equal(descComp, entry.comp);
    assert.equal(descUncomp, entry.uncomp);

    previousEnd = dp + descLen;
    if (expected.length === 0) {
      assert.equal(entry.crc, 0);
      assert.equal(entry.uncomp, 0n);
    }
  }
  assert.equal(previousEnd, cdOffset, "unexpected bytes before central directory");

  return { entries, eocd, eocd64, locator };
}

async function writeZip(zipPath, entries, options = {}) {
  const fd = openSync(zipPath, "w");
  let fdClosed = false;
  const closeFd = () => {
    if (!fdClosed) {
      fdClosed = true;
      closeSync(fd);
    }
  };

  let drainEvents = 0;
  let bytesAccepted = 0;
  const out = new Writable({
    highWaterMark: 16 * 1024,
    write(chunk, _encoding, callback) {
      try {
        let offset = 0;
        while (offset < chunk.length) {
          offset += writeSync(fd, chunk, offset, chunk.length - offset);
        }
        bytesAccepted += chunk.length;
        setImmediate(callback);
      } catch (err) {
        callback(err);
      }
    },
    final(callback) {
      try {
        closeFd();
        callback();
      } catch (err) {
        callback(err);
      }
    },
    destroy(err, callback) {
      try {
        closeFd();
      } catch {
        // ignore close errors while tearing down
      }
      callback(err);
    },
  });
  out.on("drain", () => {
    drainEvents += 1;
  });

  const result = await streamZip(out, entries, options);
  await new Promise((resolve, reject) => {
    out.once("finish", resolve);
    out.once("error", reject);
    out.end();
  });
  return { result, drainEvents, bytesAccepted };
}

const PY_VERIFY = `
import json, os, sys, zipfile

zip_path, manifest_path, extract_dir = sys.argv[1:4]
with open(manifest_path, "r", encoding="utf-8") as fh:
    manifest = json.load(fh)
expected = manifest["entries"]
want_zip64 = bool(manifest.get("zip64"))
expected_names = [e["name"] for e in expected]

with zipfile.ZipFile(zip_path, "r") as zf:
    bad = zf.testzip()
    if bad is not None:
        raise SystemExit("testzip() failed at %r" % (bad,))
    names = zf.namelist()
    if names != expected_names:
        raise SystemExit("namelist mismatch: %r != %r" % (names, expected_names))
    for e in expected:
        info = zf.getinfo(e["name"])
        if info.compress_type != zipfile.ZIP_STORED:
            raise SystemExit("not STORED: %r" % (e["name"],))
        if (info.flag_bits & 0x0808) != 0x0808:
            raise SystemExit("flags mismatch for %r: 0x%x" % (e["name"], info.flag_bits))
        if info.file_size != e["size"] or info.compress_size != e["size"]:
            raise SystemExit("size mismatch for %r" % (e["name"],))
        if info.extract_version != (45 if want_zip64 else 20):
            raise SystemExit("extract_version %d for %r" % (info.extract_version, e["name"]))
        data = zf.read(e["name"])
        with open(e["source"], "rb") as sfh:
            source = sfh.read()
        if data != source:
            raise SystemExit("content mismatch for %r" % (e["name"],))
    zf.extractall(extract_dir)

os.makedirs(extract_dir, exist_ok=True)
for e in expected:
    dest = os.path.join(extract_dir, *e["name"].split("/"))
    if not os.path.isfile(dest):
        raise SystemExit("missing extracted file: %r" % (e["name"],))
    with open(dest, "rb") as fh:
        got = fh.read()
    with open(e["source"], "rb") as fh:
        source = fh.read()
    if got != source:
        raise SystemExit("extracted content mismatch for %r" % (e["name"],))

print(
    "python zipfile ok: %d entries, testzip=None, names/ex-direct/extractall content match%s"
    % (len(names), " (zip64)" if want_zip64 else "")
)
`;

function runPythonVerify(zipPath, manifestPath, extractDir) {
  const result = spawnSync(
    "python",
    ["-I", "-c", PY_VERIFY, zipPath, manifestPath, extractDir],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `python zipfile verification failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

function runUnzipTest(zipPath) {
  const result = spawnSync("unzip", ["-t", path.basename(zipPath)], {
    cwd: path.dirname(zipPath),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    if (result.error.code === "ENOENT") return { available: false };
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `unzip -t failed (exit ${result.status}):\n${result.stdout}\n${result.stderr}`,
    );
  }
  const combined = `${result.stdout}\n${result.stderr}`.trim();
  const summary = combined.split(/\r?\n/).filter(Boolean).pop() || "ok";
  return { available: true, output: summary, full: combined };
}

function makeArchiveChecks(tmpDir, expectedFiles, zipPath, entries, options, label) {
  const manifestPath = path.join(tmpDir, `${label}-manifest.json`);
  const extractDir = path.join(tmpDir, `${label}-extracted`);
  writeFileSync(
    manifestPath,
    JSON.stringify({
      zip64: options.forceZip64 === true,
      entries: expectedFiles.map((f) => ({
        name: f.name,
        source: f.sourcePath,
        size: f.content.length,
      })),
    }),
    "utf8",
  );
  mkdirSync(extractDir, { recursive: true });
  return { manifestPath, extractDir };
}

async function testAbort(tmpDir, entries) {
  let acceptedBytes = 0;
  let closeEmitted = false;
  let closeRequested = false;

  const out = new Writable({
    highWaterMark: 1024,
    write(chunk, _encoding, callback) {
      acceptedBytes += chunk.length;
      callback();
      if (!closeRequested && acceptedBytes >= 128 * 1024) {
        closeRequested = true;
        process.nextTick(() => out.destroy());
      }
    },
  });
  out.on("close", () => {
    closeEmitted = true;
  });

  let pulled = 0;
  let generatorFinally = false;
  const unhandled = [];
  const onUnhandled = (reason) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);

  async function* sourceEntries() {
    try {
      for (const entry of entries) {
        pulled += 1;
        yield entry;
      }
    } finally {
      generatorFinally = true;
    }
  }

  let result = null;
  let error = null;
  try {
    result = await Promise.race([
      streamZip(out, sourceEntries()),
      new Promise((_, reject) => {
        const timer = setTimeout(
          () => reject(new Error("abort test timed out waiting for streamZip")),
          5000,
        );
        timer.unref?.();
      }),
    ]);
  } catch (err) {
    error = err;
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(error, null, `streamZip should stop cleanly on close: ${error}`);
  assert.ok(closeEmitted && out.destroyed, "output stream should be closed");
  assert.ok(result && typeof result.entries === "number" && typeof result.bytes === "number");
  assert.ok(pulled < entries.length, `iterator kept going (${pulled}/${entries.length})`);
  assert.equal(unhandled.length, 0, `unhandled rejections: ${unhandled.map(String).join("; ")}`);
  assert.ok(generatorFinally, "source iterator was not returned/cleaned up");
  return { result, pulled, acceptedBytes };
}

async function testMissingSource(tmpDir, firstEntry) {
  const out = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const missingPath = path.join(tmpDir, "definitely-missing.bin");
  const missingEntry = {
    name: "missing/definitely-missing.bin",
    path: missingPath,
    size: 1234,
    mtimeMs: Date.now(),
  };

  let error = null;
  try {
    await streamZip(out, [firstEntry, missingEntry]);
  } catch (err) {
    error = err;
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(error, "missing source should reject");
  assert.ok(
    error.code === "ENOENT" || /ENOENT|no such file/i.test(String(error.message)),
    `unexpected error: ${error}`,
  );
  assert.ok(out.destroyed, "output stream should be destroyed after source failure");
}

async function main() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "episode-desk-zip-"));
  try {
    const specs = [
      {
        name: "notes/hello.txt",
        content: Buffer.from("Firn Theater zip smoke test\nline two — café\n", "utf8"),
      },
      {
        name: "empty/zero-byte.bin",
        content: Buffer.alloc(0),
      },
      {
        name: "media/random-2mb.bin",
        content: randomBytes(2 * 1024 * 1024 + 137),
      },
      {
        name: "media/épisode 01 — café.mp4",
        content: Buffer.concat([
          Buffer.from("fake-mp4-"),
          randomBytes(96 * 1024 + 33),
        ]),
      },
    ];

    const expectedFiles = specs.map((spec) => {
      const sourcePath = path.join(tmpDir, ...spec.name.split("/"));
      mkdirSync(path.dirname(sourcePath), { recursive: true });
      writeFileSync(sourcePath, spec.content);
      const st = statSync(sourcePath);
      return {
        name: spec.name,
        sourcePath,
        content: spec.content,
        entry: {
          name: spec.name,
          path: sourcePath,
          size: st.size,
          mtimeMs: st.mtimeMs,
        },
      };
    });
    const entries = expectedFiles.map((f) => f.entry);
    const totalBytes = specs.reduce((sum, spec) => sum + spec.content.length, 0);

    const normalZip = path.join(tmpDir, "zip-normal.zip");
    const normal = await writeZip(normalZip, entries);
    assert.equal(normal.result.entries, entries.length);
    assert.equal(normal.result.bytes, totalBytes);
    assert.ok(normal.drainEvents > 0, "expected backpressure drain events");
    assert.ok(normal.bytesAccepted > normal.result.bytes);

    const normalBuf = readFileSync(normalZip);
    const normalParsed = parseZipNode(normalBuf, specs, { expectZip64: false });
    console.log(
      `Node ZIP parser: ok (${normalParsed.entries.length} entries, flags=0x0808, STORE, CRC/data descriptors/local offsets match, drain events=${normal.drainEvents})`,
    );

    const normalPy = makeArchiveChecks(
      tmpDir,
      expectedFiles,
      normalZip,
      entries,
      {},
      "normal",
    );
    console.log(runPythonVerify(normalZip, normalPy.manifestPath, normalPy.extractDir));

    const normalUnzip = runUnzipTest(normalZip);
    if (normalUnzip.available) {
      console.log(`unzip -t: ok (${normalUnzip.output})`);
    } else {
      console.log("unzip -t: skipped (unzip not available)");
    }

    const zip64Zip = path.join(tmpDir, "zip64-force.zip");
    const zip64 = await writeZip(zip64Zip, entries, { forceZip64: true });
    assert.equal(zip64.result.entries, entries.length);
    assert.equal(zip64.result.bytes, totalBytes);
    const zip64Buf = readFileSync(zip64Zip);
    const zip64Parsed = parseZipNode(zip64Buf, specs, { expectZip64: true });
    assert.ok(zip64Parsed.locator && zip64Parsed.eocd64);
    assert.ok(zip64Parsed.entries.every((e) => e.zip64));
    console.log(
      `Node ZIP parser: ok (forceZip64: version=45, local sizes=0xFFFFFFFF + ZIP64 extra, 8-byte descriptors, central ZIP64 extra, ZIP64 EOCD + locator, ${zip64Parsed.entries.length} entries)`,
    );

    const zip64Py = makeArchiveChecks(
      tmpDir,
      expectedFiles,
      zip64Zip,
      entries,
      { forceZip64: true },
      "zip64",
    );
    console.log(runPythonVerify(zip64Zip, zip64Py.manifestPath, zip64Py.extractDir));

    const zip64Unzip = runUnzipTest(zip64Zip);
    if (zip64Unzip.available) {
      console.log(`unzip -t (forceZip64): ok (${zip64Unzip.output})`);
    } else {
      console.log("unzip -t (forceZip64): skipped (unzip not available)");
    }

    const abort = await testAbort(tmpDir, entries);
    console.log(
      `Abort on output close: ok (entriesWritten=${abort.result.entries}, bytes=${abort.result.bytes}, iterated=${abort.pulled}/${entries.length}, source closed, no unhandled rejections)`,
    );

    await testMissingSource(tmpDir, entries[0]);
    console.log("Missing source error: ok (output destroyed with ENOENT, streamZip rejected)");

    console.log("PASS checks/zip-verify.mjs");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("FAIL checks/zip-verify.mjs");
  console.error(err);
  process.exitCode = 1;
});
