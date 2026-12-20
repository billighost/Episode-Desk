import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ISO_639_MAP = {
  en: "eng",
  es: "spa",
  fr: "fra",
  de: "deu",
  it: "ita",
  pt: "por",
  ru: "rus",
  ar: "ara",
  hi: "hin",
  id: "ind",
  ms: "msa",
  vi: "vie",
  tr: "tur",
  th: "tha",
  zh: "zho",
  ja: "jpn",
  fil: "fil",
  ur: "urd",
  fa: "fas",
  bn: "ben",
  pa: "pan",
  sw: "swa",
};

let cachedFfmpegPromise = null;

export function detectFfmpeg(ffmpegBin = process.env.FFMPEG_PATH || "ffmpeg") {
  if (ffmpegBin === (process.env.FFMPEG_PATH || "ffmpeg") && cachedFfmpegPromise) {
    return cachedFfmpegPromise;
  }
  const check = execFileAsync(ffmpegBin, ["-version"], {
    timeout: 4000,
    windowsHide: true,
  })
    .then(() => true)
    .catch(() => false);
  if (ffmpegBin === (process.env.FFMPEG_PATH || "ffmpeg")) {
    cachedFfmpegPromise = check;
  }
  return check;
}

async function linkOrCopyExclusive(src, dest) {
  try {
    await link(src, dest);
  } catch (err) {
    if (!["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS", "EXDEV"].includes(err.code))
      throw err;
    await copyFile(src, dest, constants.COPYFILE_EXCL);
  }
}

export function cleanMediaTitle(rawTitle, { stripSeasonSuffix = false } = {}) {
  let text = String(rawTitle || "")
    .normalize("NFKC")
    .trim();

  if (stripSeasonSuffix) {
    const stripped = text
      .replace(
        /\s+(?:S\d{1,2}(?:\s*[-–]\s*S?\d{1,2})?|Season\s+\d{1,2}(?:\s*[-–]\s*\d{1,2})?)$/i,
        "",
      )
      .trim();
    if (stripped) text = stripped;
  }

  const sanitized = text
    .replace(/:\s+/g, " - ")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 120)
    .trim();

  if (!sanitized) return "Untitled";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(sanitized)
    ? "_" + sanitized
    : sanitized;
}

function cleanSubtitleDescriptor(subtitle) {
  const raw = String(subtitle?.label || subtitle?.lang || "Subtitles")
    .normalize("NFKC")
    .trim();
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 40)
    .trim();
  return cleaned || "Subtitles";
}

async function inspectContainerExt(filePath) {
  const fd = await open(filePath, "r");
  const header = Buffer.alloc(32);
  try {
    await fd.read(header, 0, header.length, 0);
  } finally {
    await fd.close();
  }
  if (header.toString("ascii", 4, 8) === "ftyp") return "mp4";
  if (header.readUInt32BE(0) === 0x1a45dfa3) return "mkv";
  return null;
}

// Upgrade #69: WebVTT → SRT so Smart-TV/USB players get a format they accept.
// Timestamps become comma-separated and cue settings/notes are dropped.
async function convertVttToSrt(vttPath) {
  const raw = await readFile(vttPath, "utf8");
  if (!/^﻿?WEBVTT/.test(raw.trimStart())) return null;
  const body = raw.replace(/^﻿/, "").replace(/^WEBVTT[^\n]*\n+/, "");
  const blocks = body.split(/\r?\n\r?\n+/);
  const out = [];
  let index = 1;
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).filter(Boolean);
    if (!lines.length) continue;
    if (/^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const timeLine = lines.find((l) => l.includes("-->"));
    if (!timeLine) continue;
    const [fromRaw, restRaw] = timeLine.split("-->");
    const toRaw = restRaw.split(/\s+/)[0];
    const fix = (t) =>
      t.trim().replace(/(\d{2}:\d{2}:\d{2})\.(\d{3})/, "$1,$2");
    const text = lines.slice(lines.indexOf(timeLine) + 1).join("\n").trim();
    if (!text) continue;
    out.push(`${index++}\n${fix(fromRaw)} --> ${fix(toRaw)}\n${text}`);
  }
  return out.length ? out.join("\n\n") + "\n" : null;
}

