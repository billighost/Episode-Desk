import React, { useEffect, useState } from "react";
import { Check, FolderOpen, X } from "lucide-react";
import type {
  AudioTrack,
  BrowserMode,
  DeskPreferences,
  ErrorPolicy,
  VideoQuality,
} from "../../types/queue";

interface SettingsDrawerProps {
  open: boolean;
  preferences: DeskPreferences;
  busy: boolean;
  onClose: () => void;
  onSave: (prefs: Partial<DeskPreferences>) => Promise<unknown>;
}

const QUALITIES: VideoQuality[] = [1080, 720, 480, 360];

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  preferences,
  busy,
  onClose,
  onSave,
}) => {
  const [folder, setFolder] = useState<string>(preferences.folder);
  const [quality, setQuality] = useState<VideoQuality>(preferences.quality);
  const [audio, setAudio] = useState<AudioTrack>(preferences.audio);
  const [fallback, setFallback] = useState<boolean>(preferences.fallback);
  const [browserMode, setBrowserMode] = useState<BrowserMode>(preferences.browserMode);
  const [onError, setOnError] = useState<ErrorPolicy>(preferences.onError);

  useEffect(() => {
    if (!open) return;
    setFolder(preferences.folder);
    setQuality(preferences.quality);
    setAudio(preferences.audio);
    setFallback(preferences.fallback);
    setBrowserMode(preferences.browserMode);
    setOnError(preferences.onError);
  }, [open, preferences]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await onSave({
      folder,
      quality,
      audio,
      fallback,
      browserMode,
      organize: true,
      onError,
    });
    if (res) onClose();
  };

  const normalizedPreview = folder.replace(/[\\/]+$/, "");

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
                onChange={(e) => setFolder(e.target.value)}
              />
            </div>
            <span className="settings-hint" style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>
              {normalizedPreview}\&lt;Anime Title&gt;\Episode.mp4
            </span>
          </div>

          <div className="settings-field">
            <span className="settings-label">Default resolution</span>
            <div className="seg-control">
              {QUALITIES.map((q) => (
                <button
                  key={q}
                  type="button"
                  className={quality === q ? "active" : ""}
                  onClick={() => setQuality(q)}
                  style={{ flex: 1 }}
                >
                  {q}p
                </button>
              ))}
            </div>
          </div>

          <div className="settings-field">
            <span className="settings-label">Default audio</span>
            <div className="seg-control">
              <button
                type="button"
                className={audio === "sub" ? "active" : ""}
                onClick={() => setAudio("sub")}
                style={{ flex: 1 }}
              >
                Subtitled
              </button>
              <button
                type="button"
                className={audio === "dub" ? "active" : ""}
                onClick={() => setAudio("dub")}
                style={{ flex: 1 }}
              >
                English dub
              </button>
            </div>
          </div>

          <div className="settings-field">
            <span className="settings-label">Lower-quality fallback</span>
            <div className="seg-control">
              <button
                type="button"
                className={fallback ? "active" : ""}
                onClick={() => setFallback(true)}
                style={{ flex: 1 }}
              >
                Allow lower
              </button>
              <button
                type="button"
                className={!fallback ? "active" : ""}
                onClick={() => setFallback(false)}
                style={{ flex: 1 }}
              >
                Exact only
              </button>
            </div>
          </div>

          <div className="settings-field">
            <label className="settings-label" htmlFor="firn-mode-select">
              Download mode
            </label>
            <select
              id="firn-mode-select"
              className="firn-select"
              value={browserMode}
              onChange={(e) => setBrowserMode(e.target.value as BrowserMode)}
            >
              <option value="automated">Automated · Current Brave session</option>
              <option value="regular">Manual · Open Brave window</option>
            </select>
          </div>

          <div className="settings-field">
            <label className="settings-label" htmlFor="firn-err-select">
              On episode error
            </label>
            <select
              id="firn-err-select"
              className="firn-select"
              value={onError}
              onChange={(e) => setOnError(e.target.value as ErrorPolicy)}
            >
              <option value="pause">Pause remaining queue</option>
              <option value="continue">Continue to next episode</option>
            </select>
          </div>

          <div style={{ marginTop: "auto", paddingTop: 12 }}>
            <button
              type="submit"
              className="firn-btn-primary"
              disabled={busy || !folder.trim()}
              style={{ width: "100%", justifyContent: "center" }}
            >
              <Check size={15} />
              Save settings
            </button>
          </div>
        </form>
      </aside>
    </>
  );
};
