import React, { useMemo, useState } from "react";
import { ArrowDownToLine, Pause, Play, Search, X } from "lucide-react";
import type {
  DeskSnapshot,
  QueueActionOp,
} from "../../types/queue";
import { formatBytes, isActiveJob } from "../../utils/episodes";
import { QueueItemRow } from "./QueueItemRow";

interface QueueDrawerProps {
  open: boolean;
  snapshot: DeskSnapshot | null;
  busy: boolean;
  onClose: () => void;
  onAction: (op: QueueActionOp, id?: string) => void;
  onManualImport: (id: string, file: File) => Promise<boolean>;
}

export const QueueDrawer: React.FC<QueueDrawerProps> = ({
  open,
  snapshot,
  busy,
  onClose,
  onAction,
  onManualImport,
}) => {
  const [tab, setTab] = useState<"queue" | "library">("queue");
  const [libFilter, setLibFilter] = useState<string>("");

  const items = snapshot?.items || [];
  const library = snapshot?.history || [];

  const { ordered, pending, activeCount, doneCount, stoppedCount } = useMemo(() => {
    const activeList = items.filter((i) => isActiveJob(i.status));
    const pendingList = items.filter((i) => i.status === "queued");
    const rest = items
      .filter((i) => !isActiveJob(i.status) && i.status !== "queued")
      .sort((a, b) => (b.ended || 0) - (a.ended || 0));

    return {
      ordered: [...activeList, ...pendingList, ...rest],
      pending: pendingList,
      activeCount: activeList.length,
      doneCount: items.filter((i) => i.status === "saved").length,
      stoppedCount: items.filter(
        (i) => i.status === "cancelled" || i.status === "error",
      ).length,
    };
  }, [items]);

  const filteredLibrary = useMemo(() => {
    const q = libFilter.trim().toLowerCase();
    if (!q) return library;
    return library.filter((entry) =>
      `${entry.title} ${entry.episode} ${entry.file.filename}`
        .toLowerCase()
        .includes(q),
    );
  }, [libFilter, library]);

  if (!open) return null;

  const hasClearable = doneCount + stoppedCount > 0;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="side-drawer" aria-label="Downloads">
        <div className="drawer-head">
          <div className="seg-control" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "queue"}
              className={tab === "queue" ? "active" : ""}
              onClick={() => setTab("queue")}
            >
              Queue ({items.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "library"}
              className={tab === "library" ? "active" : ""}
              onClick={() => setTab("library")}
            >
              Saved ({library.length})
            </button>
          </div>

          <button
            type="button"
            className="icon-act-btn"
            onClick={onClose}
            aria-label="Close panel"
          >
            <X size={16} />
          </button>
        </div>

        <div className="drawer-body">
          {tab === "queue" ? (
            <>
              <div className="queue-metrics">
                <div className="queue-metric-cell">
                  <b>{String(activeCount).padStart(2, "0")}</b>
                  <span>Active</span>
                </div>
                <div className="queue-metric-cell">
                  <b>{String(pending.length).padStart(2, "0")}</b>
                  <span>Waiting</span>
                </div>
                <div className="queue-metric-cell">
                  <b>{String(doneCount).padStart(2, "0")}</b>
                  <span>Done</span>
                </div>
                <div className="queue-metric-cell">
                  <b>{String(stoppedCount).padStart(2, "0")}</b>
                  <span>Stopped</span>
                </div>
              </div>

              {(items.length > 0 || snapshot?.paused) && (
                <div className="queue-controls-bar">
                  <button
                    type="button"
                    className="firn-btn-ghost"
                    disabled={busy}
                    onClick={() => onAction(snapshot?.paused ? "resume" : "pause")}
                  >
                    {snapshot?.paused ? <Play size={13} /> : <Pause size={13} />}
                    {snapshot?.paused ? "Resume" : "Pause"}
                  </button>

                  {hasClearable && (
                    <button
                      type="button"
                      className="firn-btn-ghost"
                      disabled={busy}
                      onClick={() => onAction("clear-finished")}
                    >
                      Clear done &amp; cancelled
                    </button>
                  )}
                </div>
              )}

              {!ordered.length ? (
                <div
                  style={{
                    padding: "48px 16px",
                    textAlign: "center",
                    color: "var(--ink-2)",
                    fontSize: 13.5,
                  }}
                >
                  Queue is empty. Select an anime and choose episodes to download.
                </div>
              ) : (
                <ul className="queue-items-list">
                  {ordered.map((item) => (
                    <QueueItemRow
                      key={item.id}
                      item={item}
                      pendingIndex={pending.indexOf(item)}
                      pendingTotal={pending.length}
                      busy={busy}
                      onAction={(op, id) => onAction(op, id)}
                      onManualImport={onManualImport}
                    />
                  ))}
                </ul>
              )}
            </>
          ) : (
            <>
              <div className="range-hollow-input" style={{ height: 40 }}>
                <Search size={14} />
                <input
                  type="search"
                  value={libFilter}
                  onChange={(e) => setLibFilter(e.target.value)}
                  placeholder="Filter saved episodes…"
                  aria-label="Filter saved episodes"
                />
              </div>

              {!filteredLibrary.length ? (
                <div
                  style={{
                    padding: "48px 16px",
                    textAlign: "center",
                    color: "var(--ink-2)",
                    fontSize: 13.5,
                  }}
                >
                  {libFilter ? "No matching saved episodes." : "No saved episodes yet."}
                </div>
              ) : (
                <ul className="queue-items-list">
                  {filteredLibrary.map((entry) => (
                    <li key={entry.id} className="q-row status-saved">
                      <div className="q-row-top">
                        <span className="q-ep-chit">E{entry.episode}</span>
                        <div className="q-row-main">
                          <div className="q-row-title">{entry.title}</div>
                          <div className="q-row-meta">
                            <span>
                              {entry.file.quality
                                ? `${entry.file.quality}p · ${
                                    entry.audio === "dub" ? "Dub" : "Sub"
                                  }`
                                : "Imported"}{" "}
                              · {formatBytes(entry.file.bytes)}
                            </span>
                          </div>
                          <div
                            style={{
                              marginTop: 4,
                              fontFamily: "var(--font-mono)",
                              fontSize: 10,
                              color: "var(--saved-ink)",
                              overflowWrap: "anywhere",
                            }}
                          >
                            {entry.file.path}
                          </div>
                        </div>
                        <a
                          className="icon-act-btn"
                          href={`/files/${entry.id}`}
                          aria-label={`Save another copy of episode ${entry.episode}`}
                          title="Save a copy"
                        >
                          <ArrowDownToLine size={14} />
                        </a>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </aside>
    </>
  );
};
