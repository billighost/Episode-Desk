import React, { useEffect, useRef, useState } from "react";
import { Check, FolderOpen, X } from "lucide-react";
import type {
  AudioTrack,
  DeskPreferences,
  ErrorPolicy,
  VideoQuality,
} from "../../types/queue";

interface SettingsDrawerProps {
  open: boolean;
  preferences: DeskPreferences;
  prefsLoaded: boolean;
  busy: boolean;
  onClose: () => void;
  onSave: (prefs: Partial<DeskPreferences>) => Promise<unknown>;
}

const QUALITIES: VideoQuality[] = [1080, 720, 480, 360];

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  preferences,
  prefsLoaded,
  busy,
  onClose,
  onSave,
}) => {
  const [folder, setFolder] = useState<string>(preferences.folder);
  const [quality, setQuality] = useState<VideoQuality>(preferences.quality);
  const [audio, setAudio] = useState<AudioTrack>(preferences.audio);
  const [fallback, setFallback] = useState<boolean>(preferences.fallback);
  const [onError, setOnError] = useState<ErrorPolicy>(preferences.onError);
  const [localError, setLocalError] = useState<string>("");

  const wasOpenRef = useRef<boolean>(false);
  const dirtyRef = useRef<boolean>(false);

  // Sync draft ONLY when the drawer first opens (or if initial server state
  // arrives before the user touches anything)—never clobbering edits on poll!
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      dirtyRef.current = false;
      setLocalError("");
      setFolder(preferences.folder);
      setQuality(preferences.quality);
      setAudio(preferences.audio);
      setFallback(preferences.fallback);
      setOnError(preferences.onError);
      return;
    }

    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      dirtyRef.current = false;
      setLocalError("");
      return;
    }

    if (open && prefsLoaded && !dirtyRef.current && !folder && preferences.folder) {
      setFolder(preferences.folder);
      setQuality(preferences.quality);
      setAudio(preferences.audio);
      setFallback(preferences.fallback);
      setOnError(preferences.onError);
    }
  }, [
    open,
    prefsLoaded,
    folder,
    preferences.folder,
    preferences.quality,
    preferences.audio,
    preferences.fallback,
    preferences.onError,
  ]);

  if (!open) return null;

  const markDirty = () => {
    dirtyRef.current = true;
    setLocalError("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError("");
    const cleanedFolder = folder.trim().replace(/^["']+|["']+$/g, "").trim();
    if (!cleanedFolder) {
      setLocalError("Enter the full path to your Episode Desk folder.");
      return;
    }

    const res = await onSave({
      folder: cleanedFolder,
      quality,
      audio,
      fallback,
      browserMode: "automated",
      organize: true,
      onError,
    });
    if (res) {
      dirtyRef.current = false;
      onClose();
    } else {
      setLocalError("Enter a valid full folder path on this computer (e.g. C:\\Anime).");
    }
  };

  const normalizedPreview = folder
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/[\\/]+$/, "");

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="side-drawer" aria-label="Settings">
        <div className="drawer-head">
          <h2 className="drawer-title">Settings</h2>
          <button
            type="button"
            className="icon-act-btn"
            onClick={onClose}
            aria-label="Close settings"
          >
            <X size={16} />
          </button>
        </div>

        <form className="drawer-body" onSubmit={handleSubmit}>
          <div className="settings-field">
            <label className="settings-label" htmlFor="firn-folder-input">
              Episode Desk folder
            </label>
            <div className="range-hollow-input">
              <FolderOpen size={15} />
              <input
                id="firn-folder-input"
                type="text"
                required
                value={folder}
                placeholder="C:\Users\you\Downloads\Episode Desk"
                onChange={(e) => {
                  markDirty();
                  setFolder(e.target.value);
                }}
              />
            </div>
            {normalizedPreview && (
              <span
                className="settings-hint"
                style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}
              >
                {normalizedPreview}\&lt;Anime Title&gt;\Episode.mp4
              </span>
            )}
            {localError && (
              <small
                role="alert"
                style={{ fontSize: 11.5, color: "var(--error-ink)" }}
              >
                {localError}
              </small>
            )}
          </div>

          <div className="settings-field">
            <span className="settings-label">Default resolution</span>
            <div className="seg-control" role="group" aria-label="Default resolution">
              {QUALITIES.map((q) => (
                <button
                  key={q}
                  type="button"
                  className={quality === q ? "active" : ""}
                  onClick={() => {
                    markDirty();
                    setQuality(q);
                  }}
                  style={{ flex: 1 }}
                >
                  {q}p
                </button>
              ))}
            </div>
          </div>

          <div className="settings-field">
            <span className="settings-label">Default audio</span>
            <div className="seg-control" role="group" aria-label="Default audio">
              <button
                type="button"
                className={audio === "sub" ? "active" : ""}
                onClick={() => {
                  markDirty();
                  setAudio("sub");
                }}
                style={{ flex: 1 }}
              >
                Subtitled
              </button>
              <button
                type="button"
                className={audio === "dub" ? "active" : ""}
                onClick={() => {
                  markDirty();
                  setAudio("dub");
                }}
                style={{ flex: 1 }}
              >
                English dub
              </button>
            </div>
          </div>

          <div className="settings-field">
            <span className="settings-label">Lower-quality fallback</span>
            <div className="seg-control" role="group" aria-label="Lower-quality fallback">
              <button
                type="button"
                className={fallback ? "active" : ""}
                onClick={() => {
                  markDirty();
                  setFallback(true);
                }}
                style={{ flex: 1 }}
              >
                Allow lower
              </button>
              <button
                type="button"
                className={!fallback ? "active" : ""}
                onClick={() => {
                  markDirty();
                  setFallback(false);
                }}
                style={{ flex: 1 }}
              >
                Exact only
              </button>
            </div>
          </div>

          <div className="settings-field">
            <span className="settings-label">On episode error</span>
            <div className="seg-control" role="group" aria-label="On episode error">
              <button
                type="button"
                className={onError === "pause" ? "active" : ""}
                onClick={() => {
                  markDirty();
                  setOnError("pause");
                }}
                style={{ flex: 1 }}
              >
                Pause queue
              </button>
              <button
                type="button"
                className={onError === "continue" ? "active" : ""}
                onClick={() => {
                  markDirty();
                  setOnError("continue");
                }}
                style={{ flex: 1 }}
              >
                Continue
              </button>
            </div>
          </div>

          <div style={{ marginTop: "auto", paddingTop: 12 }}>
            <button
              type="submit"
              className="firn-btn-primary"
              disabled={busy || !folder.trim()}
              style={{ width: "100%", justifyContent: "center" }}
            >
              <Check size={15} />
              {busy ? "Saving…" : "Save settings"}
            </button>
          </div>
        </form>
      </aside>
    </>
  );
};
