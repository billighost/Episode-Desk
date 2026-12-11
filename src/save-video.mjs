import { constants } from "node:fs";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  open,
  rm,
  stat,
} from "node:fs/promises";
import path from "node:path";
export async function saveVideo({
  destination,
  title,
  episode,
  quality = null,
  audio = null,
  signal,
  write,
}) {
  await mkdir(destination, { recursive: true });
  const temp = await mkdtemp(path.join(destination, ".partial-"));
  try {
    const partialFile = path.join(temp, "transfer");
    await write(partialFile);
    const size = (await stat(partialFile)).size;
    const fd = await open(partialFile, "r");
    const header = Buffer.alloc(32);
    try {
      await fd.read(header, 0, header.length, 0);
    } finally {
      await fd.close();
    }
    const ext =
      header.toString("ascii", 4, 8) === "ftyp"
        ? "mp4"
        : header.readUInt32BE(0) === 0x1a45dfa3
          ? "mkv"
          : null;
    if (!ext || size < 32)
      throw Error(
        "The downloaded file was not a recognized MP4 or Matroska video.",
      );
    const base =
      title
        .normalize("NFKC")
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
        .slice(0, 120) +
      " - E" +
      episode +
      (quality ? " - " + quality + "p " + audio : "");
    for (let n = 1; ; n++) {
      signal.throwIfAborted();
      const filename = base + (n === 1 ? "" : " (" + n + ")") + "." + ext;
      const file = path.join(destination, filename);
      try {
        try {
          await link(partialFile, file);
        } catch (err) {
          if (!["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS"].includes(err.code))
            throw err;
          await copyFile(partialFile, file, constants.COPYFILE_EXCL);
        }
        return {
          filename,
          path: file,
          bytes: size,
          quality,
          audio,
        };
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
