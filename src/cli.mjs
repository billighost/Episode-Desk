#!/usr/bin/env node
// Upgrade #72: full v3 parity CLI. Supports anime episodes/ranges, Movies &
// Series with seasons and subtitle tracks, quality/audio/fallback flags,
// lossless .mkv muxing, and a live terminal progress bar.
//
// Examples:
//   node src/cli.mjs "Hunter x Hunter (2011)" 1-12 --quality 1080 --audio sub
//   node src/cli.mjs "Breaking Bad S5" --provider movies --season 5 --episodes 1-3 --sub es --mux
//   node src/cli.mjs "El Camino: A Breaking Bad Movie" --provider movies --movie --sub en
import path from "node:path";
import { defaults, downloadDir, runDownload } from "./runner.mjs";
import { runMovieDownload, validateMovieJob } from "./movies-runner.mjs";
import { parseEpisodes } from "./episodes.mjs";
import { detectFfmpeg } from "./save-video.mjs";
import { createBraveSession } from "./brave-session.mjs";

function usage() {
  console.log(`Episode Desk CLI

Usage:
  node src/cli.mjs <title> [episodes] [options]

Options:
  --provider <anime|movies>   Source provider (default: anime)
  --episodes, -e <expr>       Episode or range expression, e.g. "1-12, 15"
  --season, -s <n>            Season number for Movies & Series
  --movie                     Treat the title as a standalone movie
  --quality, -q <p>           2160 | 1080 | 720 | 480 | 360 (default: 1080)
  --audio, -a <sub|dub>       Anime audio track (default: sub)
  --sub <lang[,lang]>         Subtitle languages (movies); "none" to disable
  --mux                       Embed subtitles in a lossless .mkv (ffmpeg)
  --no-fallback               Require the exact resolution
  --acceleration <mode>       off | balanced | turbo (default: balanced)
  --folder, -o <path>         Destination folder (default: Downloads/Episode Desk)
  --detail-path <path>        VideoDownloader detailPath (movies)
  --subject-id <id>           VideoDownloader subjectId (movies)
  --search-query <text>       Override the site search query
  --help, -h                  Show this help

Environment:
  FFMPEG_PATH                 ffmpeg binary for --mux
  BRAVE_PATH                  Browser executable for browser-backed providers`);
}

