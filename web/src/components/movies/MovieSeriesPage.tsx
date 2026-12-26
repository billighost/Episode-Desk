import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  Captions,
  Check,
  ExternalLink,
  Film,
  FolderOpen,
  HardDrive,
  Layers,
  Lock,
  RefreshCw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { EpisodeEntry } from "../../types/anime";
import type {
  CatalogIssue,
  MovieQualityOption,
  MovieSeriesDetail,
} from "../../types/movies";
import type {
  DeskPreferences,
  LibraryEntry,
  SubtitleSelection,
  VideoQuality,
} from "../../types/queue";
import type { QueueBatchPayload } from "../../hooks/useDeskState";
import {
  parseEpisodeExpression,
  serializeEpisodeSet,
} from "../../utils/episodes";
import { EpisodeMatrix } from "../series/EpisodeMatrix";
import { FirnMultiSelect, FirnSelect } from "../ui/FirnDropdown";
import { useTablistKeys } from "../../hooks/useModalDrawer";
import { SafeImage } from "../ui/SafeImage";
import { formatBytes } from "../../utils/episodes";
import { DASHBOARD_TAB_ID } from "../../utils/tabId";

interface MovieSeriesPageProps {
  item: MovieSeriesDetail | null;
  loading: boolean;
  issue: CatalogIssue | null;
  preferences: DeskPreferences;
  ffmpegAvailable?: boolean;
  library: LibraryEntry[];
  busy: boolean;
  onBack: () => void;
  onRetryLoad: () => void;
  onFocusVerification?: () => void;
  onLaunchBrave?: () => void;
  onOpenFolder?: (target: { title: string; season?: number; isMovie?: boolean }) => void;
  onQueueItems: (payload: QueueBatchPayload) => Promise<number>;
  freeDiskBytes?: number | null;
}

const BASE_QUALITIES: VideoQuality[] = [1080, 720, 480, 360];

const seasonMetaCache = new Map<string, { at: number; data: MovieSeriesDetail }>();

