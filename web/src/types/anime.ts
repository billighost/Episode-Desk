export interface ReleaseItem {
  id: string;
  animeTitle: string;
  animeSession: string;
  catalogueUrl: string | null;
  episode: number;
  snapshot: string | null;
  audio: "sub" | "dub";
  duration: string | null;
  fansub: string | null;
  createdAt: string | null;
  playUrl: string | null;
}

export interface HomeFeedResponse {
  page: number;
  lastPage: number;
  total: number;
  items: ReleaseItem[];
}

export interface SearchAnimeItem {
  id: string;
  title: string;
  session: string;
  catalogueUrl: string;
  poster: string | null;
  type: string | null;
  episodes: number | null;
  status: string | null;
  season: string | null;
  year: number | null;
  score: number | null;
}

export interface EpisodeEntry {
  number: number;
  snapshot: string | null;
  duration: string | null;
  hasDub: boolean;
  playUrl: string | null;
  createdAt: string | null;
  /** Placeholder beyond the released list — episode has not aired yet. */
  unaired?: boolean;
}

export interface SeriesDetail {
  session: string;
  catalogueUrl: string;
  title: string;
  japanese: string | null;
  synopsis: string | null;
  poster: string | null;
  cover: string | null;
  type: string | null;
  status: string | null;
  season: string | null;
  year: number | null;
  studio: string | null;
  episodes: EpisodeEntry[];
  /** Download-menu options discovered from the first aired episode; null = unknown. */
  availableQualities?: Array<{
    resolution: number;
    sub: boolean;
    dub: boolean;
  }> | null;
}

export interface CatalogIssue {
  message: string;
  code: string;
}
