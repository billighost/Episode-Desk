// Remember the main window's exact size and position across launches.
//
// Tauri creates the window from `tauri.conf.json` first; `restore` runs in
// `setup` (before the event loop paints) and applies the saved geometry. While
// the app runs, move/resize events update an in-memory snapshot and wake a
// worker that persists it once the gesture settles. `flush` writes the latest
// snapshot again on exit. A monitor may be unplugged between runs, so saved
// coordinates are sanitized against the monitors that exist right now.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

/// Smallest geometry accepted for restore/persistence. The window itself has
/// no configured minimum size (the OS title-bar floor applies), so this only
/// filters out collapsed/transient rectangles.
pub const MIN_WIDTH: u32 = 120;
pub const MIN_HEIGHT: u32 = 80;
pub const MAX_WIDTH: u32 = 16384;
pub const MAX_HEIGHT: u32 = 16384;

const SETTLE_DELAY: Duration = Duration::from_millis(350);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Geometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

fn valid_size(width: u32, height: u32) -> bool {
    (MIN_WIDTH..=MAX_WIDTH).contains(&width) && (MIN_HEIGHT..=MAX_HEIGHT).contains(&height)
}

fn monitor_contains(m: &MonitorRect, x: i32, y: i32) -> bool {
    let (mx, my) = (m.x as i64, m.y as i64);
    let (px, py) = (x as i64, y as i64);
    px >= mx && py >= my && px < mx + m.width as i64 && py < my + m.height as i64
}

fn overlap_area(m: &MonitorRect, g: &Geometry) -> i64 {
    let x1 = (m.x as i64).max(g.x as i64);
    let y1 = (m.y as i64).max(g.y as i64);
    let x2 = (m.x as i64 + m.width as i64).min(g.x as i64 + g.width as i64);
    let y2 = (m.y as i64 + m.height as i64).min(g.y as i64 + g.height as i64);
    if x2 <= x1 || y2 <= y1 {
        0
    } else {
        (x2 - x1) * (y2 - y1)
    }
}

/// Fit a saved geometry onto the currently connected monitors.
///
/// - A window whose title-bar grab point is on a monitor keeps its exact
///   position and size, clamped only if it would exceed that monitor's bounds.
/// - A window that overlaps a monitor is moved fully onto the best overlapping
///   monitor.
/// - A window on a disconnected monitor is centered on the best remaining
///   monitor, keeping its size when it fits.
/// - Garbage dimensions are rejected so the config default is used.
pub fn sanitize_geometry(saved: &Geometry, monitors: &[MonitorRect]) -> Option<Geometry> {
    if !valid_size(saved.width, saved.height) {
        return None;
    }
    if monitors.is_empty() {
        return Some(*saved);
    }
    let probe_x = saved.x.saturating_add((saved.width.min(160) / 2) as i32);
    let probe_y = saved.y.saturating_add(12);
    let chosen = monitors
        .iter()
        .find(|m| monitor_contains(m, probe_x, probe_y))
        .or_else(|| monitors.iter().max_by_key(|m| overlap_area(m, saved)));
    let mon = *chosen?;

    let width = saved.width.min(mon.width);
    let height = saved.height.min(mon.height);
    if overlap_area(&mon, saved) <= 0 {
        return Some(Geometry {
            x: mon.x + (mon.width.saturating_sub(width) / 2) as i32,
            y: mon.y + (mon.height.saturating_sub(height) / 2) as i32,
            width,
            height,
            maximized: saved.maximized,
        });
    }
    let max_x = mon.x + (mon.width.saturating_sub(width)) as i32;
    let max_y = mon.y + (mon.height.saturating_sub(height)) as i32;
    Some(Geometry {
        x: saved.x.clamp(mon.x, max_x),
        y: saved.y.clamp(mon.y, max_y),
        width,
        height,
        maximized: saved.maximized,
    })
}

