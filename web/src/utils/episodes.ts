import type { QueueStatus } from "../types/queue";

const ACTIVE_STATUSES: ReadonlySet<QueueStatus> = new Set([
  "running",
  "verification",
  "cancelling",
  "manual",
  "importing",
]);

export function isActiveJob(status: QueueStatus): boolean {
  return ACTIVE_STATUSES.has(status);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
  if (bytesPerSec < 1048576) return `${Math.round(bytesPerSec / 1024)} KB/s`;
  return `${(bytesPerSec / 1048576).toFixed(1)} MB/s`;
}

export function formatEta(etaSeconds: number | null | undefined): string {
  if (etaSeconds == null || !Number.isFinite(etaSeconds) || etaSeconds <= 0) {
    return "";
  }
  const sec = Math.ceil(etaSeconds);
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins < 60) {
    return remSec > 0 ? `${mins}m ${String(remSec).padStart(2, "0")}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return `${hrs}h ${String(remMin).padStart(2, "0")}m`;
}

export function sanitizeFolderName(title: string): string {
  const cleaned =
    title
      .normalize("NFKC")
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .replace(/[. ]+$/g, "")
      .slice(0, 100) || "Series";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(cleaned)
    ? `_${cleaned}`
    : cleaned;
}

export interface ParsedEpisodeResult {
  episodes: number[];
  set: Set<number>;
  error: string;
}

export function parseEpisodeExpression(
  input: string,
  allowedNumbers?: ReadonlySet<number>,
): ParsedEpisodeResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { episodes: [], set: new Set(), error: "" };
  }
  const set = new Set<number>();
  const parts = trimmed.split(",");
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    const match = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(part);
    if (!match) {
      return {
        episodes: [],
        set: new Set(),
        error: "Use episode numbers or ranges like 1–12, 15.",
      };
    }
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > 99999) {
      return {
        episodes: [],
        set: new Set(),
        error: "Use ascending episode numbers.",
      };
    }
    if (end - start >= 500) {
      return {
        episodes: [],
        set: new Set(),
        error: "Select up to 500 episodes at a time.",
      };
    }
    for (let n = start; n <= end; n++) {
      if (!allowedNumbers || allowedNumbers.has(n)) {
        set.add(n);
        if (set.size > 500) {
          return {
            episodes: [],
            set: new Set(),
            error: "Select up to 500 episodes at a time.",
          };
        }
      }
    }
  }
  const episodes = [...set].sort((a, b) => a - b);
  return { episodes, set, error: "" };
}

export function serializeEpisodeSet(selected: Iterable<number>): string {
  const sorted = [...new Set(selected)].sort((a, b) => a - b);
  if (!sorted.length) return "";
  const segments: string[] = [];
  let rangeStart = sorted[0];
  let prev = sorted[0];

  for (let i = 1; i <= sorted.length; i++) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      segments.push(rangeStart === prev ? `${rangeStart}` : `${rangeStart}-${prev}`);
      rangeStart = cur;
      prev = cur;
    }
  }
  return segments.join(", ");
}

export function formatRelativeTime(createdAt: string | null): string {
  if (!createdAt) return "";
  const parsed = Date.parse(
    createdAt.includes("T") ? createdAt : `${createdAt.replace(" ", "T")}Z`,
  );
  if (Number.isNaN(parsed)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 14) return `${days}d ago`;
  return "";
}
