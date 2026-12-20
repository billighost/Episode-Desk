import type { CatalogIssue, EpisodeEntry } from "./anime";

export type ProviderId = "anime" | "movies";
export type SearchScope = "current" | "all";

export interface SubtitleOption {
  lan: string;
  lanName: string;
  size: string | null;
}

export interface MovieQualityOption {
  resolution: number;
  vipLocked: boolean;
  size: string | null;
  bytes?: number | null;
}

export interface MovieSeasonEntry {
  season: number;
  episodes: number[];
}

export interface MovieCatalogItem {
  id: string;
  subjectId: string;
  detailPath: string;
  title: string;
  session: string;
  catalogueUrl: string;
  poster: string | null;
  type: string | null;
  isMovie: boolean;
  episodes: number | null;
  status: string | null;
  season: string | null;
  seasonNumber: number;
  year: number | null;
  score: number | null;
  synopsis: string | null;
  genres: string[];
  subtitles: SubtitleOption[];
  searchQuery: string;
}

export interface MoviesHomeResponse {
  page: number;
  lastPage: number;
  total: number;
  items: MovieCatalogItem[];
}

export interface MoviesSearchResponse {
  items: MovieCatalogItem[];
  page: number;
  hasMore: boolean;
  totalCount: number;
}

export interface MovieSeriesDetail {
  provider: "movies";
  session: string;
  subjectId: string;
  detailPath: string;
  searchQuery: string;
  catalogueUrl: string;
  title: string;
  japanese: string | null;
  synopsis: string | null;
  poster: string | null;
  cover: string | null;
  type: string | null;
  isMovie: boolean;
  status: string | null;
  season: string | null;
  activeSeason: number;
  seasons: MovieSeasonEntry[];
  year: number | null;
  studio: string | null;
  score: number | null;
  genres: string[];
  subtitles: SubtitleOption[];
  qualities: MovieQualityOption[];
  episodes: EpisodeEntry[];
}

export type { CatalogIssue };