pub fn load_geometry(path: &Path) -> Option<Geometry> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn save_geometry(path: &Path, geometry: &Geometry) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_vec_pretty(geometry).map_err(std::io::Error::other)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)?;
    fs::rename(&tmp, path)
}

static STATE_PATH: OnceLock<PathBuf> = OnceLock::new();
static LATEST: Mutex<Option<Geometry>> = Mutex::new(None);
static WAKE: OnceLock<Mutex<Option<Sender<()>>>> = OnceLock::new();

/// Set up the persistence path and the debounced writer thread. Safe to call
/// before `restore`.
pub fn init(app: &AppHandle) {
    // Test/automation seam: keep the persisted geometry out of the real user
    // profile when EPISODE_DESK_WINDOW_STATE points at a scratch file.
    let path = std::env::var_os("EPISODE_DESK_WINDOW_STATE")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            app.path()
                .app_config_dir()
                .ok()
                .map(|dir| dir.join("window-state.json"))
        });
    let Some(path) = path else {
        return;
    };
    let _ = STATE_PATH.set(path);
    let (tx, rx) = mpsc::channel::<()>();
    let wake = WAKE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = wake.lock() {
        *guard = Some(tx);
    }
    let _ = std::thread::Builder::new()
        .name("window-state".into())
        .spawn(move || writer_loop(rx));
}

fn writer_loop(rx: mpsc::Receiver<()>) {
    loop {
        if rx.recv().is_err() {
            return;
        }
        // Coalesce the stream of events fired while dragging/resizing.
        loop {
            match rx.recv_timeout(SETTLE_DELAY) {
                Ok(()) => continue,
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        let Some(path) = STATE_PATH.get() else {
            continue;
        };
        let snapshot = LATEST.lock().ok().and_then(|guard| *guard);
        if let Some(geometry) = snapshot {
            let _ = save_geometry(path, &geometry);
        }
    }
}

/// Apply the saved geometry (if any) to the main window. Runs in `setup`,
/// before the first paint.
pub fn restore(window: &WebviewWindow) {
    let Some(path) = STATE_PATH.get() else {
        return;
    };
    let Some(saved) = load_geometry(path) else {
        return;
    };
    let monitors = window.available_monitors().unwrap_or_default();
    let rects: Vec<MonitorRect> = monitors
        .iter()
        .map(|m| MonitorRect {
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
        })
        .collect();
    let Some(geometry) = sanitize_geometry(&saved, &rects) else {
        return;
    };
    let _ = window.set_size(PhysicalSize::new(geometry.width, geometry.height));
    let _ = window.set_position(PhysicalPosition::new(geometry.x, geometry.y));
    if geometry.maximized {
        let _ = window.maximize();
    }
    if let Ok(mut latest) = LATEST.lock() {
        *latest = Some(geometry);
    }
}

/// Snapshot the window's current outer position and inner size. Maximized
/// windows keep the last normal bounds so un-maximizing after a restart still
/// has a sensible size.
pub fn record(window: &WebviewWindow) {
    if STATE_PATH.get().is_none() {
        return;
    }
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let Ok(position) = window.outer_position() else {
        return;
    };
    let Ok(size) = window.inner_size() else {
        return;
    };
    if !valid_size(size.width, size.height) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let Ok(mut latest) = LATEST.lock() else {
        return;
    };
    if maximized {
        match latest.as_mut() {
            Some(geometry) => geometry.maximized = true,
            None => {
                *latest = Some(Geometry {
                    x: position.x,
                    y: position.y,
                    width: size.width,
                    height: size.height,
                    maximized: true,
                })
            }
        }
    } else {
        *latest = Some(Geometry {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
            maximized: false,
        });
    }
    drop(latest);
    if let Some(wake) = WAKE.get() {
        if let Ok(guard) = wake.lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(());
            }
        }
    }
}

