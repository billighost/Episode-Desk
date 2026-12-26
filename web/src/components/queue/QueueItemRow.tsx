import React from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  ExternalLink,
  FolderOpen,
  Play,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type {
  QueueActionOp,
  QueueItem,
  QueueStatus,
  SubtitleSelection,
} from "../../types/queue";
import {
  formatBytes,
  formatEta,
  formatSpeed,
  isActiveJob,
} from "../../utils/episodes";

const STATUS_LABELS: Record<QueueStatus, string> = {
  queued: "Queued",
  running: "Downloading",
  verification: "Verify in Brave",
  cancelling: "Cancelling",
  manual: "Waiting for file",
  importing: "Saving",
  saved: "Done",
  cancelled: "Cancelled",
  error: "Failed",
};

export function formatQueueChit(item: {
  provider?: string;
  isMovie?: boolean;
  season?: number;
  episode: number;
}): string {
  if (item.isMovie) return "FILM";
  if (item.provider === "movies" && item.season && item.season > 0) {
    return `S${String(item.season).padStart(2, "0")}E${String(item.episode).padStart(
      2,
      "0",
    )}`;
  }
  return `E${item.episode}`;
}

export function formatQueueTrackLabel(item: {
  provider?: string;
  audio: "sub" | "dub";
  subtitleLang?: string | null;
  subtitleLabel?: string | null;
  subtitles?: SubtitleSelection[];
  file?: {
    quality: number | null;
    muxed?: boolean;
    subtitle?: { label: string } | null;
    subtitles?: Array<{ label: string }>;
  };
  quality: number;
}): string {
  if (item.file && !item.file.quality) return "Imported";
  const q = item.file?.quality || item.quality;
  if (item.provider === "movies") {
    const muxTag = item.file?.muxed ? " · MKV" : "";
    const savedSubs = item.file?.subtitles;
    if (savedSubs && savedSubs.length > 1) {
      return `${q}p${muxTag} · Video + ${savedSubs.length} subs`;
    }
    if (item.file?.subtitle) {
      return `${q}p${muxTag} · Video + ${item.file.subtitle.label}`;
    }
    if (item.subtitles && item.subtitles.length > 1) {
      return `${q}p · ${item.subtitles.length} subs`;
    }
    if (item.subtitleLang) {
      return `${q}p · ${item.subtitleLabel || item.subtitleLang} sub`;
    }
    return `${q}p${muxTag}`;
  }
  return `${q}p · ${item.audio === "dub" ? "Dub" : "Sub"}`;
}

interface QueueItemRowProps {
  item: QueueItem;
  pendingIndex: number;
  pendingTotal: number;
  busy: boolean;
  dragEnabled?: boolean;
  dragActive?: boolean;
  isDragging?: boolean;
  /** "top" = drop before this row, "bottom" = drop after it. */
  dragOverSide?: "top" | "bottom" | null;
  onDragStart?: (id: string) => void;
  onDragOver?: (id: string, side: "top" | "bottom") => void;
  onDragEnd?: () => void;
  onDropOn?: (targetId: string, side: "top" | "bottom") => void;
  onAction: (op: QueueActionOp, id: string) => void;
  onRevealFile: (id: string) => void;
  onOpenFile: (id: string) => void;
  onFocusVerification: () => void;
  onLaunchBrave: () => void;
}

