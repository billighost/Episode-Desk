import React from "react";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type { QueueActionOp, QueueItem, QueueStatus } from "../../types/queue";
import { isActiveJob } from "../../utils/episodes";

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

interface QueueItemRowProps {
  item: QueueItem;
  pendingIndex: number;
  pendingTotal: number;
  busy: boolean;
  onAction: (op: QueueActionOp, id: string) => void;
}

export const QueueItemRow: React.FC<QueueItemRowProps> = ({
  item,
  pendingIndex,
  pendingTotal,
  busy,
  onAction,
}) => {
  const active = isActiveJob(item.status);
  const canRemove = !active;
  const canRetry = item.status === "cancelled" || item.status === "error";

  return (
    <li className={`q-row status-${item.status}`}>
      <div className="q-row-top">
        <span className="q-ep-chit">E{item.episode}</span>

        <div className="q-row-main">
          <div className="q-row-title">{item.title}</div>
          <div className="q-row-meta">
            <span>
              {item.file && !item.file.quality
                ? "Imported"
                : `${item.file?.quality || item.quality}p · ${
                    item.audio === "dub" ? "Dub" : "Sub"
                  }`}
            </span>
            <span className="q-status-tag">{STATUS_LABELS[item.status]}</span>
          </div>
        </div>

        <div className="q-row-actions">
          {item.status === "queued" && (
            <>
              <button
                type="button"
                className="icon-act-btn"
                disabled={busy || pendingIndex <= 0}
                onClick={() => onAction("up", item.id)}
                aria-label={`Move episode ${item.episode} up`}
                title="Move up"
              >
                <ArrowUp size={13} />
              </button>
              <button
                type="button"
                className="icon-act-btn"
                disabled={busy || pendingIndex >= pendingTotal - 1}
                onClick={() => onAction("down", item.id)}
                aria-label={`Move episode ${item.episode} down`}
                title="Move down"
              >
                <ArrowDown size={13} />
              </button>
            </>
          )}

          {active && (
            <button
              type="button"
              className="icon-act-btn"
              disabled={busy || item.status === "cancelling"}
              onClick={() => onAction("cancel", item.id)}
              aria-label={`Cancel episode ${item.episode}`}
              title="Cancel"
            >
              <X size={14} />
            </button>
          )}

          {canRetry && (
            <button
              type="button"
              className="icon-act-btn"
              disabled={busy}
              onClick={() => onAction("retry", item.id)}
              aria-label={`Retry episode ${item.episode}`}
              title="Retry"
            >
              <RotateCcw size={13} />
            </button>
          )}

          {item.status === "saved" && (
            <a
              className="icon-act-btn"
              href={`/files/${item.id}`}
              aria-label={`Save another copy of episode ${item.episode}`}
              title="Save a copy"
            >
              <ArrowDownToLine size={13} />
            </a>
          )}

          {canRemove && (
            <button
              type="button"
              className="icon-act-btn"
              disabled={busy}
              onClick={() => onAction("remove", item.id)}
              aria-label={`Remove episode ${item.episode}`}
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

      {item.status === "running" && (
        <div className="q-progress-steps" aria-hidden="true">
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
      )}
    </li>
  );
};