function parseArgs(argv) {
  const opts = {
    provider: "anime",
    episodes: "",
    season: 0,
    movie: false,
    quality: defaults.quality,
    audio: defaults.audio,
    subs: null,
    mux: false,
    fallback: true,
    folder: downloadDir,
    detailPath: "",
    subjectId: "",
    searchQuery: "",
    acceleration: "balanced",
    help: false,
  };
  const positional = [];
  const valueFlags = new Set([
    "--provider",
    "--episodes",
    "-e",
    "--season",
    "-s",
    "--quality",
    "-q",
    "--audio",
    "--acceleration",
    "-a",
    "--sub",
    "--folder",
    "-o",
    "--detail-path",
    "--subject-id",
    "--search-query",
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--movie") opts.movie = true;
    else if (arg === "--mux") opts.mux = true;
    else if (arg === "--no-fallback") opts.fallback = false;
    else if (valueFlags.has(arg)) {
      const val = argv[++i];
      if (val === undefined) throw Error(`Missing value for ${arg}`);
      switch (arg) {
        case "--provider":
          opts.provider = val.toLowerCase();
          break;
        case "--episodes":
        case "-e":
          opts.episodes = val;
          break;
        case "--season":
        case "-s":
          opts.season = Math.max(0, Math.trunc(Number(val) || 0));
          break;
        case "--quality":
        case "-q":
          opts.quality = Number(val);
          break;
        case "--acceleration":
          opts.acceleration = ["off", "balanced", "turbo"].includes(val.toLowerCase())
            ? val.toLowerCase()
            : "balanced";
          break;
        case "--audio":
        case "-a":
          opts.audio = val.toLowerCase();
          break;
        case "--sub":
          opts.subs = val;
          break;
        case "--folder":
        case "-o":
          opts.folder = path.resolve(val);
          break;
        case "--detail-path":
          opts.detailPath = val;
          break;
        case "--subject-id":
          opts.subjectId = val;
          break;
        case "--search-query":
          opts.searchQuery = val;
          break;
      }
    } else if (arg.startsWith("-")) {
      throw Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (!["anime", "movies"].includes(opts.provider)) {
    throw Error("--provider must be anime or movies.");
  }
  const title = positional[0] || defaults.title;
  if (!opts.episodes && positional[1]) opts.episodes = positional[1];
  if (positional[2] && opts.quality === defaults.quality) {
    opts.quality = Number(positional[2]);
  }
  return { opts, title };
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return "0 MB";
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + " GB";
  return (n / 1048576).toFixed(1) + " MB";
}

function makeProgressPrinter() {
  let lastLen = 0;
  let lastAt = 0;
  const isTty = Boolean(process.stdout.isTTY);
  return (progress) => {
    if (!progress || !isTty) return;
    const now = Date.now();
    if (now - lastAt < 120) return;
    lastAt = now;
    const pct = progress.percent != null ? progress.percent : 0;
    const width = 24;
    const filled = Math.round((pct / 100) * width);
    const bar = "█".repeat(filled) + "░".repeat(width - filled);
    const speed = progress.bytesPerSec
      ? ` ${formatBytes(progress.bytesPerSec)}/s`
      : "";
    const eta = progress.etaSeconds ? ` ETA ${progress.etaSeconds}s` : "";
    const line = `  [${bar}] ${String(pct).padStart(3)}% ${formatBytes(
      progress.receivedBytes,
    )}${progress.totalBytes ? "/" + formatBytes(progress.totalBytes) : ""}${speed}${eta}`;
    process.stdout.write("\r" + line.padEnd(lastLen));
    lastLen = line.length;
  };
}

function subtitleSelections(raw) {
  if (!raw) return null;
  const parts = String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length || parts[0].toLowerCase() === "none") return [];
  return parts.map((lang) => ({
    lang: lang.toLowerCase(),
    label: lang,
  }));
}

async function runAnime(title, opts, signal, onProgress) {
  const episodes = parseEpisodes(opts.episodes || String(defaults.episode));
  if (!episodes.length) throw Error("Enter at least one episode.");
  const session = createBraveSession();
  const files = [];
  try {
    for (const episode of episodes) {
      console.log(`\n▶ ${title} — Episode ${episode} (${opts.quality}p ${opts.audio})`);
      const file = await runDownload(
        {
          title,
          episode,
          quality: opts.quality,
          audio: opts.audio,
          fallback: opts.fallback,
        },
        {
          signal,
          braveSession: session,
          destination: path.join(opts.folder, title),
          onStep: (_, text) => console.log("  " + text),
          onProgress,
        },
      );
      files.push(file);
      console.log("  Saved " + file.path);
    }
  } finally {
    await session.disconnect().catch(() => {});
  }
  return files;
}

async function runMovies(title, opts, signal, onProgress) {
  const subtitles = subtitleSelections(opts.subs);
  const ffmpeg = opts.mux ? await detectFfmpeg() : false;
  if (opts.mux && !ffmpeg) {
    console.warn("  ffmpeg was not found; keeping sidecar .srt files.");
  }
  const base = {
    provider: "movies",
    title,
    isMovie: opts.movie,
    season: opts.movie ? 0 : opts.season,
    quality: opts.quality,
    fallback: opts.fallback,
    muxSubtitles: Boolean(opts.mux && ffmpeg),
    detailPath: opts.detailPath,
    subjectId: opts.subjectId,
    searchQuery: opts.searchQuery || title,
    ...(subtitles
      ? { subtitles, subtitleLang: subtitles[0]?.lang ?? null, subtitleLabel: subtitles[0]?.label ?? null }
      : {}),
  };
  const episodes = opts.movie
    ? [1]
    : parseEpisodes(opts.episodes || "1");
  if (!episodes.length) throw Error("Enter at least one episode.");
  const session = createBraveSession();
  const files = [];
  try {
    for (const episode of episodes) {
      const job = { ...base, episode, batchEpisodes: episodes };
      validateMovieJob(job);
      console.log(
        `\n▶ ${title}${opts.movie ? "" : ` — ${opts.season ? `Season ${opts.season} ` : ""}Episode ${episode}`} (${opts.quality}p)`,
      );
      const file = await runMovieDownload(job, {
        acceleration: opts.acceleration || "balanced",
        signal,
        destination: opts.folder,
        braveSession: session,
        onStep: (_, text) => console.log("  " + text),
        onProgress,
        ...(ffmpeg ? { ffmpegBin: process.env.FFMPEG_PATH || "ffmpeg" } : {}),
      });
      files.push(file);
      console.log("  Saved " + file.path);
    }
  } finally {
    await session.disconnect().catch(() => {});
  }
  return files;
}

const { opts, title } = parseArgs(process.argv.slice(2));
if (opts.help) {
  usage();
  process.exit(0);
}

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
const onProgress = makeProgressPrinter();

try {
  const files =
    opts.provider === "movies"
      ? await runMovies(title, opts, controller.signal, onProgress)
      : await runAnime(title, opts, controller.signal, onProgress);
  if (process.stdout.isTTY) process.stdout.write("\n");
  console.log(
    `\nDone — ${files.length} ${files.length === 1 ? "file" : "files"} saved to ${opts.folder}`,
  );
} catch (err) {
  if (process.stdout.isTTY) process.stdout.write("\n");
  console.error(controller.signal.aborted ? "Cancelled." : err.message);
  process.exitCode = 1;
}
