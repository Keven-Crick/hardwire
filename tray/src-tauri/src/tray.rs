//! The icon in the menu bar or the tray, and its menu.

use std::sync::atomic::{AtomicBool, Ordering};

use hardwire_supervisor::{State, Status, Supervisor, Update};
use serde::Serialize;
#[cfg(target_os = "macos")]
use tauri::menu::Submenu;
use tauri::{
    AppHandle, Emitter, Manager, Wry,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_autostart::ManagerExt;

use crate::{act, icon, popover, tell};

pub const ID: &str = "hardwire";

/// The items that change.
struct Items {
    power: MenuItem<Wry>,
    port: MenuItem<Wry>,
    update: MenuItem<Wry>,
    login: CheckMenuItem<Wry>,
    /// Something was chosen in the menu that takes a while. If it goes wrong, the window comes up.
    chosen: AtomicBool,
}

impl Items {
    fn choose(&self) {
        self.chosen.store(true, Ordering::Relaxed);
    }
}

/// What the window shows.
#[derive(Clone, Serialize)]
pub struct View {
    #[serde(flatten)]
    status: Status,
    at_login: bool,
}

impl View {
    pub fn of(app: &AppHandle) -> Self {
        Self {
            status: app.state::<Supervisor>().status(),
            at_login: app.autolaunch().is_enabled().unwrap_or(false),
        }
    }
}

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let item = |id, text| MenuItem::with_id(app, id, text, true, None::<&str>);
    let items = Items {
        power: item("power", "Start")?,
        port: item("port", "Port")?,
        update: item("update", "Check for updates")?,
        chosen: AtomicBool::new(false),
        login: CheckMenuItem::with_id(app, "login", "Launch at login", true, false, None::<&str>)?,
    };
    let line = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(
        app,
        &[
            &item("open", "Open Hardwire")?,
            &items.power,
            &line()?,
            &items.port,
            &items.login,
            &items.update,
            &line()?,
            &item("quit", "Quit")?,
        ],
    )?;
    app.manage(items);
    let icon = TrayIconBuilder::with_id(ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .icon_templated(icon::draw(State::Stopped))
        .tooltip("Hardwire")
        .on_menu_event(|app, event| {
            let status = app.state::<Supervisor>().status();
            let what = match event.id().as_ref() {
                "power" if status.alive => "stop",
                "power" => "start",
                "update" if !matches!(status.update, Update::Ready(_)) => "check",
                other => other,
            };
            match what {
                "check" | "update" => popover::show(app), // only there one can see what comes of it
                "start" | "stop" | "quit" => app.state::<Items>().choose(),
                "open" if !status.alive => app.state::<Items>().choose(),
                _ => {}
            }
            if let Err(why) = act(app.clone(), what) {
                tell(app, why);
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                popover::toggle(tray.app_handle());
            }
        })
        .build(app);
    #[cfg(target_os = "linux")]
    if let Err(why) = icon {
        eprintln!("Hardwire is running without a tray icon: {why}");
    }
    #[cfg(not(target_os = "linux"))]
    icon?;
    Ok(())
}

/// Only leave the window out of the taskbar if the icon can bring it back.
/// Linux can create an icon nobody displays. The watcher can come and go.
pub fn sync_taskbar(app: &AppHandle) -> bool {
    let available = app.tray_by_id(ID).is_some();
    #[cfg(target_os = "linux")]
    let available = available && has_tray_host();
    #[cfg(target_os = "linux")]
    if let Some(window) = app.get_webview_window(popover::LABEL) {
        let _ = window.set_skip_taskbar(available);
    }
    available
}

#[cfg(target_os = "linux")]
fn has_tray_host() -> bool {
    use std::ffi::{c_char, c_int, c_void};
    use std::ptr::null_mut;

    type Ptr = *mut c_void;
    type Str = *const c_char;
    const G_BUS_TYPE_SESSION: c_int = 2;
    #[link(name = "gio-2.0")]
    #[link(name = "gobject-2.0")]
    #[link(name = "glib-2.0")]
    unsafe extern "C" {
        fn g_bus_get_sync(bus: c_int, cancel: Ptr, error: *mut Ptr) -> Ptr;
        fn g_dbus_connection_call_sync(
            bus: Ptr,
            name: Str,
            path: Str,
            interface: Str,
            method: Str,
            args: Ptr,
            reply_type: Str,
            flags: c_int,
            timeout_ms: c_int,
            cancel: Ptr,
            error: *mut Ptr,
        ) -> Ptr;
        fn g_variant_new(format: Str, ...) -> Ptr;
        fn g_variant_get(value: Ptr, format: Str, ...);
        fn g_variant_unref(value: Ptr);
        fn g_object_unref(object: Ptr);
    }

    // SAFETY: GIO takes the floating (s) argument and checks the reply is a (b)
    // before we read its gboolean. Null error outputs leave cleanup to GIO.
    unsafe {
        let bus = g_bus_get_sync(G_BUS_TYPE_SESSION, null_mut(), null_mut());
        if bus.is_null() {
            return false;
        }
        let dbus = c"org.freedesktop.DBus".as_ptr();
        let reply = g_dbus_connection_call_sync(
            bus,
            dbus,
            c"/org/freedesktop/DBus".as_ptr(),
            dbus,
            c"NameHasOwner".as_ptr(),
            g_variant_new(c"(s)".as_ptr(), c"org.kde.StatusNotifierWatcher".as_ptr()),
            c"(b)".as_ptr(),
            0,
            250,
            null_mut(),
            null_mut(),
        );
        g_object_unref(bus);
        if reply.is_null() {
            return false;
        }
        let mut owned: c_int = 0;
        g_variant_get(reply, c"(b)".as_ptr(), &raw mut owned);
        g_variant_unref(reply);
        owned != 0
    }
}

/// What a Mac takes the keys of the window from. The menu that Tauri would make has a Quit that ends the app without asking Hardwire. This one
/// has the name of the one at the icon, so it does the same. Without the others nobody could copy or paste.
#[cfg(target_os = "macos")]
pub fn menu_for_the_window(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let quit = MenuItem::with_id(app, "quit", "Quit Hardwire", true, Some("Cmd+Q"))?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(app, "Hardwire", true, &[&quit])?,
            &edit,
        ],
    )
}