pub fn on_window_event(window: &WebviewWindow, event: &WindowEvent) {
    if matches!(
        event,
        WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::CloseRequested { .. }
    ) {
        record(window);
    }
}

/// Persist the latest snapshot synchronously (called on app exit).
pub fn flush() {
    let Some(path) = STATE_PATH.get() else {
        return;
    };
    let snapshot = LATEST.lock().ok().and_then(|guard| *guard);
    if let Some(geometry) = snapshot {
        let _ = save_geometry(path, &geometry);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monitor(x: i32, y: i32, width: u32, height: u32) -> MonitorRect {
        MonitorRect {
            x,
            y,
            width,
            height,
        }
    }

    fn geo(x: i32, y: i32, width: u32, height: u32, maximized: bool) -> Geometry {
        Geometry {
            x,
            y,
            width,
            height,
            maximized,
        }
    }

    #[test]
    fn sanitize_geometry_keeps_an_on_screen_window_exact() {
        let saved = geo(100, 80, 800, 600, false);
        let monitors = [monitor(0, 0, 1920, 1080)];
        assert_eq!(sanitize_geometry(&saved, &monitors), Some(saved));
    }

    #[test]
    fn sanitize_geometry_supports_negative_secondary_monitor_coordinates() {
        let saved = geo(-1500, 120, 900, 700, false);
        let monitors = [monitor(-1920, 0, 1920, 1080), monitor(0, 0, 2560, 1440)];
        assert_eq!(sanitize_geometry(&saved, &monitors), Some(saved));
    }

    #[test]
    fn sanitize_geometry_centers_a_window_whose_monitor_disappeared() {
        let saved = geo(3000, 200, 900, 600, false);
        let monitors = [monitor(0, 0, 1920, 1080)];
        assert_eq!(
            sanitize_geometry(&saved, &monitors),
            Some(geo(510, 240, 900, 600, false))
        );
    }

    #[test]
    fn sanitize_geometry_clamps_oversized_and_overhanging_windows() {
        let monitors = [monitor(0, 0, 1920, 1080)];
        let huge = geo(1900, 1000, 3000, 2000, false);
        assert_eq!(
            sanitize_geometry(&huge, &monitors),
            Some(geo(0, 0, 1920, 1080, false))
        );
        let negative = geo(-500, -300, 800, 600, false);
        assert_eq!(
            sanitize_geometry(&negative, &monitors),
            Some(geo(0, 0, 800, 600, false))
        );
    }

    #[test]
    fn sanitize_geometry_preserves_maximized_flag() {
        let saved = geo(100, 80, 800, 600, true);
        let monitors = [monitor(0, 0, 1920, 1080)];
        let result = sanitize_geometry(&saved, &monitors).expect("sanitized");
        assert!(result.maximized);
        assert_eq!(result.width, 800);
        assert_eq!(result.height, 600);
    }

    #[test]
    fn sanitize_geometry_rejects_nonsense_dimensions() {
        let monitors = [monitor(0, 0, 1920, 1080)];
        assert!(sanitize_geometry(&geo(0, 0, 10, 10, false), &monitors).is_none());
        assert!(sanitize_geometry(&geo(0, 0, 99_999, 600, false), &monitors).is_none());
        assert!(sanitize_geometry(&geo(0, 0, 800, 10, false), &monitors).is_none());
        // With no monitor information we still reject garbage.
        assert!(sanitize_geometry(&geo(0, 0, 10, 10, false), &[]).is_none());
    }

    #[test]
    fn geometry_round_trips_through_disk() {
        let dir = std::env::temp_dir().join(format!(
            "episode-desk-window-state-test-{}",
            std::process::id()
        ));
        let path = dir.join("window-state.json");
        let original = geo(-20, 40, 777, 555, true);
        save_geometry(&path, &original).expect("save geometry");
        assert_eq!(load_geometry(&path), Some(original));
        assert!(load_geometry(&dir.join("missing.json")).is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
