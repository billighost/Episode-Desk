export type VideoQuality = 1080 | 720 | 480 | 360;
export type AudioTrack = "sub" | "dub";
export type BrowserMode = "automated" | "regular";
export type ErrorPolicy = "pause" | "continue";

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

export interface SavedFileInfo {
  filename: string;
  path: string;
  bytes: number;
  quality: number | null;
  audio: AudioTrack | null;
}

export interface QueueItem {
  id: string;
  title: string;
  episode: number;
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
  poster?: string | null;
  catalogueUrl?: string | null;
  playUrl?: string | null;
  file?: SavedFileInfo;
}

export interface LibraryEntry {
  id: string;
  title: string;
  episode: number;
  quality: VideoQuality;
  audio: AudioTrack;
  poster?: string | null;
  catalogueUrl?: string | null;
  file: SavedFileInfo;
  ended: number;
}

export interface DeskPreferences {
  browserMode: BrowserMode;
  quality: VideoQuality;
  audio: AudioTrack;
  fallback: boolean;
  folder: string;
  organize: boolean;
  onError: ErrorPolicy;
}

export interface DeskSnapshot {
  defaults: {
    title: string;
    episode: number;
    quality: VideoQuality;
  };
  preferences: DeskPreferences;
  paused: boolean;
  items: QueueItem[];
  folder: string;
  job: QueueItem | null;
  history: LibraryEntry[];
}

export type QueueActionOp =
  | "pause"
  | "resume"
  | "cancel"
  | "remove"
  | "retry"
  | "up"
  | "down"
  | "clear-finished";
