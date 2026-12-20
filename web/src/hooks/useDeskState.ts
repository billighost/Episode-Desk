import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AudioTrack,
  DeskPreferences,
  DeskSnapshot,
  JobProvider,
  QueueActionOp,
  QueueStatus,
  SubtitleSelection,
  TransferProgress,
  VideoQuality,
} from "../types/queue";
import { DASHBOARD_TAB_ID } from "../utils/tabId";

export interface QueueBatchPayload {
  provider?: JobProvider;
  title: string;
  episodes?: string;
  seasonsBatch?: Array<{ season: number; episodes: number[] }>;
  seasonSubfolder?: boolean;
  season?: number;
  isMovie?: boolean;
  subtitleLang?: string | null;
  subtitleLabel?: string | null;
  subtitles?: SubtitleSelection[];
  muxSubtitles?: boolean;
  expectedBytes?: number | null;
  detailPath?: string;
  subjectId?: string;
  searchQuery?: string;
  quality?: VideoQuality;
  audio?: AudioTrack;
  fallback?: boolean;
  catalogueUrl?: string | null;
  poster?: string | null;
  episodeUrls?: Record<string, string>;
}

export interface ToastNotice {
  id: number;
  message: string;
  tone?: "default" | "error";
  /** Upgrade #38: optional one-click follow-up on the toast. */
  actionLabel?: string;
  onAction?: () => void;
}

interface ProgressEventPayload {
  id: string;
  stage: number;
  detail: string;
  status: QueueStatus;
  progress: TransferProgress | null;
  retryCount?: number;
}

