import React, { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Info, Power, RefreshCw } from "lucide-react";
import { invokeDesktop, isDesktopApp, isMacDesktop } from "../../utils/desktop";

interface DeskMenuItem {
  id: string;
  label: string;
  action: string;
  icon: React.ReactNode;
  separatorBefore?: boolean;
  danger?: boolean;
}

const ITEMS: DeskMenuItem[] = [
  {
    id: "updates",
    label: "Check for Updates…",
    action: "check-updates",
    icon: <RefreshCw size={13} />,
  },
  {
    id: "about",
    label: "About Episode Desk",
    action: "about",
    icon: <Info size={13} />,
    separatorBefore: true,
  },
  {
    id: "quit",
    label: "Quit Episode Desk",
    action: "quit",
    icon: <Power size={13} />,
    separatorBefore: true,
    danger: true,
  },
];

/**
 * Themed File menu for Windows/Linux desktop builds. The native menu bar is
 * drawn by the OS and cannot follow Firn/Nocturne, so the desktop shell leaves
 * it off on those platforms and the actions live here instead.
 */
export const DesktopMenu: React.FC = () => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();
  const show = isDesktopApp() && !isMacDesktop();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const first = menuRef.current?.querySelector<HTMLElement>(".desktop-menu-item");
    first?.focus({ preventScroll: true });
  }, [open]);

  if (!show) return null;

  const choose = (action: string) => {
    setOpen(false);
    void invokeDesktop("desktop_action", { action });
  };

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>(".desktop-menu-item") ?? [],
    );
    if (!items.length) return;
    e.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "ArrowDown"
        ? (index + 1 + items.length) % items.length
        : (index - 1 + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
  };

  return (
    <div className="desktop-menu-root" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`desktop-menu-trigger${open ? " open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label="Episode Desk menu"
        title="Episode Desk menu"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="desktop-menu-label">File</span>
        <ChevronDown size={13} className="desktop-menu-chevron" />
      </button>

      {open && (
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label="File"
          className="desktop-menu-pop"
          onKeyDown={onMenuKeyDown}
        >
          {ITEMS.map((item) => (
            <React.Fragment key={item.id}>
              {item.separatorBefore && (
                <div className="desktop-menu-sep" role="separator" />
              )}
              <button
                type="button"
                role="menuitem"
                className={`desktop-menu-item${item.danger ? " danger" : ""}`}
                onClick={() => choose(item.action)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
};
