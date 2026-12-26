import React from "react";
import { useModalDrawer } from "../../hooks/useModalDrawer";

interface ShortcutSheetProps {
  open: boolean;
  onClose: () => void;
}

const GROUPS: Array<{ title: string; rows: Array<[string, string]> }> = [
  {
    title: "Search",
    rows: [
      ["/", "Jump to search"],
      ["Esc", "Clear focus / close panel"],
    ],
  },
  {
    title: "Panels",
    rows: [
      ["Q", "Open or close the queue"],
      ["S", "Open or close settings"],
      ["1 / 2 / 3", "Anime · Movies & Series · All sources"],
      ["Backspace", "Return from a title to the grid"],
      ["?", "Show this sheet"],
    ],
  },
  {
    title: "Browsing",
    rows: [
      ["← →", "Move between sources and tabs"],
      ["Home / End", "Jump to the first or last tab"],
      ["Enter", "Open the focused title"],
      ["Arrows", "Move across the episode grid"],
    ],
  },
];

/**
 * Upgrade #54: a single discoverable home for every keyboard shortcut, opened
 * with "?" and dismissible with Escape like any other modal surface.
 */
export const ShortcutSheet: React.FC<ShortcutSheetProps> = ({ open, onClose }) => {
  const panelRef = useModalDrawer(open, onClose);
  if (!open) return null;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <div
        className="shortcut-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-sheet-title"
        data-refract-lens="card"
        data-crack-surface="plaque"
        ref={panelRef as React.RefObject<HTMLDivElement | null>}
      >
        <div className="drawer-head">
          <h2 className="drawer-title" id="shortcut-sheet-title">
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            className="icon-act-btn"
            data-elastic="1"
            onClick={onClose}
            aria-label="Close shortcuts"
          >
            Esc
          </button>
        </div>
        <div className="drawer-body">
          {GROUPS.map((group) => (
            <section key={group.title} className="shortcut-group">
              <h3 className="settings-label">{group.title}</h3>
              <dl className="shortcut-list">
                {group.rows.map(([keyName, description]) => (
                  <div key={keyName} className="shortcut-row">
                    <dt>
                      <kbd>{keyName}</kbd>
                    </dt>
                    <dd>{description}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </>
  );
};
