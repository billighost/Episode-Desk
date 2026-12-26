import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  Layers,
  ListPlus,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { DeskSnapshot, QueueActionOp } from "../../types/queue";
import { formatBytes, isActiveJob } from "../../utils/episodes";
import { useModalDrawer, useTablistKeys } from "../../hooks/useModalDrawer";
import {
  formatQueueChit,
  formatQueueTrackLabel,
  QueueItemRow,
} from "./QueueItemRow";

interface QueueDrawerProps {
  open: boolean;
  snapshot: DeskSnapshot | null;
  busy: boolean;
  onClose: () => void;
  onAction: (op: QueueActionOp, id?: string, extra?: Record<string, unknown>) => void;
  onRevealFile: (id: string) => void;
  onOpenFile: (id: string) => void;
  onFocusVerification: () => void;
  onLaunchBrave: () => void;
  onScanLibrary?: () => void;
  onResumeInterrupted?: () => void;
  onOpenFolder?: (target: string | { title: string; season?: number; isMovie?: boolean }) => void;
  onWritePlaylist?: (folder: string) => void;
  onCleanupWatched?: () => void;
  onWatchlistChange?: (op: QueueActionOp, payload?: Record<string, unknown>) => void;
}

type QueueFilter = "all" | "active" | "waiting" | "done" | "stopped";

const TABS = ["queue", "library"] as const;