export function useDeskState() {
  const [snapshot, setSnapshot] = useState<DeskSnapshot | null>(null);
  const [online, setOnline] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const revRef = useRef<number>(0);
  const toastTimerRef = useRef<number | undefined>(undefined);
  // Coalesced progress patches (SSE ~200ms stream) live in refs so any full
  // snapshot application — SSE, refresh, or a POST action response — can drop
  // stale in-flight patches instead of letting them overwrite newer state.
  const pendingProgressRef = useRef<Map<string, ProgressEventPayload>>(new Map());
  const progressTimerRef = useRef<number | undefined>(undefined);
  const progressEpochRef = useRef<number>(0);
  const clearPendingProgress = useCallback(() => {
    progressEpochRef.current += 1;
    pendingProgressRef.current.clear();
    if (progressTimerRef.current != null) {
      window.clearTimeout(progressTimerRef.current);
      progressTimerRef.current = undefined;
    }
  }, []);

  const notify = useCallback(
    (
      message: string,
      tone: "default" | "error" = "default",
      action?: { label: string; onClick: () => void },
    ) => {
      window.clearTimeout(toastTimerRef.current);
      setToast({
        id: Date.now(),
        message,
        tone,
        actionLabel: action?.label,
        onAction: action?.onClick,
      });
      toastTimerRef.current = window.setTimeout(
        () => {
          setToast(null);
        },
        action ? 6500 : 3800,
      );
    },
    [],
  );

  // Upgrade #38: pause the toast countdown while the pointer rests on it and
  // restart a short countdown when the pointer leaves, so it never sticks.
  const holdToast = useCallback(() => {
    window.clearTimeout(toastTimerRef.current);
  }, []);

  const resumeToast = useCallback(() => {
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 2200);
  }, []);

  const dismissToast = useCallback(() => {
    window.clearTimeout(toastTimerRef.current);
    setToast(null);
  }, []);

  const refreshState = useCallback(async () => {
    const ticket = revRef.current;
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) throw Error("Offline");
      const data = (await res.json()) as DeskSnapshot;
      if (revRef.current === ticket) {
        clearPendingProgress();
        setSnapshot((prev) => mergeTheater(data, prev));
        setOnline(true);
      }
    } catch {
      setOnline(false);
    }
  }, [clearPendingProgress]);

  // Upgrade #15: on-demand refresh (drawer open, reconnect). Uses the POST
  // refresh route so the client never needs a background poll while SSE is up.
  const refreshNow = useCallback(async () => {
    try {
      const res = await fetch("/api/state/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) throw Error("Offline");
      const data = (await res.json()) as DeskSnapshot;
      clearPendingProgress();
      setSnapshot((prev) => mergeTheater(data, prev));
      setOnline(true);
    } catch {
      setOnline(false);
    }
  }, [clearPendingProgress]);

  // Upgrade #3 + #15: Real-time SSE event stream (/api/events). No polling
  // interval runs while SSE is healthy — refreshes happen on reconnect and
  // when a drawer opens. A slow fallback poll only exists when EventSource is
  // unavailable.
  useEffect(() => {
    let alive = true;
    let source: EventSource | null = null;
    let reconnectTimer: number | undefined;
    let fallbackInterval: number | undefined;
    let hadError = false;
    // Coalesce the ~200ms progress stream so bursts (multiple lanes, chunk
    // events) collapse into at most one React update per 220ms window.
    const pendingProgress = pendingProgressRef.current;

    const applyProgressPatches = (patches: Map<string, ProgressEventPayload>) => {
      if (!patches.size) return;
      const epoch = progressEpochRef.current;
      const snapshotPatches = new Map(patches);
      patches.clear();
      setSnapshot((prev) => {
        if (!prev || epoch !== progressEpochRef.current) return prev;
        let changed = false;
        const nextItems = prev.items.map((item) => {
          const patch = snapshotPatches.get(item.id);
          if (!patch) return item;
          changed = true;
          return {
            ...item,
            stage: patch.stage,
            detail: patch.detail,
            status: patch.status,
            progress: patch.progress,
            retryCount: patch.retryCount ?? item.retryCount,
          };
        });
        return changed ? { ...prev, items: nextItems } : prev;
      });
      setOnline(true);
    };

    const flushProgress = () => {
      progressTimerRef.current = undefined;
      applyProgressPatches(pendingProgress);
    };

    const dropProgress = () => {
      progressEpochRef.current += 1;
      pendingProgress.clear();
      if (progressTimerRef.current != null) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = undefined;
      }
    };

    function connectSse() {
      if (!alive || typeof EventSource === "undefined") return;
      source?.close();
      const es = new EventSource("/api/events");
      source = es;

      es.addEventListener("snapshot", (ev) => {
        if (!alive) return;
        try {
          progressEpochRef.current += 1;
          pendingProgress.clear();
          if (progressTimerRef.current != null) {
            window.clearTimeout(progressTimerRef.current);
            progressTimerRef.current = undefined;
          }
          const data = JSON.parse((ev as MessageEvent).data) as DeskSnapshot;
          setSnapshot((prev) => ({
            ...data,
            // queue.snapshot() does not carry the LAN theater block; keep the
            // last known theater state instead of dropping it on every tick.
            theater: data.theater !== undefined ? data.theater : prev?.theater ?? null,
          }));
          setOnline(true);
        } catch {}
      });

      es.addEventListener("progress", (ev) => {
        if (!alive) return;
        try {
          const patch = JSON.parse(
            (ev as MessageEvent).data,
          ) as ProgressEventPayload;
          pendingProgress.set(patch.id, patch);
          // Lead with an immediate update for the first event, then batch the
          // rest of the burst behind a short timer.
          if (progressTimerRef.current == null) {
            applyProgressPatches(pendingProgress);
            progressTimerRef.current = window.setTimeout(flushProgress, 220);
          }
        } catch {}
      });

      // Upgrade #82: the server announces when the last queued item drains.
      es.addEventListener("batch-complete", (ev) => {
        if (!alive) return;
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { action?: string };
          if (data.action === "notify") {
            notify("Queue finished — all downloads are done.");
          } else if (data.action === "sleep") {
            notify("Queue finished — putting the PC to sleep.");
          }
        } catch {}
      });

      es.onopen = () => {
        if (!alive) return;
        // A reconnect may have missed events while offline; re-sync once.
        if (hadError) {
          hadError = false;
          void refreshNow();
        }
      };

      es.onerror = () => {
        es.close();
        hadError = true;
        dropProgress();
        if (alive) {
          window.clearTimeout(reconnectTimer);
          reconnectTimer = window.setTimeout(connectSse, 2000);
        }
      };
    }

    void refreshState();
    if (typeof EventSource === "undefined") {
      // Ancient browser fallback: keep a slow poll so the desk still updates.
      fallbackInterval = window.setInterval(() => {
        if (alive) void refreshState();
      }, 5000);
    } else {
      connectSse();
    }

    return () => {
      alive = false;
      source?.close();
      window.clearTimeout(reconnectTimer);
      dropProgress();
      window.clearInterval(fallbackInterval);
    };
  }, [clearPendingProgress, notify, refreshNow, refreshState]);

  const postJson = useCallback(
    async <T extends DeskSnapshot>(
      route: string,
      payload: unknown,
    ): Promise<T | null> => {
      setBusy(true);
      revRef.current += 1;
      try {
        const res = await fetch(`/api/${route}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = (await res.json()) as T & { error?: string };
        if (!res.ok) {
          throw Error(data.error || "Request could not be completed.");
        }
        revRef.current += 1;
        clearPendingProgress();
        setSnapshot((prev) => mergeTheater(data, prev));
        setOnline(true);
        return data;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Action failed.";
        notify(msg, "error");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [clearPendingProgress, notify],
  );

  const addEpisodes = useCallback(
    async (
      payload: QueueBatchPayload,
      options?: { onViewQueue?: () => void },
    ): Promise<number> => {
      const res = await postJson<DeskSnapshot & { added: number }>("jobs", {
        ...payload,
        dashboardTab: DASHBOARD_TAB_ID,
      });
      if (!res) return 0;
      const action = options?.onViewQueue
        ? { label: "View Queue →", onClick: options.onViewQueue }
        : undefined;
      if (payload.isMovie) {
        notify(`Queued movie · ${payload.title}`, "default", action);
      } else if (payload.seasonsBatch && payload.seasonsBatch.length > 1) {
        notify(
          `Queued ${res.added} episodes across ${payload.seasonsBatch.length} seasons · ${payload.title}`,
          "default",
          action,
        );
      } else {
        notify(
          `Queued ${res.added} ${res.added === 1 ? "episode" : "episodes"} · ${payload.title}`,
          "default",
          action,
        );
      }
      return res.added;
    },
    [notify, postJson],
  );

  const queueAction = useCallback(
    async (op: QueueActionOp, id?: string, extra?: Record<string, unknown>) => {
      const res = await postJson("queue", {
        op,
        id,
        ...(extra || {}),
        dashboardTab: DASHBOARD_TAB_ID,
      });
      if (res && op === "clear-finished") {
        notify("Cleared finished and cancelled items.");
      } else if (res && op === "redownload") {
        notify("Re-queued missing item for download.");
      } else if (res && op === "watched") {
        notify(extra?.watched ? "Marked as watched." : "Marked as unwatched.");
      }
      return res;
    },
    [notify, postJson],
  );

  const savePreferences = useCallback(
    async (prefs: Partial<DeskPreferences>) => {
      const res = await postJson("preferences", prefs);
      if (res) notify("Settings saved.");
      return res;
    },
    [notify, postJson],
  );

  // Upgrade #65: adopt files that already exist in the folder.
  const scanLibrary = useCallback(async () => {
    setBusy(true);
    revRef.current += 1;
    try {
      const res = await fetch("/api/library/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as DeskSnapshot & {
        added?: number;
        error?: string;
      };
      if (!res.ok) throw Error(data.error || "Could not scan the folder.");
      revRef.current += 1;
      setSnapshot((prev) => mergeTheater(data, prev));
      setOnline(true);
      const added = data.added ?? 0;
      notify(
        added > 0
          ? `Found ${added} saved ${added === 1 ? "file" : "files"} in your folder.`
          : "No new files found in your folder.",
      );
      return added;
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not scan the folder.", "error");
      return 0;
    } finally {
      setBusy(false);
    }
  }, [notify]);

  // Upgrade #68: a batch that was cut off by a crash or shutdown.
  const resumeInterrupted = useCallback(async () => {
    setBusy(true);
    revRef.current += 1;
    try {
      const res = await fetch("/api/queue/resume-interrupted", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as DeskSnapshot & {
        resumed?: number;
        error?: string;
      };
      if (!res.ok) throw Error(data.error || "Could not resume the batch.");
      revRef.current += 1;
      setSnapshot((prev) => mergeTheater(data, prev));
      notify(
        data.resumed
          ? `Resumed ${data.resumed} interrupted ${data.resumed === 1 ? "download" : "downloads"}.`
          : "Nothing left to resume.",
      );
      return data.resumed ?? 0;
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not resume the batch.", "error");
      return 0;
    } finally {
      setBusy(false);
    }
  }, [notify]);

  const revealFile = useCallback(
    async (id: string) => {
      try {
        const res = await fetch("/api/files/reveal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw Error(data.error || "Could not reveal file.");
      } catch (err) {
        notify(err instanceof Error ? err.message : "Could not reveal file.", "error");
        void refreshState();
      }
    },
    [notify, refreshState],
  );

  const openFile = useCallback(
    async (id: string) => {
      try {
        const res = await fetch("/api/files/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw Error(data.error || "Could not open file.");
      } catch (err) {
        notify(err instanceof Error ? err.message : "Could not open file.", "error");
        void refreshState();
      }
    },
    [notify, refreshState],
  );

  const focusVerificationTab = useCallback(
    async (prefer: "download" | "catalog" = "download") => {
      try {
        const res = await fetch("/api/brave/focus", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prefer }),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw Error(data.error || "Could not focus Brave tab.");
        notify("Focused verification tab in Brave.");
      } catch (err) {
        notify(
          err instanceof Error ? err.message : "Could not focus Brave tab.",
          "error",
        );
      }
    },
    [notify],
  );

  const launchBrave = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/brave/launch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as {
        connected?: boolean;
        message?: string;
        error?: string;
      };
      if (!res.ok) throw Error(data.error || "Could not launch Brave.");
      notify(data.message || "Opened Brave.");
      return Boolean(data.connected);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not launch Brave.", "error");
      return false;
    } finally {
      setBusy(false);
    }
  }, [notify]);

  const importManualVideo = useCallback(
    async (jobId: string, file: File): Promise<boolean> => {
      setBusy(true);
      try {
        const res = await fetch(`/api/import/${encodeURIComponent(jobId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: file,
        });
        const data = (await res.json()) as DeskSnapshot & { error?: string };
        if (!res.ok) throw Error(data.error || "Could not import video.");
        revRef.current += 1;
        setSnapshot((prev) => mergeTheater(data, prev));
        notify("Saved video to library folder.");
        return true;
      } catch (err) {
        notify(err instanceof Error ? err.message : "Import failed.", "error");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [notify],
  );

  // Upgrade #73: open the series folder (or the library root) in Explorer.
  const openFolder = useCallback(
    async (
      target?:
        | string
        | { title: string; season?: number; isMovie?: boolean }
        | { id: string },
      id?: string,
    ) => {
      try {
        let payload: Record<string, unknown> = {};
        if (typeof target === "string") {
          if (target) payload = { folder: target };
        } else if (target && "id" in target) {
          payload = { id: target.id };
        } else if (target && "title" in target) {
          payload = {
            title: target.title,
            ...(target.season ? { season: target.season } : {}),
            ...(target.isMovie ? { isMovie: true } : {}),
          };
        }
        if (id) payload.id = id;
        const res = await fetch("/api/files/open-folder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw Error(data.error || "Could not open folder.");
      } catch (err) {
        notify(
          err instanceof Error ? err.message : "Could not open folder.",
          "error",
        );
      }
    },
    [notify],
  );

  // Upgrade #84: write a .m3u8 season playlist for a saved series folder.
  const writePlaylist = useCallback(
    async (folder: string) => {
      setBusy(true);
      try {
        const res = await fetch("/api/library/playlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ folder }),
        });
        const data = (await res.json()) as { count?: number; error?: string };
        if (!res.ok) throw Error(data.error || "Could not write playlist.");
        notify(`Wrote playlist for ${data.count ?? 0} episodes.`);
        return true;
      } catch (err) {
        notify(
          err instanceof Error ? err.message : "Could not write playlist.",
          "error",
        );
        return false;
      } finally {
        setBusy(false);
      }
    },
    [notify],
  );

  // Upgrade #75: delete watched files from disk.
  const cleanupWatched = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/library/cleanup-watched", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as DeskSnapshot & {
        cleanupRemoved?: number;
        error?: string;
      };
      if (!res.ok) throw Error(data.error || "Could not clean up watched files.");
      setSnapshot((prev) => mergeTheater(data, prev));
      notify(
        data.cleanupRemoved
          ? `Removed ${data.cleanupRemoved} watched ${data.cleanupRemoved === 1 ? "file" : "files"}.`
          : "Nothing marked watched to remove.",
      );
      return data.cleanupRemoved ?? 0;
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Could not clean up watched files.",
        "error",
      );
      return 0;
    } finally {
      setBusy(false);
    }
  }, [notify]);

  // Upgrade #85: toggle the LAN theater listener.
  const toggleTheater = useCallback(
    async (enable: boolean) => {
      setBusy(true);
      try {
        const res = await fetch("/api/theater/toggle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enable }),
        });
        const data = (await res.json()) as DeskSnapshot & { error?: string };
        if (!res.ok) throw Error(data.error || "Could not toggle Wi-Fi theater.");
        setSnapshot((prev) => mergeTheater(data, prev));
        return data.theater || null;
      } catch (err) {
        notify(
          err instanceof Error ? err.message : "Could not toggle Wi-Fi theater.",
          "error",
        );
        return null;
      } finally {
        setBusy(false);
      }
    },
    [notify],
  );

  // Rotate the 4-digit theater PIN.
  const rotateTheaterPin = useCallback(async () => {
    try {
      const res = await fetch("/api/theater/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as DeskSnapshot & { error?: string };
      if (!res.ok) throw Error(data.error || "Could not change the PIN.");
      setSnapshot((prev) => mergeTheater(data, prev));
      return data.theater || null;
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Could not change the PIN.",
        "error",
      );
      return null;
    }
  }, [notify]);

  // Revoke one paired theater device session.
  const revokeTheaterSession = useCallback(
    async (id: string) => {
      try {
        const res = await fetch("/api/theater/sessions/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        });
        const data = (await res.json()) as DeskSnapshot & { error?: string };
        if (!res.ok) throw Error(data.error || "Could not revoke device.");
        setSnapshot((prev) => mergeTheater(data, prev));
        return data.theater || null;
      } catch (err) {
        notify(
          err instanceof Error ? err.message : "Could not revoke device.",
          "error",
        );
        return null;
      }
    },
    [notify],
  );

  // Native folder picker, used to approve folders for the theater.
  const pickFolderPath = useCallback(async (): Promise<string | null> => {
    try {
      const res = await fetch("/api/system/pick-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        folder?: string | null;
        error?: string;
      };
      if (!res.ok || data.error) {
        notify(data.error || "Could not open the folder chooser.", "error");
        return null;
      }
      return data.folder || null;
    } catch {
      notify("Could not open the folder chooser.", "error");
      return null;
    }
  }, [notify]);

  // Upgrade #60: browser connection status for the setup notice.
  const fetchBrowserStatus = useCallback(async (autoConnect = false) => {
    try {
      const res = await fetch(
        `/api/brave/status${autoConnect ? "?auto=1" : ""}`,
        { cache: "no-store" },
      );
      if (!res.ok) return null;
      return (await res.json()) as {
        connected?: boolean;
        inspectUrl?: string;
        browserName?: string;
      };
    } catch {
      return null;
    }
  }, []);

  return {
    snapshot,
    online,
    busy,
    toast,
    notify,
    dismissToast,
    holdToast,
    resumeToast,
    refreshNow,
    addEpisodes,
    queueAction,
    savePreferences,
    revealFile,
    openFile,
    openFolder,
    writePlaylist,
    cleanupWatched,
    toggleTheater,
    rotateTheaterPin,
    revokeTheaterSession,
    pickFolderPath,
    fetchBrowserStatus,
    focusVerificationTab,
    launchBrave,
    scanLibrary,
    resumeInterrupted,
    importManualVideo,
  };
}

// queue.snapshot() responses do not carry the LAN theater block; keep the
// last known theater state instead of dropping it on every action.
function mergeTheater(data: DeskSnapshot, prev: DeskSnapshot | null): DeskSnapshot {
  return { ...data, theater: data.theater !== undefined ? data.theater : prev?.theater ?? null };
}