const QueueItemRowInner: React.FC<QueueItemRowProps> = ({
  item,
  pendingIndex,
  pendingTotal,
  busy,
  dragEnabled = false,
  dragActive = false,
  isDragging = false,
  dragOverSide = null,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDropOn,
  onAction,
  onRevealFile,
  onOpenFile,
  onFocusVerification,
  onLaunchBrave,
}) => {
  const active = isActiveJob(item.status);
  const canRemove = !active;
  const isMissing = item.status === "saved" && Boolean(item.fileMissing);
  const canRetry =
    item.status === "cancelled" || item.status === "error" || isMissing;
  const chit = formatQueueChit(item);
  const unitLabel = item.isMovie ? "movie" : `episode ${item.episode}`;

  const needsBraveLaunch =
    item.status === "error" &&
    /brave|remote-debugging|debugging listener/i.test(item.detail || "");

  const prog = item.status === "running" ? item.progress : null;
  const hasByteStream = Boolean(prog && prog.receivedBytes > 0);
  const speedText = prog ? formatSpeed(prog.bytesPerSec) : "";
  const etaText = prog ? formatEta(prog.etaSeconds) : "";
  const chunksTotal = prog?.chunksTotal && prog.chunksTotal > 1 ? prog.chunksTotal : 0;
  const chunksDone = prog?.chunksDone ?? 0;
  const connections = prog?.connections ?? 0;

  const canDrag = dragEnabled && item.status === "queued" && pendingTotal > 1;
  // Any row can receive a drop while a drag is in progress (dropping on a
  // non-queued row sends the dragged item to the end of the waiting list).
  const canReceiveDrop = dragEnabled && dragActive && Boolean(onDragOver);

  const dropSideFromEvent = (e: React.DragEvent<HTMLLIElement>): "top" | "bottom" => {
    if (item.status !== "queued") return "bottom";
    const rect = e.currentTarget.getBoundingClientRect();
    return e.clientY > rect.top + rect.height / 2 ? "bottom" : "top";
  };

  return (
    <li
      className={`q-row status-${item.status} ${
        isMissing ? "is-missing-file" : ""
      } ${isDragging ? "is-dragging" : ""} ${
        dragOverSide ? `is-drag-over is-drag-over-${dragOverSide}` : ""
      }`}
      data-crack-surface="plaque"
      data-refract-lens="card"
      data-refract-only="glass"
      draggable={canDrag || undefined}
      onDragStart={(e) => {
        if (!canDrag) return;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", item.id);
        // A transparent drag image keeps the row's rounded styling clean.
        onDragStart?.(item.id);
      }}
      onDragOver={(e) => {
        if (!canReceiveDrop || !onDragOver) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        onDragOver(item.id, dropSideFromEvent(e));
      }}
      onDrop={(e) => {
        if (!canReceiveDrop || !onDropOn) return;
        e.preventDefault();
        onDropOn(item.id, dropSideFromEvent(e));
      }}
      onDragEnd={() => onDragEnd?.()}
    >
      <div className="q-row-top">
        {canDrag && (
          <span className="q-drag-handle" aria-hidden="true" title="Drag to reorder">
            ⠿
          </span>
        )}
        <span className="q-ep-chit">{chit}</span>

        <div className="q-row-main">
          <div className="q-row-title">{item.title}</div>
          <div className="q-row-meta">
            <span>{formatQueueTrackLabel(item)}</span>
            {isMissing ? (
              <span className="q-status-tag missing">Moved / Missing</span>
            ) : (
              <span className="q-status-tag">{STATUS_LABELS[item.status]}</span>
            )}
          </div>
        </div>

        <div className="q-row-actions">
          {/* Upgrade #30: with a single item waiting there is nowhere to move
              to, so the arrows are hidden rather than shown disabled. */}
          {item.status === "queued" && pendingTotal > 1 && (
            <>
              <button
                type="button"
                className="icon-act-btn"
                data-elastic="1"
                disabled={busy || pendingIndex <= 0}
                onClick={(e) => onAction(e.shiftKey ? "top" : "up", item.id)}
                onKeyDown={(e) => {
                  // Upgrade #31: Shift+Up jumps straight to the front.
                  if (e.shiftKey && e.key === "ArrowUp") {
                    e.preventDefault();
                    onAction("top", item.id);
                  }
                }}
                aria-label={`Move ${unitLabel} up`}
                title="Move up (Shift to move to top)"
              >
                <ArrowUp size={13} />
              </button>
              <button
                type="button"
                className="icon-act-btn"
                data-elastic="1"
                disabled={busy || pendingIndex >= pendingTotal - 1}
                onClick={() => onAction("down", item.id)}
                aria-label={`Move ${unitLabel} down`}
                title="Move down"
              >
                <ArrowDown size={13} />
              </button>
            </>
          )}

          {item.status === "queued" && pendingIndex > 0 && (
            <button
              type="button"
              className="icon-act-btn"
              data-elastic="1"
              disabled={busy}
              onClick={() => onAction("top", item.id)}
              aria-label={`Move ${unitLabel} to top`}
              title="Move to top"
            >
              <ArrowUpToLine size={13} />
            </button>
          )}

          {active && (
            <button
              type="button"
              className="icon-act-btn"
              data-elastic="1"
              disabled={busy || item.status === "cancelling"}
              onClick={() => onAction("cancel", item.id)}
              aria-label={`Cancel ${unitLabel}`}
              title="Cancel"
            >
              <X size={14} />
            </button>
          )}

          {canRetry && (
            <button
              type="button"
              className="icon-act-btn"
              data-elastic="1"
              disabled={busy}
              onClick={() => onAction("retry", item.id)}
              aria-label={isMissing ? `Re-download ${unitLabel}` : `Retry ${unitLabel}`}
              title={isMissing ? "Re-download missing file" : "Retry"}
            >
              <RotateCcw size={13} />
            </button>
          )}

          {item.status === "saved" && !isMissing && (
            <>
              <button
                type="button"
                className="icon-act-btn"
                data-elastic="1"
                onClick={() => onOpenFile(item.id)}
                aria-label={`Play ${unitLabel}`}
                title="Open in default player"
              >
                <Play size={13} />
              </button>
              <button
                type="button"
                className="icon-act-btn"
                data-elastic="1"
                onClick={() => onRevealFile(item.id)}
                aria-label={`Show ${unitLabel} in folder`}
                title="Show in Explorer"
              >
                <FolderOpen size={13} />
              </button>
            </>
          )}

          {canRemove && (
            <button
              type="button"
              className="icon-act-btn danger-act"
              data-elastic="1"
              disabled={busy}
              onClick={() => onAction("remove", item.id)}
              aria-label={`Remove ${unitLabel}`}
              title="Remove from queue"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </div>

      {(active || item.status === "error") && item.detail && (
        <p className="q-row-detail">{item.detail}</p>
      )}

      {item.status === "verification" && (
        <div className="q-inline-helper">
          <button
            type="button"
            className="firn-btn-ghost q-helper-btn"
            data-elastic="1"
            onClick={onFocusVerification}
          >
            <ExternalLink size={12} />
            Bring Verification Tab to Front
          </button>
        </div>
      )}

      {needsBraveLaunch && (
        <div className="q-inline-helper">
          <button
            type="button"
            className="firn-btn-ghost q-helper-btn"
            data-elastic="1"
            disabled={busy}
            onClick={onLaunchBrave}
          >
            <ExternalLink size={12} />
            Launch Brave
          </button>
        </div>
      )}

      {item.status === "running" && (
        hasByteStream && prog ? (
          <div className="q-byte-progress-wrap">
            {/* Upgrade #48: announce real progress; a null percent means the
                server has not reported a total yet. */}
            <div
              className="q-byte-track"
              role={prog.percent != null ? "progressbar" : undefined}
              aria-label={
                prog.percent != null ? `${unitLabel} download progress` : undefined
              }
              aria-valuemin={prog.percent != null ? 0 : undefined}
              aria-valuemax={prog.percent != null ? 100 : undefined}
              aria-valuenow={prog.percent ?? undefined}
              aria-valuetext={
                prog.percent != null
                  ? `${prog.percent}% · ${formatBytes(prog.receivedBytes)} downloaded`
                  : undefined
              }
            >
              <div
                className={`q-byte-fill ${
                  prog.percent == null ? "indeterminate" : ""
                }`}
                style={
                  prog.percent != null
                    ? { transform: `scaleX(${Math.max(0.03, Math.min(1, prog.percent / 100))})` }
                    : undefined
                }
              />
            </div>
            <div className="q-byte-telemetry">
              <span>
                {formatBytes(prog.receivedBytes)}
                {prog.totalBytes > 0
                  ? ` / ${formatBytes(prog.totalBytes)}`
                  : ""}
                {prog.percent != null ? ` · ${prog.percent}%` : ""}
              </span>
              <span>
                {[speedText, etaText].filter(Boolean).join(" · ") || "Streaming…"}
              </span>
            </div>
            {chunksTotal > 0 && (
              <div className="q-chunk-telemetry" aria-label="Parallel chunk download progress">
                <div className="q-chunk-grid" aria-hidden="true">
                  {Array.from({ length: chunksTotal }).map((_, idx) => (
                    <span
                      key={idx}
                      className={`q-chunk-pip ${
                        idx < chunksDone
                          ? "is-done"
                          : idx < chunksDone + Math.max(connections, 1)
                            ? "is-active"
                            : ""
                      }`}
                    />
                  ))}
                </div>
                <span className="q-chunk-label">
                  {chunksDone}/{chunksTotal} chunks
                  {connections > 0 ? ` · ${connections} conn` : ""}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div
            className="q-progress-steps"
            role="status"
            aria-label={`${STATUS_LABELS[item.status]} — ${item.detail || "working"}`}
          >
            {[1, 2, 3, 4].map((stepNum) => {
              const currentStep = Math.min(4, Math.max(1, (item.stage || 0) + 1));
              const cls =
                stepNum < currentStep
                  ? "filled"
                  : stepNum === currentStep
                    ? "active"
                    : "";
              return <span key={stepNum} className={`q-step-bar ${cls}`} />;
            })}
          </div>
        )
      )}
    </li>
  );
};

export const QueueItemRow = React.memo(QueueItemRowInner);
