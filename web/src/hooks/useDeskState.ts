import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AudioTrack,
  DeskPreferences,
  DeskSnapshot,
  QueueActionOp,
  VideoQuality,
} from "../types/queue";
import { DASHBOARD_TAB_ID } from "../utils/tabId";

export interface QueueBatchPayload {
  title: string;
  episodes: string;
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
}

export function useDeskState() {
  const [snapshot, setSnapshot] = useState<DeskSnapshot | null>(null);
  const [online, setOnline] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const revRef = useRef<number>(0);
  const toastTimerRef = useRef<number | undefined>(undefined);

  const notify = useCallback((message: string, tone: "default" | "error" = "default") => {
    window.clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), message, tone });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3800);
  }, []);

  const dismissToast = useCallback(() => {
    window.clearTimeout(toastTimerRef.current);
    setToast(null);
  }, []);

  useEffect(() => {
    let alive = true;
    let timerId: number | undefined;

    async function poll() {
      const ticket = revRef.current;
      try {
        const res = await fetch("/api/state", { cache: "no-store" });
        if (!res.ok) throw Error("Offline");
        const data = (await res.json()) as DeskSnapshot;
        if (alive && revRef.current === ticket) {
          setSnapshot(data);
          setOnline(true);
        }
      } catch {
        if (alive) setOnline(false);
      } finally {
        if (alive) {
          timerId = window.setTimeout(poll, 750);
        }
      }
    }

    void poll();
    return () => {
      alive = false;
      window.clearTimeout(timerId);
    };
  }, []);

  const postJson = useCallback(
    async <T extends DeskSnapshot>(route: string, payload: unknown): Promise<T | null> => {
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
        setSnapshot(data);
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
    [notify],
  );

  const addEpisodes = useCallback(
    async (payload: QueueBatchPayload): Promise<number> => {
      const res = await postJson<DeskSnapshot & { added: number }>("jobs", {
        ...payload,
        dashboardTab: DASHBOARD_TAB_ID,
      });
      if (!res) return 0;
      notify(
        `Queued ${res.added} ${res.added === 1 ? "episode" : "episodes"} · ${payload.title}`,
      );
      return res.added;
    },
    [notify, postJson],
  );

  const queueAction = useCallback(
    async (op: QueueActionOp, id?: string) => {
      const res = await postJson("queue", {
        op,
        id,
        dashboardTab: DASHBOARD_TAB_ID,
      });
      if (res && op === "clear-finished") {
        notify("Cleared finished and cancelled items.");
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
        setSnapshot(data);
        notify("Saved video to anime folder.");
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

  return {
    snapshot,
    online,
    busy,
    toast,
    notify,
    dismissToast,
    addEpisodes,
    queueAction,
    savePreferences,
    importManualVideo,
  };
}