const QueueDrawerInner: React.FC<QueueDrawerProps> = ({
  open,
  snapshot,
  busy,
  onClose,
  onAction,
  onRevealFile,
  onOpenFile,
  onFocusVerification,
  onLaunchBrave,
  onScanLibrary,
  onResumeInterrupted,
  onOpenFolder,
  onWritePlaylist,
  onCleanupWatched,
  onWatchlistChange,
}) => {
  const [tab, setTab] = useState<"queue" | "library">("queue");
  const [libFilter, setLibFilter] = useState<string>("");
  const [filter, setFilter] = useState<QueueFilter>("all");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // Upgrade #31: drag-to-reorder state for pending items.
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<{
    id: string;
    side: "top" | "bottom";
  } | null>(null);
  // Upgrade #77: Firn Theater preview modal.
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [confirmCleanup, setConfirmCleanup] = useState<boolean>(false);

  const panelRef = useModalDrawer(open, onClose);
  const tablistKeys = useTablistKeys(TABS, tab, (next) =>
    setTab(next as "queue" | "library"),
  );

  const items = snapshot?.items || [];
  const library = snapshot?.history || [];
  const interrupted = snapshot?.interruptedCount || 0;
  const staging = snapshot?.staging || [];

  const EMPTY_INDEX = useMemo(() => new Map<string, number>(), []);
  const { ordered, pending, pendingIndexById, activeCount, doneCount, stoppedCount } = useMemo(() => {
    // The drawer is closed most of the time; skip all list work while hidden.
    if (!open) {
      return {
        ordered: [],
        pending: [],
        pendingIndexById: EMPTY_INDEX,
        activeCount: 0,
        doneCount: 0,
        stoppedCount: 0,
      };
    }
    const activeList = items.filter((i) => isActiveJob(i.status));
    const pendingList = items.filter((i) => i.status === "queued");
    const rest = items
      .filter((i) => !isActiveJob(i.status) && i.status !== "queued")
      .sort((a, b) => (b.ended || 0) - (a.ended || 0));
    const indexById = new Map<string, number>();
    pendingList.forEach((p, i) => indexById.set(p.id, i));

    return {
      ordered: [...activeList, ...pendingList, ...rest],
      pending: pendingList,
      pendingIndexById: indexById,
      activeCount: activeList.length,
      doneCount: items.filter((i) => i.status === "saved").length,
      stoppedCount: items.filter(
        (i) => i.status === "cancelled" || i.status === "error",
      ).length,
    };
  }, [EMPTY_INDEX, items, open]);

  // Upgrade #28: the four metric cells are now filters.
  const visibleItems = useMemo(() => {
    if (!open) return [];
    if (filter === "all") return ordered;
    if (filter === "active") return ordered.filter((i) => isActiveJob(i.status));
    if (filter === "waiting") return ordered.filter((i) => i.status === "queued");
    if (filter === "done") return ordered.filter((i) => i.status === "saved");
    return ordered.filter((i) => i.status === "cancelled" || i.status === "error");
  }, [filter, open, ordered]);

  // Keep typing in the library filter responsive; the (possibly large) list
  // re-groups on a deferred value.
  const deferredLibFilter = useDeferredValue(libFilter);

  // Upgrade #76: group the saved list by show instead of one flat run.
  const groupedLibrary = useMemo(() => {
    if (!open) return [];
    const q = deferredLibFilter.trim().toLowerCase();
    const filtered = !q
      ? library
      : library.filter((entry) => {
          const subNames = (entry.file.subtitles || [])
            .map((s) => s.filename)
            .join(" ");
          return `${entry.title} ${entry.episode} ${entry.file.filename} ${
            entry.file.subtitle?.filename || ""
          } ${subNames}`
            .toLowerCase()
            .includes(q);
        });

    const groups = new Map<string, typeof filtered>();
    for (const entry of filtered) {
      const key = entry.title.trim() || "Untitled";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(entry);
    }
    return [...groups.entries()].map(([title, entries]) => ({
      title,
      entries: entries.sort((a, b) => (a.season || 0) - (b.season || 0) || a.episode - b.episode),
      bytes: entries.reduce((sum, e) => sum + (e.file.bytes || 0), 0),
    }));
  }, [deferredLibFilter, library, open]);

  // Upgrade #75: watched tracking helpers.
  const watchedEntries = useMemo(
    () => (open ? library.filter((e) => e.watched && !e.fileMissing) : []),
    [library, open],
  );
  const previewEntry = useMemo(
    () => (previewId ? library.find((e) => e.id === previewId) || null : null),
    [library, previewId],
  );
  const previewSubs = useMemo(() => {
    if (!previewEntry) return [];
    return previewEntry.file.subtitles && previewEntry.file.subtitles.length
      ? previewEntry.file.subtitles
      : previewEntry.file.subtitle
        ? [previewEntry.file.subtitle]
        : [];
  }, [previewEntry]);

  // Stable row callbacks so memoized rows only re-render when their own data
  // (progress, drag state, watched flag) actually changes.
  const dragIdRef = useRef<string | null>(dragId);
  dragIdRef.current = dragId;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const handleDragStart = useCallback((id: string) => setDragId(id), []);
  const handleRowDragOver = useCallback((id: string, side: "top" | "bottom") => {
    setDragOver((prev) =>
      prev?.id === id && prev.side === side ? prev : { id, side },
    );
  }, []);
  const handleDragEnd = useCallback(() => {
    setDragId(null);
    setDragOver(null);
  }, []);
  const handleDropOn = useCallback((targetId: string, side: "top" | "bottom") => {
    const dragged = dragIdRef.current;
    if (dragged && dragged !== targetId) {
      onActionRef.current("reorder", dragged, {
        beforeId: targetId,
        after: side === "bottom",
      });
    }
    setDragId(null);
    setDragOver(null);
  }, []);
  const handleRowAction = useCallback(
    (op: QueueActionOp, id?: string, extra?: Record<string, unknown>) => {
      onActionRef.current(op, id, extra);
    },
    [],
  );
  const copyPath = useCallback(async (id: string, fullPath: string) => {
    try {
      await navigator.clipboard.writeText(fullPath);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1400);
    } catch {
      /* clipboard may be blocked; the path is still visible in the tooltip */
    }
  }, []);

  // Upgrade #77: close the preview on Escape.
  useEffect(() => {
    if (!previewId) return;
    function onEsc(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        setPreviewId(null);
      }
    }
    document.addEventListener("keydown", onEsc, true);
    return () => document.removeEventListener("keydown", onEsc, true);
  }, [previewId]);

  if (!open) return null;

  const hasClearable = doneCount + stoppedCount > 0;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside
        className="side-drawer"
        aria-label="Downloads"
        role="dialog"
        aria-modal="true"
        data-refract-lens="card"
        data-crack-surface="drawer"
        ref={panelRef as React.RefObject<HTMLElement | null>}
      >
        <div className="drawer-head">
          <div className="seg-control" role="tablist" onKeyDown={tablistKeys.onKeyDown}>
            <button
              type="button"
              role="tab"
              data-tab-value="queue"
              aria-selected={tab === "queue"}
              tabIndex={tab === "queue" ? 0 : -1}
              className={tab === "queue" ? "active" : ""}
              onClick={() => setTab("queue")}
            >
              Queue ({items.length})
            </button>
            <button
              type="button"
              role="tab"
              data-tab-value="library"
              aria-selected={tab === "library"}
              tabIndex={tab === "library" ? 0 : -1}
              className={tab === "library" ? "active" : ""}
              onClick={() => setTab("library")}
            >
              Saved ({library.length})
            </button>
          </div>

          <div className="drawer-head-actions">
            {/* Upgrade #27: Pause/Resume lives here instead of its own row. */}
            {tab === "queue" && (items.length > 0 || snapshot?.paused) && (
              <button
                type="button"
                className={`drawer-pause-pill ${snapshot?.paused ? "paused" : ""}`}
                data-elastic="1"
                data-refract-lens="pill"
                data-refract-only="glass"
                disabled={busy}
                onClick={() => onAction(snapshot?.paused ? "resume" : "pause")}
                aria-label={snapshot?.paused ? "Resume queue" : "Pause queue"}
                title={snapshot?.paused ? "Resume queue" : "Pause queue"}
              >
                {snapshot?.paused ? <Play size={13} /> : <Pause size={13} />}
                <span>{snapshot?.paused ? "Resume" : "Pause"}</span>
              </button>
            )}
            <button
              type="button"
              className="icon-act-btn"
              data-elastic="1"
              onClick={onClose}
              aria-label="Close panel"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="drawer-body">
          {tab === "queue" ? (
            <>
              {interrupted > 0 && (
                <button
                  type="button"
                  className="resume-banner"
                  disabled={busy}
                  onClick={onResumeInterrupted}
                >
                  <RotateCcw size={14} />
                  <span>
                    {interrupted} download{interrupted === 1 ? "" : "s"} stopped when
                    the app closed — resume batch
                  </span>
                </button>
              )}

              {staging.map((entry) => (
                <div
                  key={`${entry.provider}-${entry.itemId}`}
                  className={`queue-staging-strip ${entry.ready ? "is-ready" : ""}`}
                  role="status"
                  aria-live="polite"
                >
                  <span className="queue-staging-dot" aria-hidden="true" />
                  <span>{entry.detail || "Preparing the next episode…"}</span>
                </div>
              ))}

              <div className="queue-metrics" role="group" aria-label="Filter queue">
                {(
                  [
                    ["active", activeCount, "Active"],
                    ["waiting", pending.length, "Waiting"],
                    ["done", doneCount, "Done"],
                    ["stopped", stoppedCount, "Stopped"],
                  ] as const
                ).map(([key, count, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`queue-metric-cell ${filter === key ? "is-active" : ""}`}
                    aria-pressed={filter === key}
                    onClick={() => setFilter((f) => (f === key ? "all" : key))}
                  >
                    <b>{String(count).padStart(2, "0")}</b>
                    <span>{label}</span>
                  </button>
                ))}
              </div>

              {hasClearable && (
                <div className="queue-subbar">
                  <button
                    type="button"
                    className="link-clear"
                    disabled={busy}
                    onClick={() => onAction("clear-finished")}
                  >
                    Clear done &amp; cancelled
                  </button>
                </div>
              )}

              {/* Upgrade #47: polite announcements of queue transitions. */}
              <p className="sr-only" role="status" aria-live="polite">
                {activeCount > 0
                  ? `${activeCount} downloading, ${pending.length} waiting.`
                  : `${pending.length} waiting, ${doneCount} done, ${stoppedCount} stopped.`}
              </p>

              {!visibleItems.length ? (
                <div className="drawer-empty">
                  {filter === "all"
                    ? "Queue is empty. Select a title and choose episodes to download."
                    : `Nothing ${filter} right now.`}
                </div>
              ) : (
                <ul
                  className={`queue-items-list ${dragId ? "is-dragging-list" : ""}`}
                  onDragOver={(e) => {
                    // Dropping in the empty space below the rows sends the
                    // dragged item to the end of the waiting list.
                    if (!dragIdRef.current) return;
                    if (e.target === e.currentTarget) {
                      e.preventDefault();
                      setDragOver(null);
                    }
                  }}
                  onDrop={(e) => {
                    const dragged = dragIdRef.current;
                    if (!dragged || e.target !== e.currentTarget) return;
                    e.preventDefault();
                    const lastPending = pending[pending.length - 1];
                    if (lastPending && lastPending.id !== dragged) {
                      onActionRef.current("reorder", dragged, {
                        beforeId: lastPending.id,
                        after: true,
                      });
                    }
                    setDragId(null);
                    setDragOver(null);
                  }}
                >
                  {visibleItems.map((item) => (
                    <QueueItemRow
                      key={item.id}
                      item={item}
                      pendingIndex={pendingIndexById.get(item.id) ?? -1}
                      pendingTotal={pending.length}
                      busy={busy}
                      dragEnabled={filter === "all" || filter === "waiting"}
                      dragActive={dragId !== null}
                      isDragging={dragId === item.id}
                      dragOverSide={
                        dragId && dragOver?.id === item.id && dragId !== item.id
                          ? dragOver.side
                          : null
                      }
                      onDragStart={handleDragStart}
                      onDragOver={handleRowDragOver}
                      onDragEnd={handleDragEnd}
                      onDropOn={handleDropOn}
                      onAction={handleRowAction}
                      onRevealFile={onRevealFile}
                      onOpenFile={onOpenFile}
                      onFocusVerification={onFocusVerification}
                      onLaunchBrave={onLaunchBrave}
                    />
                  ))}
                </ul>
              )}
            </>
          ) : (
            <>
              <div className="range-hollow-input library-filter" >
                <Search size={14} />
                <input
                  type="search"
                  value={libFilter}
                  onChange={(e) => setLibFilter(e.target.value)}
                  placeholder="Filter saved items…"
                  aria-label="Filter saved items"
                />
                {libFilter && (
                  <button
                    type="button"
                    className="search-clear-btn"
                    onClick={() => setLibFilter("")}
                    aria-label="Clear library filter"
                    title="Clear filter"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="queue-subbar library-subbar">
                {onScanLibrary && (
                  <button
                    type="button"
                    className="link-clear"
                    disabled={busy}
                    onClick={onScanLibrary}
                  >
                    <Layers size={12} /> Scan folder for existing files
                  </button>
                )}
                {onOpenFolder && (
                  <button
                    type="button"
                    className="link-clear"
                    onClick={() => onOpenFolder("")}
                    title="Open the Episode Desk library folder"
                  >
                    <FolderOpen size={12} /> Root folder
                  </button>
                )}
                {/* Upgrade #75: clean up watched files when disk is tight. */}
                {watchedEntries.length > 0 && onCleanupWatched && (
                  confirmCleanup ? (
                    <span className="cleanup-confirm">
                      <button
                        type="button"
                        className="link-clear danger-link"
                        disabled={busy}
                        onClick={() => {
                          onCleanupWatched();
                          setConfirmCleanup(false);
                        }}
                      >
                        <Trash2 size={12} /> Delete {watchedEntries.length} watched file{watchedEntries.length === 1 ? "" : "s"}
                      </button>
                      <button
                        type="button"
                        className="link-clear"
                        onClick={() => setConfirmCleanup(false)}
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="link-clear"
                      onClick={() => setConfirmCleanup(true)}
                    >
                      <Trash2 size={12} /> Clean up watched ({watchedEntries.length})
                    </button>
                  )
                )}
              </div>

              {!groupedLibrary.length ? (
                <div className="drawer-empty">
                  {libFilter ? "No matching saved items." : "No saved items yet."}
                </div>
              ) : (
                <div className="library-groups">
                  {groupedLibrary.map((group) => (
                    <details
                      key={group.title}
                      className="library-group"
                      data-crack-surface="plaque"
                      data-refract-lens="card"
                      data-refract-only="glass"
                      open={groupedLibrary.length === 1 || Boolean(libFilter)}
                    >
                      <summary>
                        <span className="library-group-title">{group.title}</span>
                        <span className="library-group-meta">
                          {group.entries.length}{" "}
                          {group.entries.length === 1 ? "file" : "files"} ·{" "}
                          {formatBytes(group.bytes)}
                        </span>
                      </summary>
                      <div className="library-group-tools">
                        {(() => {
                          const nextUnwatched = group.entries.find(
                            (e) => !e.watched && !e.fileMissing,
                          );
                          return nextUnwatched ? (
                            <button
                              type="button"
                              className="link-clear"
                              onClick={() => onOpenFile(nextUnwatched.id)}
                              title="Open the next unwatched episode"
                            >
                              <Play size={11} /> Play next unwatched
                            </button>
                          ) : null;
                        })()}
                        {onOpenFolder && group.entries[0]?.file?.path && (
                          <button
                            type="button"
                            className="link-clear"
                            onClick={() =>
                              onOpenFolder(group.title)
                            }
                          >
                            <FolderOpen size={11} /> Open folder
                          </button>
                        )}
                        {onWritePlaylist && group.entries.length >= 2 && group.entries[0]?.file?.path && (
                          <button
                            type="button"
                            className="link-clear"
                            onClick={() =>
                              onWritePlaylist(
                                group.entries[0].file.path.replace(/[\\/][^\\/]+$/, ""),
                              )
                            }
                            title="Write a .m3u8 playlist for VLC/MPV"
                          >
                            <ListPlus size={11} /> Playlist
                          </button>
                        )}
                      </div>
                      <ul className="queue-items-list">
                        {group.entries.map((entry) => (
                          <LibraryRow
                            key={entry.id}
                            entry={entry}
                            busy={busy}
                            copied={copiedId === entry.id}
                            onCopyPath={copyPath}
                            onAction={handleRowAction}
                            onRevealFile={onRevealFile}
                            onOpenFile={onOpenFile}
                            onPreview={setPreviewId}
                          />
                        ))}
                      </ul>
                    </details>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </aside>

      {/* Upgrade #77: built-in Firn Theater preview player. */}
      {previewEntry && (
        <div
          className="theater-backdrop"
          onClick={() => setPreviewId(null)}
          role="presentation"
        >
          <div
            className="theater-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Preview ${previewEntry.title}`}
            data-refract-lens="card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="theater-head">
              <div>
                <strong>{previewEntry.title}</strong>
                <span className="theater-sub">
                  {formatQueueChit(previewEntry)} · {formatQueueTrackLabel(previewEntry)} ·{" "}
                  {formatBytes(previewEntry.file.bytes)}
                </span>
              </div>
              <button
                type="button"
                className="icon-act-btn"
                data-elastic="1"
                onClick={() => setPreviewId(null)}
                aria-label="Close preview"
              >
                <X size={16} />
              </button>
            </div>
            <div className="theater-stage">
              <video
                key={previewEntry.id}
                controls
                autoPlay
                playsInline
                preload="metadata"
                src={`/files/${previewEntry.id}/media`}
              >
                {previewSubs.map((sub, idx) => (
                  <track
                    key={`${sub.filename}-${idx}`}
                    kind="subtitles"
                    default={idx === 0}
                    label={sub.label || sub.lang || `Subtitle ${idx + 1}`}
                    srcLang={sub.lang || "en"}
                    src={`/files/sub/${previewEntry.id}/${idx}?inline=1`}
                  />
                ))}
              </video>
            </div>
            <div className="theater-foot">
              <span>
                <Film size={12} /> Streamed locally with HTTP Range seeking
                {previewSubs.length > 0 ? ` · ${previewSubs.length} subtitle track${previewSubs.length === 1 ? "" : "s"}` : ""}
              </span>
              <button
                type="button"
                className="firn-btn-ghost"
                data-elastic="1"
                onClick={() => onOpenFile(previewEntry.id)}
              >
                <Play size={13} /> Open in default player
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

interface LibraryRowProps {
  entry: DeskSnapshot["history"][number];
  busy: boolean;
  copied: boolean;
  onCopyPath: (id: string, fullPath: string) => void;
  onAction: (op: QueueActionOp, id?: string, extra?: Record<string, unknown>) => void;
  onRevealFile: (id: string) => void;
  onOpenFile: (id: string) => void;
  onPreview: (id: string) => void;
}

const LibraryRowInner: React.FC<LibraryRowProps> = ({
  entry,
  busy,
  copied,
  onCopyPath,
  onAction,
  onRevealFile,
  onOpenFile,
  onPreview,
}) => {
  const isMissing = Boolean(entry.fileMissing);
  const subList =
    entry.file.subtitles && entry.file.subtitles.length > 0
      ? entry.file.subtitles
      : entry.file.subtitle
        ? [entry.file.subtitle]
        : [];

  // Upgrade #25: show a tidy tail of the path, with the full path in a tooltip.
  const fullPath = entry.file.path;
  const tail = fullPath.split(/[\\/]/).slice(-2).join(" / ");

  return (
    <li
      className={`q-row status-saved ${isMissing ? "is-missing-file" : ""} ${
        entry.watched ? "is-watched" : ""
      }`}
      data-crack-surface="plaque"
      data-refract-lens="card"
      data-refract-only="glass"
    >
      <div className="q-row-top">
        <span className="q-ep-chit">{formatQueueChit(entry)}</span>
        <div className="q-row-main">
          <div className="q-row-title">{entry.title}</div>
          <div className="q-row-meta">
            <span>
              {formatQueueTrackLabel(entry)} · {formatBytes(entry.file.bytes)}
            </span>
            {isMissing && (
              <span className="q-status-tag missing">Moved / Missing</span>
            )}
          </div>
          <div className="q-path-line">
            <span className="q-path-tail" title={fullPath}>
              {tail}
            </span>
            <button
              type="button"
              className="q-path-copy"
              onClick={() => onCopyPath(entry.id, fullPath)}
              aria-label={`Copy full path for ${entry.title}`}
              title={fullPath}
            >
              {copied ? <Check size={11} /> : <Copy size={11} />}
            </button>
            {/* Upgrade #26: subtitles as compact inline badges. */}
            {subList.length > 0 && (
              <span className="q-sub-badges" aria-label="Saved subtitles">
                {subList.slice(0, 4).map((sub, idx) => (
                  <span key={`${sub.filename}-${idx}`} className="q-sub-badge" title={sub.filename}>
                    {sub.lang || sub.filename.split(".").slice(-2, -1)[0] || "sub"}
                  </span>
                ))}
                {subList.length > 4 && (
                  <span className="q-sub-badge">+{subList.length - 4}</span>
                )}
              </span>
            )}
          </div>
        </div>
        <div className="q-row-actions">
          {isMissing ? (
            <button
              type="button"
              className="icon-act-btn"
              data-elastic="1"
              disabled={busy}
              onClick={() => onAction("redownload", entry.id)}
              aria-label={`Re-download ${entry.title}`}
              title="Re-download missing file"
            >
              <RotateCcw size={14} />
            </button>
          ) : (
            <>
              {/* Upgrade #77: in-app Firn Theater preview. */}
              <button
                type="button"
                className="icon-act-btn"
                data-elastic="1"
                onClick={() => onPreview(entry.id)}
                aria-label={`Preview ${entry.title}`}
                title="Preview in Firn Theater"
              >
                <Film size={14} />
              </button>
              <button
                type="button"
                className="icon-act-btn"
                data-elastic="1"
                onClick={() => {
                  if (!entry.watched) onAction("watched", entry.id, { watched: true });
                  onOpenFile(entry.id);
                }}
                aria-label={`Play ${entry.title}`}
                title="Open in default player"
              >
                <Play size={14} />
              </button>
              <button
                type="button"
                className="icon-act-btn"
                data-elastic="1"
                onClick={() => onRevealFile(entry.id)}
                aria-label={`Show ${entry.title} in Explorer`}
                title="Show in Explorer"
              >
                <FolderOpen size={14} />
              </button>
              {/* Upgrade #75: watched / unwatched toggle. */}
              <button
                type="button"
                className={`icon-act-btn watched-toggle ${entry.watched ? "is-on" : ""}`}
                data-elastic="1"
                disabled={busy}
                onClick={() =>
                  onAction("watched", entry.id, { watched: !entry.watched })
                }
                aria-label={
                  entry.watched
                    ? `Mark ${entry.title} unwatched`
                    : `Mark ${entry.title} watched`
                }
                aria-pressed={Boolean(entry.watched)}
                title={entry.watched ? "Watched — click to mark unwatched" : "Mark watched"}
              >
                {entry.watched ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
            </>
          )}
        </div>
      </div>
    </li>
  );
};

const LibraryRow = React.memo(LibraryRowInner);
export const QueueDrawer = React.memo(
  QueueDrawerInner,
  (prev, next) => !prev.open && !next.open,
);
