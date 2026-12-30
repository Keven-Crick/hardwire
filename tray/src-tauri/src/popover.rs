//! The window at the icon: where it appears, and when it goes away.

use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

use hardwire_supervisor::Supervisor;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Monitor, PhysicalPosition, Position, Window,
    WindowEvent,
};

use crate::tray;

pub const LABEL: &str = "popover";

/// The width of the window, and the see-through edge around the card in it. Both are in tauri.conf.json and ui/style.css, too.
const WIDTH: f64 = 344.0;
const EDGE: f64 = 12.0;

pub struct Popover {
    height: Mutex<f64>,
    /// The icon, or else the pointer, when the window came up.
    anchor: Mutex<Area>,
    hidden: Mutex<Option<Instant>>,
}

impl Default for Popover {
    fn default() -> Self {
        Self {
            height: Mutex::new(357.0), // what most states need, until the page says it exactly
            anchor: Mutex::default(),
            hidden: Mutex::default(),
        }
    }
}

pub fn toggle(app: &AppHandle) {
    // To press the icon takes the focus away from the window, which hides it. The click comes after that, and means "close".
    let hidden = *app.state::<Popover>().hidden.lock().unwrap();
    if hidden.is_none_or(|at| at.elapsed() > Duration::from_millis(250)) {
        show(app);
    }
}

pub fn show(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    let icon = app.tray_by_id(tray::ID).and_then(|tray| tray.rect().ok()?);
    let anchor = icon.map(|icon| {
        let (at, size) = (icon.position.to_physical(1.0), icon.size.to_physical(1.0));
        Area::new(at, (size.width, size.height))
    });
    // Linux doesn't tell where the icon is. But somebody has just clicked on it.
    let anchor = anchor.or_else(|| Some(Area::new(app.cursor_position().ok()?, (1.0, 1.0))));
    *app.state::<Popover>().anchor.lock().unwrap() = anchor.unwrap_or_default();
    settle(app);
    tray::refresh(app);
    let _ = window.show();
    let _ = window.set_focus();
}

pub fn hide(app: &AppHandle) {
    // With no icon and no session bus, neither a click nor a second start can bring it back.
    #[cfg(target_os = "linux")]
    if app.tray_by_id(tray::ID).is_none() {
        return;
    }
    if let Some(window) = app.get_webview_window(LABEL)
        && window.is_visible().unwrap_or(false)
    {
        let _ = window.hide();
        *app.state::<Popover>().hidden.lock().unwrap() = Some(Instant::now());
        app.state::<Supervisor>().forget_message();
    }
}

pub fn on_event(window: &Window, event: &WindowEvent) {
    match event {
        WindowEvent::Focused(false) => hide(window.app_handle()),
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            hide(window.app_handle());
        }
        _ => {}
    }
}

/// The card in the window has another height now. A page that isn't shown says 0.
pub fn fit(app: &AppHandle, card: f64) {
    if card.is_finite() {
        let card = card.clamp(120.0, 900.0);
        *app.state::<Popover>().height.lock().unwrap() = card + 2.0 * EDGE;
        settle(app);
    }
}

fn settle(app: &AppHandle) {
    let popover = app.state::<Popover>();
    let (height, anchor) = (
        *popover.height.lock().unwrap(),
        *popover.anchor.lock().unwrap(),
    );
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    let size = LogicalSize::new(WIDTH, height);
    // GTK gives no new size to a window that can't be resized. With these limits the user can't either.
    #[cfg(target_os = "linux")]
    {
        let _ = window.set_resizable(true);
        let _ = window.set_min_size(Some(size));
        let _ = window.set_max_size(Some(size));
    }
    let _ = window.set_size(size);
    let screens = app.available_monitors().unwrap_or_default();
    let Some(screen) = screen_with(anchor, &screens) else {
        return;
    };
    let scale = screen.scale_factor();
    let room = screen.work_area();
    let room = Area::new(
        room.position.cast(),
        (room.size.width.into(), room.size.height.into()),
    );
    let at = place(anchor, (WIDTH * scale, height * scale), room);
    let position: Position = if cfg!(target_os = "macos") {
        // It would convert pixels with the scale of the screen where the window has been until now.
        LogicalPosition::new(at.x / scale, at.y / scale).into()
    } else {
        at.into()
    };
    let _ = window.set_position(position);
}

/// macOS counts on each screen in the pixels of that screen, so two of them can seem to contain the icon. The right one has a menu bar
/// as high as the icon.
fn screen_with(icon: Area, screens: &[Monitor]) -> Option<&Monitor> {
    let bar = |screen: &Monitor| f64::from(screen.work_area().position.y - screen.position().y);
    let whole = |screen: &Monitor| {
        let size = screen.size();
        Area::new(
            screen.position().cast(),
            (size.width.into(), size.height.into()),
        )
    };
    screens
        .iter()
        .filter(|screen| whole(screen).contains(icon.middle()))
        .min_by(|a, b| {
            let off = |screen| (bar(screen) - icon.height).abs();
            off(a).total_cmp(&off(b))
        })
        .or(screens.first())
}

/// In pixels.
#[derive(Clone, Copy, Debug, Default)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Area {
    fn new(at: PhysicalPosition<f64>, (width, height): (f64, f64)) -> Self {
        Self {
            x: at.x,
            y: at.y,
            width,
            height,
        }
    }

    fn middle(&self) -> (f64, f64) {
        (self.x + self.width / 2.0, self.y + self.height / 2.0)
    }

    fn contains(&self, (x, y): (f64, f64)) -> bool {
        (self.x..self.x + self.width).contains(&x) && (self.y..self.y + self.height).contains(&y)
    }
}

/// Below the icon if that is in the upper half of the screen, else above it, and never beyond the room that the system leaves.
fn place(icon: Area, (width, height): (f64, f64), room: Area) -> PhysicalPosition<f64> {
    let (x, y) = icon.middle();
    let top = if y < room.middle().1 {
        icon.y + icon.height
    } else {
        icon.y - height
    };
    let within = |at: f64, start: f64, space: f64| at.min(start + space).max(start);
    PhysicalPosition::new(
        within(x - width / 2.0, room.x, room.width - width),
        within(top, room.y, room.height - height),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn placed(icon: [f64; 4], room: [f64; 4]) -> (f64, f64) {
        let area = |[x, y, width, height]: [f64; 4]| Area {
            x,
            y,
            width,
            height,
        };
        let at = place(area(icon), (344.0, 400.0), area(room));
        (at.x, at.y)
    }

    #[test]
    fn appears_at_the_icon_and_inside_the_screen() {
        let mac = [0.0, 25.0, 1512.0, 957.0];
        assert_eq!(placed([1000.0, 0.0, 30.0, 25.0], mac), (843.0, 25.0));
        assert_eq!(placed([1480.0, 0.0, 30.0, 25.0], mac), (1168.0, 25.0));
        let windows = [0.0, 0.0, 1920.0, 1032.0];
        assert_eq!(
            placed([1700.0, 1040.0, 24.0, 32.0], windows),
            (1540.0, 632.0)
        );
        let left_of_the_main_screen = [-1920.0, 0.0, 1920.0, 1080.0];
        assert_eq!(
            placed([-1915.0, 1050.0, 24.0, 24.0], left_of_the_main_screen),
            (-1920.0, 650.0)
        );
        let tiny = [0.0, 0.0, 300.0, 200.0];
        assert_eq!(placed([10.0, 10.0, 1.0, 1.0], tiny), (0.0, 0.0));
    }
}
