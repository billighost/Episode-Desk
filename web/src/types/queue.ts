export type VideoQuality = 2160 | 1080 | 720 | 480 | 360;
export type AnimeVideoQuality = 1080 | 720 | 480 | 360;
export type AudioTrack = "sub" | "dub";
export type BrowserMode = "automated" | "regular";
export type ErrorPolicy = "pause" | "continue";
export type JobProvider = "anime" | "movies";

export type QueueStatus =
  | "queued"
  | "running"
  | "verification"
  | "cancelling"
  | "manual"
  | "importing"
  | "saved"
  | "cancelled"
  | "error";

export interface SubtitleSelection {
  lang: string;
  label: string;
}

export interface TransferProgress {
  receivedBytes: number;
  totalBytes: number;
  bytesPerSec: number;
  etaSeconds: number | null;
  percent: number | null;
  /** Parallel chunk engine telemetry: completed chunks / planned chunks. */
  chunksDone?: number;
  chunksTotal?: number;
  /** Number of concurrent connections currently streaming. */
  connections?: number;
}

export interface SavedSubtitleInfo {
  filename: string;
  path: string;
  bytes: number;
  lang: string | null;
  label: string;
}

export interface SavedFileInfo {
  filename: string;
  path: string;
  bytes: number;
  quality: number | null;
  audio: AudioTrack | null;
  muxed?: boolean;
  subtitle?: SavedSubtitleInfo | null;
  subtitles?: SavedSubtitleInfo[];
}

export interface QueueItem {
  id: string;
  provider?: JobProvider;
  title: string;
  episode: number;
  season?: number;
  seasonSubfolder?: boolean;
  isMovie?: boolean;
  subtitleLang?: string | null;
  subtitleLabel?: string | null;
  subtitles?: SubtitleSelection[];
  muxSubtitles?: boolean;
  quality: VideoQuality;
  audio: AudioTrack;
  fallback: boolean;
  browserMode: BrowserMode;
  folder: string;
  organize: boolean;
  onError: ErrorPolicy;
  status: QueueStatus;
  stage: number;
  detail: string;
  created: number;
  started?: number;
  ended?: number;
  retryCount?: number;
  progress?: TransferProgress | null;
  fileMissing?: boolean;
  watched?: boolean;
  poster?: string | null;
  catalogueUrl?: string | null;
  playUrl?: string | null;
  file?: SavedFileInfo;
}

export interface LibraryEntry {
  id: string;
  provider?: JobProvider;
  title: string;
  episode: number;
  season?: number;
  isMovie?: boolean;
  subtitleLang?: string | null;
  subtitleLabel?: string | null;
  subtitles?: SubtitleSelection[];
  quality: VideoQuality;
  audio: AudioTrack;
  poster?: string | null;
  catalogueUrl?: string | null;
  file: SavedFileInfo;
  fileMissing?: boolean;
  watched?: boolean;
  ended: number;
}

export type UiStyle = "hybrid" | "glass" | "relic";
export type UiTheme = "firn" | "nocturne";

/** Slider settings owned by the desk for one theme. */
export interface StyleAppearanceSettings {
  uiBackdrop: number;
  uiGlassFrost: number;
  uiBlobbiness: number;
  uiStoneDepth: number;
  uiTempleCracks: number;
}

/** Desk-owned slider settings for each theme (Firn / Nocturne). */
export type UiAppearanceMap = Record<UiTheme, StyleAppearanceSettings>;

/** Separate material appearance persisted for the LAN / Wi-Fi theater. */
export interface TheaterAppearance {
  uiStyle: UiStyle;
  theme: UiTheme;
  uiBackdrop: number;
  uiGlassFrost: number;
  uiBlobbiness: number;
  uiStoneDepth: number;
  uiTempleCracks: number;
}

export interface DeskPreferences {
  browserMode: BrowserMode;
  quality: AnimeVideoQuality;
  audio: AudioTrack;
  fallback: boolean;
  folder: string;
  organize: boolean;
  onError: ErrorPolicy;
  subtitleLang: string;
  muxSubtitles: boolean;
  afterQueue?: "none" | "notify" | "sleep";
  speedLimit?: number;
  acceleration?: "off" | "balanced" | "turbo";
  desktopNotifications?: boolean;
  /** Theater: share every drive/folder on this PC. */
  theaterAll?: boolean;
  /** Theater: folders explicitly shared with the LAN theater (recursive). */
  theaterFolders?: string[];
  /** Theater kiosk auto-lock after inactivity, in minutes (0 = off). */
  theaterIdleLockMin?: number;
  /** Material system: Relic & Glass (default), pure Liquid Glass, or Temple Stone. */
  uiStyle: UiStyle;
  /** Backdrop atmosphere richness 0–100. */
  uiBackdrop: number;
  /** Glass opacity & frost macro control 0–100. */
  uiGlassFrost: number;
  /** Elastic blobbiness macro control 0–100. */
  uiBlobbiness: number;
  /** Carved ditch depth macro control 0–100. */
  uiStoneDepth: number;
  /** Temple cracks & texture macro control 0–100. */
  uiTempleCracks: number;
  /** Desk-owned slider settings for each theme × interface-style combo. */
  uiAppearanceMap?: UiAppearanceMap;
  /** Desk theme persisted on the server so the Theater can seed from it. */
  uiTheme: UiTheme;
  /** The Theater's own appearance (separate from the desk's). */
  theaterAppearance?: TheaterAppearance | null;
}

export interface DeskSnapshot {
  defaults: {
    title: string;
    episode: number;
    quality: AnimeVideoQuality;
  };
  preferences: DeskPreferences;
  paused: boolean;
  items: QueueItem[];
  folder: string;
  job: QueueItem | null;
  history: LibraryEntry[];
  freeDiskBytes?: number | null;
  ffmpegAvailable?: boolean;
  interruptedCount?: number;
  watchlist?: Array<{
    title: string;
    session?: string;
    quality?: number;
    audio?: AudioTrack;
    added?: number;
  }>;
  cleanupRemoved?: number;
  theater?: TheaterInfo | null;
  staging?: Array<{
    provider: JobProvider;
    itemId: string;
    ready: boolean;
    detail: string;
  }>;
}

export interface TheaterSession {
  id: string;
  ip: string;
  device: string;
  createdAt: number;
  lastSeenAt: number;
  current?: boolean;
}

export interface TheaterInfo {
  active: boolean;
  pin?: string;
  port?: number;
  url?: string;
  lanUrl?: string;
  sessions?: TheaterSession[];
  idleLockMin?: number;
}

export type QueueActionOp =
  | "pause"
  | "resume"
  | "cancel"
  | "remove"
  | "retry"
  | "redownload"
  | "up"
  | "down"
  | "top"
  | "clear-finished"
  | "reorder"
  | "watched"
  | "watchlist-add"
  | "watchlist-remove"
  | "cleanup-watched";
