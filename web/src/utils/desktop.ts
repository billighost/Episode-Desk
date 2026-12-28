/**
 * Tiny bridge to the Tauri desktop shell. The web UI is served from the local
 * Node engine (http://127.0.0.1:PORT) in both `npm start` and the desktop app,
 * so every helper degrades to a no-op in a normal browser or when IPC is
 * unavailable.
 */

type TauriInternals = {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
};

function internals(): TauriInternals | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals })
    .__TAURI_INTERNALS__;
  return api && typeof api.invoke === "function" ? api : null;
}

/** True when the page is running inside the Episode Desk desktop webview. */
export function isDesktopApp(): boolean {
  return internals() !== null;
}

/** macOS keeps its native system menu bar, so the in-app File menu is hidden. */
export function isMacDesktop(): boolean {
  if (!isDesktopApp()) return false;
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent || "";
  return /Macintosh|Mac OS X/i.test(ua);
}

export async function invokeDesktop<T = unknown>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T | undefined> {
  const api = internals();
  if (!api?.invoke) return undefined;
  try {
    return (await api.invoke(command, args)) as T;
  } catch (err) {
    console.warn(`[desktop] ${command} failed`, err);
    return undefined;
  }
}

/** Keep the native window title bar in step with Firn / Nocturne. */
export function syncDesktopTheme(theme: "firn" | "nocturne"): void {
  void invokeDesktop("desktop_set_theme", { theme });
}