/// Brings the icon, the menu and the window up to date. Only for the main thread.
pub fn refresh(app: &AppHandle) {
    let view = View::of(app);
    let status = &view.status;
    let items = app.state::<Items>();
    let _ = items
        .power
        .set_text(if status.alive { "Stop" } else { "Start" });
    let _ = items.power.set_enabled(!status.busy);
    let _ = items.port.set_text(match status.chosen_port.number() {
        Some(port) => format!("Port: {port}..."),
        None => "Port: automatic...".into(),
    });
    let _ = items.update.set_text(match &status.update {
        Update::Ready(version) if status.version.is_none() => format!("Install {version}"),
        Update::Ready(version) => format!("Update to {version}"),
        Update::Fetching(version) => format!("Getting {version}..."),
        _ => "Check for updates".into(),
    });
    let is_at_it = matches!(status.update, Update::Fetching(_) | Update::Checking);
    let _ = items.update.set_enabled(!status.busy && !is_at_it);
    let _ = items.login.set_checked(view.at_login);
    if let Some(tray) = app.tray_by_id(ID) {
        let _ = tray.set_icon_templated(Some(icon::draw(status.state)));
        let _ = tray.set_tooltip(Some(match status.state {
            State::Stopped => "Hardwire is stopped".into(),
            State::Starting => "Hardwire is starting".into(),
            State::Running => format!("Hardwire runs on port {}", status.port.unwrap_or_default()),
            State::Updating => "Hardwire is being updated".into(),
            State::Error => "Hardwire has a problem".to_owned(),
        }));
    }
    let is_over = !status.busy && !matches!(status.state, State::Starting | State::Updating);
    let went_wrong = status.message.is_some();
    let _ = app.emit_to(popover::LABEL, "status", view);
    if is_over && items.chosen.swap(false, Ordering::Relaxed) && went_wrong {
        popover::show(app);
    }
}