export async function saveVideo({
  destination,
  title,
  episode,
  season = null,
  isMovie = false,
  quality = null,
  audio = null,
  subtitle = null,
  subtitles = null,
  muxSubtitles = false,
  ffmpegBin = process.env.FFMPEG_PATH || "ffmpeg",
  signal,
  write,
}) {
  await mkdir(destination, { recursive: true });
  const temp = await mkdtemp(path.join(destination, ".partial-"));
  try {
    const partialFile = path.join(temp, "transfer");
    await write(partialFile);
    let size = (await stat(partialFile)).size;
    let ext = await inspectContainerExt(partialFile);
    if (!ext || size < 32)
      throw Error(
        "The downloaded file was not a recognized MP4 or Matroska video.",
      );

    const requestedSubs = Array.isArray(subtitles)
      ? subtitles.filter(Boolean)
      : subtitle
        ? [subtitle]
        : [];

    const preparedSubs = [];
    const seenDescriptors = new Set();
    for (let i = 0; i < requestedSubs.length; i++) {
      const subSpec = requestedSubs[i];
      if (!subSpec || typeof subSpec.write !== "function") continue;
      const rawExt = subSpec.ext === "vtt" ? "vtt" : "srt";
      const subTempPath = path.join(temp, `transfer-sub-${i}.${rawExt}`);
      await subSpec.write(subTempPath);
      const subSize = (await stat(subTempPath)).size;
      if (subSize <= 0) continue;
      // Upgrade #69: Smart-TV players need clean .srt with a UTF-8 BOM-free
      // body, so VTT is converted rather than saved raw.
      let subExt = rawExt;
      if (rawExt === "vtt") {
        try {
          const converted = await convertVttToSrt(subTempPath);
          if (converted) {
            const srtPath = path.join(temp, `transfer-sub-${i}.srt`);
            await writeFile(srtPath, converted, "utf8");
            preparedSubs.push({
              tempPath: srtPath,
              bytes: Buffer.byteLength(converted, "utf8"),
              ext: "srt",
              descriptor: cleanSubtitleDescriptor(subSpec),
              lang: subSpec.lang || null,
              label: subSpec.label || subSpec.lang || "Subtitle",
            });
            continue;
          }
        } catch {}
      }
      let descriptor = cleanSubtitleDescriptor(subSpec);
      if (seenDescriptors.has(descriptor.toLowerCase())) {
        descriptor = `${descriptor}-${i + 1}`;
      }
      seenDescriptors.add(descriptor.toLowerCase());
      preparedSubs.push({
        tempPath: subTempPath,
        bytes: subSize,
        ext: subExt,
        descriptor,
        lang: subSpec.lang || null,
        label: subSpec.label || subSpec.lang || "Subtitle",
      });
    }

    let finalSourceFile = partialFile;
    let muxed = false;

    // Upgrade #9: Optional 1-second lossless soft-sub muxing into .mkv via ffmpeg -c copy
    if (muxSubtitles && preparedSubs.length > 0 && (await detectFfmpeg(ffmpegBin))) {
      signal?.throwIfAborted();
      const muxedTempPath = path.join(temp, "muxed.mkv");
      const args = ["-y", "-hide_banner", "-loglevel", "error", "-i", partialFile];
      for (const ps of preparedSubs) {
        args.push("-i", ps.tempPath);
      }
      args.push("-map", "0:v", "-map", "0:a?");
      for (let i = 0; i < preparedSubs.length; i++) {
        args.push("-map", `${i + 1}:0`);
      }
      args.push("-c", "copy", "-c:s", "srt");
      for (let i = 0; i < preparedSubs.length; i++) {
        const ps = preparedSubs[i];
        args.push(`-metadata:s:s:${i}`, `title=${ps.label}`);
        const code = String(ps.lang || "").toLowerCase();
        const iso = ISO_639_MAP[code] || (/^[a-z]{3}$/.test(code) ? code : null);
        if (iso) {
          args.push(`-metadata:s:s:${i}`, `language=${iso}`);
        }
      }
      args.push("-disposition:s:0", "default", muxedTempPath);

      try {
        await execFileAsync(ffmpegBin, args, {
          timeout: 90000,
          windowsHide: true,
          signal,
        });
        const muxExt = await inspectContainerExt(muxedTempPath);
        const muxSize = (await stat(muxedTempPath)).size;
        if (muxExt === "mkv" && muxSize >= 32) {
          finalSourceFile = muxedTempPath;
          ext = "mkv";
          size = muxSize;
          muxed = true;
        }
      } catch (muxErr) {
        if (signal?.aborted) throw muxErr;
        // Graceful fallback: keep original MP4 + sidecar SRTs if ffmpeg muxing fails
      }
    }

    const hasSeason =
      !isMovie &&
      season != null &&
      Number.isSafeInteger(Number(season)) &&
      Number(season) > 0;

    const cleanTitle = cleanMediaTitle(title, {
      stripSeasonSuffix: hasSeason,
    });

    const epPart = isMovie
      ? ""
      : hasSeason
        ? ` - Season ${Number(season)} Episode ${episode}`
        : ` - Episode ${episode}`;

    const audioLabel =
      audio === "dub"
        ? "Dub"
        : audio === "sub"
          ? "Sub"
          : audio
            ? String(audio).trim()
            : "";

    const formatPart = quality
      ? audioLabel
        ? ` (${quality}p ${audioLabel})`
        : ` (${quality}p)`
      : audioLabel
        ? ` (${audioLabel})`
        : "";

    const base = cleanTitle + epPart + formatPart;

    for (let n = 1; ; n++) {
      signal.throwIfAborted();
      const suffix = n === 1 ? "" : " (" + n + ")";
      const stem = base + suffix;
      const filename = stem + "." + ext;
      const file = path.join(destination, filename);
      try {
        await linkOrCopyExclusive(finalSourceFile, file);

        const savedSubtitles = [];
        for (const ps of preparedSubs) {
          const subFilename = `${stem}.${ps.descriptor}.${ps.ext}`;
          const subPath = path.join(destination, subFilename);
          try {
            await linkOrCopyExclusive(ps.tempPath, subPath);
          } catch (subErr) {
            if (subErr.code === "EEXIST") {
              await copyFile(ps.tempPath, subPath);
            } else {
              throw subErr;
            }
          }
          savedSubtitles.push({
            filename: subFilename,
            path: subPath,
            bytes: ps.bytes,
            lang: ps.lang,
            label: ps.label,
          });
        }

        const primarySubtitle = savedSubtitles[0] || null;
        return {
          filename,
          path: file,
          bytes: size,
          quality,
          audio,
          ...(muxed ? { muxed: true } : {}),
          ...(primarySubtitle ? { subtitle: primarySubtitle } : {}),
          ...(savedSubtitles.length > 0 ? { subtitles: savedSubtitles } : {}),
        };
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