const MovieSeriesPageInner: React.FC<MovieSeriesPageProps> = ({
  item,
  loading,
  issue,
  preferences,
  ffmpegAvailable = false,
  library,
  busy,
  onBack,
  onRetryLoad,
  onFocusVerification,
  onLaunchBrave,
  onOpenFolder,
  onQueueItems,
  freeDiskBytes = null,
}) => {
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [batchSeasons, setBatchSeasons] = useState<string[]>([]);
  const [rangeInput, setRangeInput] = useState<string>("");
  const [selectedSet, setSelectedSet] = useState<Set<number>>(new Set());
  const [lastClickedEp, setLastClickedEp] = useState<number | null>(null);
  const selectedRef = useRef<Set<number>>(selectedSet);
  selectedRef.current = selectedSet;
  const lastClickedRef = useRef<number | null>(lastClickedEp);
  lastClickedRef.current = lastClickedEp;
  const [quality, setQuality] = useState<VideoQuality>(preferences.quality);
  const [fallback, setFallback] = useState<boolean>(preferences.fallback);
  const [selectedSubLangs, setSelectedSubLangs] = useState<string[]>([]);
  const [muxSubtitles, setMuxSubtitles] = useState<boolean>(
    preferences.muxSubtitles,
  );
  const [expandSynopsis, setExpandSynopsis] = useState<boolean>(false);
  // Upgrade #21: compact options popover (Embed .mkv + Fallback).
  const [optionsOpen, setOptionsOpen] = useState<boolean>(false);
  // Upgrade #23: slim the sticky dock on scroll.
  const [slimDock, setSlimDock] = useState<boolean>(false);
  // Upgrade #58: actionable hint when submitting with nothing selected.
  const [submitHint, setSubmitHint] = useState<string>("");
  const optionsRef = useRef<HTMLDivElement | null>(null);
  // Upgrade #6: per-season metadata (qualities/subtitles can differ).
  const [seasonMeta, setSeasonMeta] = useState<MovieSeriesDetail | null>(null);

  useEffect(() => {
    setFallback(preferences.fallback);
    setMuxSubtitles(preferences.muxSubtitles);
  }, [preferences.fallback, preferences.muxSubtitles]);

  // Upgrade #23: auto-slim the sticky selection dock on scroll.
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      setSlimDock(window.scrollY > 220);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  // Upgrade #21: close the options popover on outside click / Escape.
  useEffect(() => {
    if (!optionsOpen) return;
    function onDown(e: MouseEvent) {
      if (!optionsRef.current?.contains(e.target as Node)) setOptionsOpen(false);
    }
    function onEsc(e: KeyboardEvent) {
      if (e.key === "Escape") setOptionsOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onEsc);
    };
  }, [optionsOpen]);

  // Upgrade #6: when a season tab changes, fetch that season's lightweight
  // metadata (sizes + subtitle list) so badges reflect the active season.
  const effectiveItem =
    seasonMeta && item && seasonMeta.session === item.session ? seasonMeta : item;

  // A new `item` object means the parent refreshed or switched the title; drop
  // any cached season metadata for it so the next season switch is fresh.
  const prevItemRef = useRef<MovieSeriesDetail | null>(null);
  useEffect(() => {
    if (prevItemRef.current && prevItemRef.current !== item) {
      const session = prevItemRef.current.session;
      if (session) {
        for (const key of [...seasonMetaCache.keys()]) {
          if (key.startsWith(`${session}|`)) seasonMetaCache.delete(key);
        }
      }
      setSeasonMeta(null);
    }
    prevItemRef.current = item;
  }, [item]);

  useEffect(() => {
    if (!item || item.isMovie || !item.session) return;
    if (selectedSeason === (item.activeSeason || item.seasons[0]?.season || 1)) {
      setSeasonMeta(null);
      return;
    }
    let cancelled = false;
    const cacheKey = `${item.session}|${selectedSeason}`;
    {
      const cached = seasonMetaCache.get(cacheKey);
      if (cached && Date.now() - cached.at < 120_000) {
        setSeasonMeta(cached.data);
        return;
      }
    }
    const controller = new AbortController();
    const params = new URLSearchParams({
      session: item.session,
      season: String(selectedSeason),
      tab: DASHBOARD_TAB_ID,
    });
    fetch(`/api/movies/item?${params.toString()}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => (res.ok ? ((await res.json()) as MovieSeriesDetail) : null))
      .then((data) => {
        if (!cancelled && data) {
          seasonMetaCache.set(cacheKey, { at: Date.now(), data });
          if (seasonMetaCache.size > 24) {
            const oldest = seasonMetaCache.keys().next().value;
            if (oldest !== undefined && oldest !== cacheKey) seasonMetaCache.delete(oldest);
          }
          setSeasonMeta(data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [item, selectedSeason]);

  const qualityByRes = useMemo(() => {
    const map = new Map<number, MovieQualityOption>();
    for (const q of effectiveItem?.qualities || []) {
      map.set(q.resolution, q);
    }
    return map;
  }, [effectiveItem?.qualities]);

  // A quality is selectable only when the title actually offers it and it is
  // not VIP-locked. Missing metadata (unknown qualities) stays disabled too:
  // the catalog reports exactly which downloads exist.
  const isQualityAvailable = (q: VideoQuality) => {
    // No metadata at all (catalog could not list downloads): keep every
    // quality selectable rather than locking the whole dock.
    if (qualityByRes.size === 0) return true;
    const meta = qualityByRes.get(q);
    return Boolean(meta && !meta.vipLocked);
  };

  const allVipLocked = useMemo(() => {
    const qualities = effectiveItem?.qualities || [];
    if (!qualities.length) return false;
    return qualities.every((q) => q.vipLocked);
  }, [effectiveItem]);

  useEffect(() => {
    setExpandSynopsis(false);
    setLastClickedEp(null);

    if (!item) {
      setSelectedSet(new Set());
      setRangeInput("");
      setSelectedSubLangs([]);
      setBatchSeasons([]);
      return;
    }

    const initialSeason = item.activeSeason || item.seasons[0]?.season || 1;
    setSelectedSeason(initialSeason);
    setBatchSeasons(item.seasons.map((s) => String(s.season)));

    // Upgrade #7: Auto-select highest unlocked resolution at or below preferred quality
    const unlocked = item.qualities
      .filter((q) => !q.vipLocked && [2160, 1080, 720, 480, 360].includes(q.resolution))
      .sort((a, b) => b.resolution - a.resolution);

    if (unlocked.length > 0) {
      const preferredUnlocked =
        unlocked.find((q) => q.resolution <= preferences.quality) || unlocked[0];
      setQuality(preferredUnlocked.resolution as VideoQuality);
    } else {
      setQuality(preferences.quality);
    }

    // Upgrade #9: Initialize subtitle selection from saved default preference
    const prefSub = (preferences.subtitleLang || "en").toLowerCase();
    if (prefSub === "none" || item.subtitles.length === 0) {
      setSelectedSubLangs([]);
    } else {
      const exactMatch = item.subtitles.find(
        (s) =>
          s.lan.toLowerCase() === prefSub ||
          s.lanName.toLowerCase().includes(prefSub),
      );
      const englishMatch = item.subtitles.find(
        (s) => s.lan.toLowerCase() === "en" || /english/i.test(s.lanName),
      );
      const picked = exactMatch || englishMatch || item.subtitles[0];
      setSelectedSubLangs(picked ? [picked.lan] : []);
    }

    if (item.isMovie) {
      setSelectedSet(new Set([1]));
      setRangeInput("1");
    } else {
      setSelectedSet(new Set());
      setRangeInput("");
    }
  }, [item, preferences.quality, preferences.subtitleLang]);

  const seasonEpisodes: EpisodeEntry[] = useMemo(() => {
    if (!item) return [];
    if (item.isMovie) return item.episodes;
    const match = item.seasons.find((s) => s.season === selectedSeason);
    if (!match) return item.episodes;
    return match.episodes.map((num) => ({
      number: num,
      snapshot: null,
      duration: null,
      hasDub: false,
      playUrl: null,
      createdAt: null,
    }));
  }, [item, selectedSeason]);

  const { savedSet, missingSet } = useMemo(() => {
    const saved = new Set<number>();
    const missing = new Set<number>();
    if (!item) return { savedSet: saved, missingSet: missing };
    const targetTitle = item.title.trim().toLowerCase();
    for (const entry of library) {
      if (entry.title.trim().toLowerCase() !== targetTitle) continue;
      const matchesScope = item.isMovie
        ? true
        : !entry.season || entry.season === selectedSeason;
      if (!matchesScope) continue;
      const num = item.isMovie ? 1 : entry.episode;
      if (entry.fileMissing) {
        missing.add(num);
      } else {
        saved.add(num);
        missing.delete(num);
      }
    }
    return { savedSet: saved, missingSet: missing };
  }, [item, library, selectedSeason]);

  const availableNumbers = useMemo(
    () => new Set(seasonEpisodes.filter((ep) => !ep.unaired).map((ep) => ep.number)),
    [seasonEpisodes],
  );

  const qualityChoices: VideoQuality[] = useMemo(() => {
    const has2160 = effectiveItem?.qualities.some((q) => q.resolution === 2160);
    return has2160 ? [2160, ...BASE_QUALITIES] : BASE_QUALITIES;
  }, [effectiveItem?.qualities]);

  // If the selected quality becomes unavailable (e.g. after a season refresh),
  // move to the best unlocked option at or below the preference.
  useEffect(() => {
    if (!effectiveItem || !effectiveItem.qualities.length) return;
    if (isQualityAvailable(quality)) return;
    const unlocked = effectiveItem.qualities
      .filter((q) => !q.vipLocked && qualityChoices.includes(q.resolution as VideoQuality))
      .sort((a, b) => b.resolution - a.resolution);
    if (!unlocked.length) return;
    const preferred =
      unlocked.find((q) => q.resolution <= preferences.quality) || unlocked[0];
    setQuality(preferred.resolution as VideoQuality);
  }, [effectiveItem, quality, preferences.quality, qualityChoices]);

  const parsed = useMemo(
    () =>
      parseEpisodeExpression(
        rangeInput,
        availableNumbers.size ? availableNumbers : undefined,
      ),
    [availableNumbers, rangeInput],
  );

  const handleSeasonChange = (nextSeason: number) => {
    setSelectedSeason(nextSeason);
    const empty = new Set<number>();
    selectedRef.current = empty;
    setSelectedSet(empty);
    setRangeInput("");
    setLastClickedEp(null);
    lastClickedRef.current = null;
    setSubmitHint("");
  };

  const handleRangeChange = (value: string) => {
    setRangeInput(value);
    const res = parseEpisodeExpression(
      value,
      availableNumbers.size ? availableNumbers : undefined,
    );
    if (!res.error) {
      selectedRef.current = res.set;
      setSelectedSet(res.set);
    }
  };

  const handleToggleEpisode = useCallback(
    (epNum: number, shiftKey: boolean) => {
      if (seasonEpisodes.some((ep) => ep.number === epNum && ep.unaired)) return;
      const prev = selectedRef.current;
      const next = new Set(prev);
      const last = lastClickedRef.current;
      if (shiftKey && last !== null) {
        const low = Math.min(last, epNum);
        const high = Math.max(last, epNum);
        for (let n = low; n <= high; n++) {
          if (!availableNumbers.size || availableNumbers.has(n)) {
            next.add(n);
          }
        }
      } else if (next.has(epNum)) {
        next.delete(epNum);
      } else {
        next.add(epNum);
      }
      selectedRef.current = next;
      lastClickedRef.current = epNum;
      setSelectedSet(next);
      setLastClickedEp(epNum);
      setRangeInput(serializeEpisodeSet(next));
    },
    [availableNumbers, seasonEpisodes],
  );

  const handleDragPaint = useCallback((epNum: number, mode: "add" | "remove") => {
    const prev = selectedRef.current;
    if (
      (mode === "add" && prev.has(epNum)) ||
      (mode === "remove" && !prev.has(epNum))
    ) {
      return;
    }
    const next = new Set(prev);
    if (mode === "add") next.add(epNum);
    else next.delete(epNum);
    selectedRef.current = next;
    setSelectedSet(next);
    setRangeInput(serializeEpisodeSet(next));
  }, []);

  const selectAll = () => {
    const all = new Set(
      seasonEpisodes.filter((e) => !e.unaired).map((e) => e.number),
    );
    selectedRef.current = all;
    setSelectedSet(all);
    setRangeInput(serializeEpisodeSet(all));
  };

  const selectUnsaved = () => {
    const unsaved = new Set(
      seasonEpisodes
        .filter((e) => !e.unaired && !savedSet.has(e.number))
        .map((e) => e.number),
    );
    selectedRef.current = unsaved;
    setSelectedSet(unsaved);
    setRangeInput(serializeEpisodeSet(unsaved));
  };

  const clearSelection = () => {
    selectedRef.current = new Set();
    setSelectedSet(new Set());
    setRangeInput("");
    setLastClickedEp(null);
    lastClickedRef.current = null;
  };

  const selectedCount = item?.isMovie ? 1 : selectedSet.size;

  const resolvedSubSelections: SubtitleSelection[] = useMemo(() => {
    if (!item || !selectedSubLangs.length) return [];
    return selectedSubLangs
      .map((lan) => {
        const found = item.subtitles.find((s) => s.lan === lan);
        return found ? { lang: found.lan, label: found.lanName } : null;
      })
      .filter((x): x is SubtitleSelection => Boolean(x));
  }, [item, selectedSubLangs]);

  const activeQualityMeta = qualityByRes.get(quality) || null;

  const buildCommonMoviePayload = (): Omit<QueueBatchPayload, "episodes"> => {
    const primarySub = resolvedSubSelections[0] || null;
    return {
      provider: "movies",
      title: item!.title,
      isMovie: item!.isMovie,
      subtitleLang: primarySub ? primarySub.lang : null,
      subtitleLabel: primarySub ? primarySub.label : null,
      subtitles: resolvedSubSelections,
      muxSubtitles: muxSubtitles && resolvedSubSelections.length > 0,
      expectedBytes: activeQualityMeta?.bytes || null,
      detailPath: item!.detailPath,
      subjectId: item!.subjectId,
      searchQuery: item!.searchQuery || item!.title,
      quality,
      audio: "sub",
      fallback,
      catalogueUrl: item!.catalogueUrl,
      poster: item!.poster,
    };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item || !selectedCount || (!item.isMovie && parsed.error) || busy) return;

    const expr = item.isMovie ? "1" : serializeEpisodeSet(selectedSet);
    const added = await onQueueItems({
      ...buildCommonMoviePayload(),
      episodes: expr,
      season: item.isMovie ? 0 : selectedSeason,
    });

    if (added > 0 && !item.isMovie) {
      clearSelection();
    }
  };

  const handleQueueMultipleSeasons = async () => {
    if (!item || item.isMovie || !batchSeasons.length) return;
    const chosenSet = new Set(batchSeasons.map(Number));
    const seasonsBatch = item.seasons
      .filter((s) => chosenSet.has(s.season) && s.episodes.length > 0)
      .map((s) => ({
        season: s.season,
        episodes: s.episodes,
      }));
    if (!seasonsBatch.length) return;

    await onQueueItems({
      ...buildCommonMoviePayload(),
      seasonsBatch,
      seasonSubfolder: true,
    });
  };

  const batchTotalEpisodes = useMemo(() => {
    if (!item) return 0;
    const chosen = new Set(batchSeasons.map(Number));
    return item.seasons
      .filter((s) => chosen.has(s.season))
      .reduce((sum, s) => sum + s.episodes.length, 0);
  }, [batchSeasons, item]);

  if (loading && !item) {
    return (
      <div className="series-view">
        <button type="button" className="back-button" onClick={onBack}>
          <ArrowLeft size={14} />
          Back
        </button>
        <div className="series-banner" aria-hidden="true">
          <div className="series-poster-wrap skeleton-pulse" />
          <div>
            <div
              className="skeleton-pulse"
              style={{ height: 34, width: "58%", marginBottom: 14 }}
            />
            <div
              className="skeleton-pulse"
              style={{ height: 14, width: "32%", marginBottom: 22 }}
            />
            <div
              className="skeleton-pulse"
              style={{ height: 13, width: "86%", marginBottom: 8 }}
            />
            <div className="skeleton-pulse" style={{ height: 13, width: "74%" }} />
          </div>
        </div>
        <div className="episode-matrix-grid" aria-hidden="true">
          {Array.from({ length: 16 }).map((_, idx) => (
            <div key={idx} className="ep-tile skeleton-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (issue || !item) {
    const isVerify = issue?.code === "VERIFICATION_REQUIRED";
    const isBraveOff = issue?.code === "BRAVE_SESSION_UNAVAILABLE";
    return (
      <div className="series-view">
        <button type="button" className="back-button" onClick={onBack}>
          <ArrowLeft size={14} />
          Back
        </button>
        <div className="notice-slab">
          <h3>Could not open title</h3>
          <p>{issue?.message || "Details were unavailable."}</p>
          <div className="notice-slab-actions">
            {isVerify && onFocusVerification && (
              <button
                type="button"
                className="firn-btn-ghost"
                onClick={onFocusVerification}
              >
                <ExternalLink size={14} />
                Bring Verification Tab to Front
              </button>
            )}
            {isBraveOff && onLaunchBrave && (
              <button
                type="button"
                className="firn-btn-ghost"
                onClick={onLaunchBrave}
              >
                <ExternalLink size={14} />
                Launch Brave
              </button>
            )}
            <button
              type="button"
              className="firn-btn-primary"
              onClick={onRetryLoad}
            >
              <RefreshCw size={15} />
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  const subtitleOptions = (effectiveItem?.subtitles || item.subtitles).map((sub) => ({
    value: sub.lan,
    label: sub.lanName,
    meta: sub.size,
  }));

  const multiSeasonOptions = item.seasons.map((s) => ({
    value: String(s.season),
    label: `Season ${s.season}`,
    meta: `${s.episodes.length} ep`,
  }));

  const featureNote = (() => {
    const containerExt =
      muxSubtitles && resolvedSubSelections.length > 0 && ffmpegAvailable
        ? ".mkv soft-sub"
        : ".mp4";
    if (!resolvedSubSelections.length) {
      return `Video file (${containerExt})`;
    }
    if (resolvedSubSelections.length === 1) {
      return `Video (${containerExt}) + ${resolvedSubSelections[0].label} subtitle (.srt)`;
    }
    return `Video (${containerExt}) + ${resolvedSubSelections.length} subtitle tracks (.srt)`;
  })();

  return (
    <div className="series-view">
      <button type="button" className="back-button" onClick={onBack}>
        <ArrowLeft size={14} />
        Back
      </button>

      <section className="series-banner" aria-label={item.title} data-crack-surface="monolith">
        <div className="series-poster-wrap">
          <SafeImage
            src={item.poster}
            alt={item.title}
            loading="eager"
            fallback={<div className="card-fallback-art">{item.title}</div>}
          />
        </div>

        <div>
          <h1 className="series-title">{item.title}</h1>

          <div className="series-tags">
            {item.type && <span className="series-tag">{item.type}</span>}
            {item.year && <span className="series-tag">{item.year}</span>}
            {item.score != null && (
              <span className="series-tag">★ {item.score.toFixed(1)}</span>
            )}
            {item.genres.slice(0, 3).map((genre) => (
              <span key={genre} className="series-tag">
                {genre}
              </span>
            ))}
            {!item.isMovie && (
              <span className="series-tag">
                {seasonEpisodes.length}{" "}
                {seasonEpisodes.length === 1 ? "episode" : "episodes"}
              </span>
            )}
            {item.subtitles.length > 0 && (
              <span className="series-tag">
                {item.subtitles.length}{" "}
                {item.subtitles.length === 1 ? "subtitle" : "subtitles"}
              </span>
            )}
            {savedSet.size > 0 && (
              <span
                className="series-tag"
                style={{
                  background: "var(--saved-bg)",
                  color: "var(--saved-ink)",
                }}
              >
                {item.isMovie ? "Saved" : `${savedSet.size} saved`}
              </span>
            )}
            {missingSet.size > 0 && (
              <span className="series-tag missing-chip">
                {item.isMovie ? "Moved / Missing" : `${missingSet.size} moved / missing`}
              </span>
            )}
          </div>

          {item.synopsis && (
            <div>
              <p className={`series-synopsis ${expandSynopsis ? "expanded" : ""}`}>
                {item.synopsis}
              </p>
              {item.synopsis.length > 260 && (
                <button
                  type="button"
                  onClick={() => setExpandSynopsis((v) => !v)}
                  style={{
                    marginTop: 6,
                    padding: 0,
                    fontFamily: "var(--font-mono)",
                    fontSize: 11,
                    color: "var(--celadon)",
                  }}
                >
                  {expandSynopsis ? "Less" : "Read more"}
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {allVipLocked && (
        <div className="vip-warning-banner" role="status">
          <Lock size={14} />
          <span>
            Every stream for this title is marked VIP-locked on VideoDownloader. Sign
            into OmniSave Premium in Brave or choose another title.
          </span>
        </div>
      )}

      <form
        className={`selection-dock ${slimDock ? "is-slim" : ""}`}
        data-refract-lens="card"
        onSubmit={handleSubmit}
      >
        {!item.isMovie && item.seasons.length > 1 && (
          <div className="season-strip">
            <SeasonTabs
              seasons={item.seasons}
              selectedSeason={selectedSeason}
              onChange={handleSeasonChange}
            />

            <FirnMultiSelect
              selectedValues={batchSeasons}
              options={multiSeasonOptions}
              onChange={setBatchSeasons}
              ariaLabel="Multi-season queue"
              emptyLabel="No seasons"
              align="right"
              icon={<Layers size={13} />}
              summaryOverride={
                batchSeasons.length === item.seasons.length
                  ? `Queue All Seasons (${batchTotalEpisodes})`
                  : batchSeasons.length > 0
                    ? `Queue ${batchSeasons.length} Seasons (${batchTotalEpisodes})`
                    : "Queue Seasons…"
              }
              footerAction={{
                label:
                  batchSeasons.length === item.seasons.length
                    ? `Queue all ${item.seasons.length} seasons (${batchTotalEpisodes} ep)`
                    : `Queue ${batchSeasons.length} ${
                        batchSeasons.length === 1 ? "season" : "seasons"
                      } (${batchTotalEpisodes} ep)`,
                disabled: busy || batchSeasons.length === 0,
                onClick: () => {
                  void handleQueueMultipleSeasons();
                },
              }}
            />
          </div>
        )}

        {item.isMovie ? (
          /* Upgrade #34: a single inline note instead of a second feature row. */
          <div className="movie-inline-note">
            <Film size={13} aria-hidden="true" />
            <span>{featureNote}</span>
          </div>
        ) : (
          <div className="selection-top-row">
            <div className="range-field-wrap">
              <div className={`range-hollow-input ${rangeInput && parsed.error ? "has-error" : ""}`}>
                <input
                  type="text"
                  value={rangeInput}
                  onChange={(e) => {
                    setSubmitHint("");
                    handleRangeChange(e.target.value);
                  }}
                  placeholder="Select below or type range (e.g. 1-8, 10)"
                  aria-label="Episode range"
                  aria-invalid={rangeInput && parsed.error ? true : undefined}
                  aria-describedby={rangeInput && parsed.error ? "movie-range-error" : undefined}
                />
                {/* Upgrade #20: clear as an in-field × adornment. */}
                {rangeInput && (
                  <button
                    type="button"
                    className="range-clear-adornment"
                    onClick={clearSelection}
                    aria-label="Clear episode selection"
                    title="Clear selection"
                  >
                    <X size={12} />
                  </button>
                )}
                {selectedCount > 0 && (
                  <span className="range-count-pill">{selectedCount} selected</span>
                )}
              </div>
              {rangeInput && parsed.error && (
                <small
                  id="movie-range-error"
                  role="alert"
                  style={{
                    display: "block",
                    marginTop: 5,
                    fontSize: 11.5,
                    color: "var(--error-ink)",
                  }}
                >
                  {parsed.error}
                </small>
              )}
            </div>

            <div className="quick-select-group" role="group" aria-label="Quick selection">
              <div className="seg-control quick-select-seg">
                <button type="button" onClick={selectAll}>
                  All
                </button>
                {(savedSet.size > 0 || missingSet.size > 0) &&
                  savedSet.size < seasonEpisodes.length && (
                    <button type="button" onClick={selectUnsaved}>
                      Unsaved
                    </button>
                  )}
              </div>
            </div>
          </div>
        )}

        <div className="selection-bottom-row">
          <div className="format-pills-wrap">
            <div className="seg-control quality-seg" role="group" aria-label="Resolution">
              {qualityChoices.map((q) => {
                const qMeta = qualityByRes.get(q);
                const isVip = Boolean(qMeta?.vipLocked);
                const missing = !qMeta && qualityByRes.size > 0;
                const unavailable = isVip || missing;
                return (
                  <button
                    key={q}
                    type="button"
                    data-tab-value={String(q)}
                    tabIndex={quality === q && !unavailable ? 0 : -1}
                    aria-pressed={quality === q && !unavailable}
                    aria-disabled={unavailable || undefined}
                    disabled={unavailable}
                    className={`${quality === q ? "active" : ""} ${
                      isVip ? "vip-locked" : ""
                    } ${missing ? "vip-locked quality-unavailable" : ""}`}
                    onKeyDown={(e) => {
                      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
                      e.preventDefault();
                      const enabled = qualityChoices.filter(isQualityAvailable);
                      if (!enabled.length) return;
                      const idx = enabled.indexOf(quality);
                      const next =
                        e.key === "Home"
                          ? enabled[0]
                          : e.key === "End"
                            ? enabled[enabled.length - 1]
                            : enabled[(idx + (e.key === "ArrowRight" ? 1 : -1) + enabled.length) % enabled.length];
                      setQuality(next);
                      (e.currentTarget.parentElement?.querySelector(`[data-tab-value="${next}"]`) as HTMLElement | null)?.focus();
                    }}
                    onClick={() => {
                      if (!unavailable) setQuality(q);
                    }}
                    title={
                      isVip
                        ? `${q}p is VIP-locked on VideoDownloader${
                            qMeta?.size ? ` (${qMeta.size})` : ""
                          }`
                        : missing
                          ? `${q}p is not available for this title`
                          : qMeta?.size
                            ? `${q}p · ${qMeta.size}`
                            : `${q}p`
                    }
                  >
                    <span>{q}p</span>
                    {qMeta?.size && !isVip && (
                      <span className="q-pill-size">{qMeta.size}</span>
                    )}
                    {isVip && (
                      <span className="q-pill-vip">
                        <Lock size={9} />
                        VIP
                      </span>
                    )}
                    {missing && <span className="q-pill-unavailable">N/A</span>}
                  </button>
                );
              })}
            </div>

            <FirnMultiSelect
              selectedValues={selectedSubLangs}
              options={subtitleOptions}
              onChange={setSelectedSubLangs}
              ariaLabel="Subtitle language"
              emptyLabel="No subtitle"
              icon={<Captions size={14} />}
            />

            {/* Upgrade #21: Embed .mkv + Fallback tucked into a compact popover. */}
            <div className="dock-options-wrap" ref={optionsRef}>
              <button
                type="button"
                className={`icon-act-btn dock-options-btn ${optionsOpen ? "open" : ""} ${
                  fallback || muxSubtitles ? "is-toggled" : ""
                }`}
                data-elastic="1"
                onClick={() => setOptionsOpen((v) => !v)}
                aria-label="Download options"
                aria-haspopup="true"
                aria-expanded={optionsOpen}
                title="Download options"
              >
                <SlidersHorizontal size={14} />
              </button>
              {optionsOpen && (
                <div
                  className="dock-options-popover"
                  role="group"
                  aria-label="Download options"
                  data-refract-lens="card"
                >
                  <label className="dock-option-row">
                    <input
                      type="checkbox"
                      checked={fallback}
                      onChange={(e) => setFallback(e.target.checked)}
                    />
                    <span>
                      <strong>Fallback</strong>
                      <small>Allow next lower unlocked resolution if exact quality is unavailable</small>
                    </span>
                  </label>
                  {ffmpegAvailable && resolvedSubSelections.length > 0 && (
                    <label className="dock-option-row">
                      <input
                        type="checkbox"
                        checked={muxSubtitles}
                        onChange={(e) => setMuxSubtitles(e.target.checked)}
                      />
                      <span>
                        <strong>Embed .mkv</strong>
                        <small>Losslessly mux subtitles into Matroska via ffmpeg -c copy</small>
                      </span>
                    </label>
                  )}
                </div>
              )}
            </div>

            {onOpenFolder && (
              <button
                type="button"
                className="icon-act-btn dock-folder-btn"
                data-elastic="1"
                onClick={() =>
                  onOpenFolder({
                    title: item.title,
                    season: item.isMovie ? 0 : selectedSeason,
                    isMovie: item.isMovie,
                  })
                }
                aria-label="Open series folder"
                title="Open series folder"
              >
                <FolderOpen size={14} />
              </button>
            )}
          </div>

          <div className="dock-submit-cluster">
            {/* Upgrade #70: estimated batch size vs. free disk preview. */}
            {activeQualityMeta?.bytes && selectedCount > 0 && (
              <span
                className={`dock-disk-preview ${
                  freeDiskBytes != null && activeQualityMeta.bytes * selectedCount > freeDiskBytes
                    ? "is-over"
                    : ""
                }`}
              >
                <HardDrive size={11} aria-hidden="true" />
                {formatBytes(activeQualityMeta.bytes * selectedCount)}
                {freeDiskBytes != null ? ` · ${formatBytes(freeDiskBytes)} free` : ""}
              </span>
            )}
            <button
              type="submit"
              className="firn-btn-primary"
              data-elastic="1"
              data-refract-lens="pill"
              disabled={busy || (!item.isMovie && Boolean(parsed.error))}
              aria-disabled={
                busy || selectedCount === 0 || (!item.isMovie && Boolean(parsed.error))
              }
              title={
                selectedCount === 0
                  ? "Pick episodes in the grid or type a range like 1-8"
                  : undefined
              }
              onClick={(e) => {
                // Upgrade #58: surface an actionable hint instead of a dead click.
                if (selectedCount === 0 || (!item.isMovie && parsed.error)) {
                  e.preventDefault();
                  setSubmitHint(
                    !item.isMovie && parsed.error
                      ? parsed.error
                      : "Select at least one episode — click tiles or type a range like 1-8.",
                  );
                }
              }}
            >
              <ArrowDownToLine size={15} />
              {item.isMovie
                ? "Download movie"
                : selectedCount > 0
                  ? `Download ${selectedCount} ${
                      selectedCount === 1 ? "episode" : "episodes"
                    }`
                  : "Select episodes"}
            </button>
          </div>
        </div>
        {submitHint && (
          <p className="dock-submit-hint" role="status" aria-live="polite">
            {submitHint}
          </p>
        )}
      </form>

      {!item.isMovie && (
        <EpisodeMatrix
          episodes={seasonEpisodes}
          selectedSet={selectedSet}
          savedSet={savedSet}
          missingSet={missingSet}
          onToggleEpisode={handleToggleEpisode}
          onDragPaintEpisode={handleDragPaint}
        />
      )}
    </div>
  );
};


/** Upgrade #22 + #44: roving tablist season tabs; compact scroll strip when > 6. */
const SeasonTabs: React.FC<{
  seasons: Array<{ season: number; episodes: number[] }>;
  selectedSeason: number;
  onChange: (season: number) => void;
}> = ({ seasons, selectedSeason, onChange }) => {
  const values = seasons.map((s) => String(s.season));
  const keys = useTablistKeys(values, String(selectedSeason), (next) =>
    onChange(Number(next)),
  );
  if (seasons.length > 6) {
    return (
      <div className="season-compact">
        <FirnSelect
          value={String(selectedSeason)}
          options={seasons.map((s) => ({
            value: String(s.season),
            label: `Season ${s.season}`,
            meta: `${s.episodes.length} ep`,
          }))}
          onChange={(next) => onChange(Number(next))}
          ariaLabel="Season"
          variant="compact"
        />
      </div>
    );
  }
  return (
    <div
      className="season-tabs-group"
      role="tablist"
      aria-label="Season"
      onKeyDown={keys.onKeyDown}
    >
      {seasons.map((s) => {
        const active = selectedSeason === s.season;
        return (
          <button
            key={s.season}
            type="button"
            role="tab"
            data-tab-value={String(s.season)}
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className={`season-pill ${active ? "active" : ""}`}
            data-elastic="1"
            onClick={() => onChange(s.season)}
          >
            Season {s.season}
          </button>
        );
      })}
    </div>
  );
};

export const MovieSeriesPage = React.memo(MovieSeriesPageInner);
