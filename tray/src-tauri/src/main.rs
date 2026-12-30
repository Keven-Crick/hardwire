//! Hardwire in the menu bar or the tray: an icon, its menu, and a small window. This is only the shell. What happens to Hardwire is up to
//! the supervisor.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod icon;
mod popover;
mod tray;

use std::thread;

use hardwire_supervisor::{Port, Programs, Supervisor, data_folder};
use popover::Popover;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tauri_plugin_autostart::ManagerExt;
use tray::View;

/// How the system starts it at login. Then the window stays away.
const AT_LOGIN: &str = "--at-login";

fn main() {
    let at_login = std::env::args().any(|argument| argument == AT_LOGIN);
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(tray::menu_for_the_window);
    builder
        // The first of the plugins, so that a second start does nothing but show the window of the first. Without a tray on the desktop,
        // that is also the way to the window.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            on_main_thread(app, popover::show)
        }))
        .plugin(tauri_plugin_autostart::Builder::new().arg(AT_LOGIN).build())
        .manage(Popover::default())
        .invoke_handler(tauri::generate_handler![status, act, set_port, fit])
        .on_window_event(popover::on_event)
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            tray::build(app.handle())?;
            let folder = data_folder().ok_or("There is no home folder.")?;
            let handle = app.handle().clone();
            let changed = move |_: &_| on_main_thread(&handle, tray::refresh);
            app.manage(Supervisor::new(folder, Programs::of_the_user, changed));
            // The end of a session, kill, and Ctrl+C in a terminal
            let handle = app.handle().clone();
            ctrlc::set_handler(move || handle.exit(0))?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Hardwire's tray can't start")
        .run(move |app, event| match event {
            RunEvent::Ready if !at_login || app.tray_by_id(tray::ID).is_none() => {
                popover::show(app)
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => popover::show(app),
            RunEvent::Exit => app.state::<Supervisor>().shut_down(),
            _ => {}
        });
}

/// Does something there without waiting for it: at the end, that thread waits for the supervisor.
fn on_main_thread(app: &AppHandle, what: impl FnOnce(&AppHandle) + Send + 'static) {
    let own = app.clone();
    let _ = app.run_on_main_thread(move || what(&own));
}

/// What a button of the window or an item of the menu does.
#[tauri::command]
fn act(app: AppHandle, what: &str) -> Result<(), String> {
    let supervisor = app.state::<Supervisor>();
    match what {
        "open" => {
            let app = app.clone();
            supervisor.open(move |link| {
                let link = link.to_owned();
                // A browser that isn't running yet can keep this waiting for as long as it runs.
                thread::spawn(move || {
                    if !show_in_browser(&link) {
                        let why = "No browser opened. Set a default browser for this computer.";
                        on_main_thread(&app, |app| tell(app, why.into()));
                    }
                });
            });
        }
        "start" => supervisor.start(),
        "stop" => supervisor.stop(),
        "restart" => supervisor.restart(),
        "check" => supervisor.check(),
        "update" => supervisor.update(),
        "port" => {
            popover::show(&app);
            let _ = app.emit_to(popover::LABEL, "port", ());
        }
        "login" => {
            let login = app.autolaunch();
            let changed = if login.is_enabled().unwrap_or(false) {
                login.disable()
            } else {
                login.enable()
            };
            tray::refresh(&app);
            changed.map_err(|e| format!("Launch at login can't be changed: {e}"))?;
        }
        "hide" => popover::hide(&app),
        "quit" => {
            let app = app.clone();
            supervisor.end(move || app.exit(0));
        }
        _ => return Err(format!("There is no {what}.")),
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn show_in_browser(link: &str) -> bool {
    open::commands(link).into_iter().any(|mut command| {
        hardwire_supervisor::as_the_user(&mut command);
        command.status().is_ok_and(|end| end.success())
    })
}

#[cfg(not(target_os = "linux"))]
fn show_in_browser(link: &str) -> bool {
    open::that_detached(link).is_ok()
}

/// Says in the window what went wrong outside of it.
fn tell(app: &AppHandle, why: String) {
    popover::show(app);
    let _ = app.emit_to(popover::LABEL, "problem", why);
}

#[tauri::command]
fn status(app: AppHandle) -> View {
    View::of(&app)
}

#[tauri::command]
fn set_port(supervisor: State<Supervisor>, port: u32) -> Result<(), &'static str> {
    supervisor.set_port(Port::try_from(port)?);
    Ok(())
}

#[tauri::command]
fn fit(app: AppHandle, height: f64) {
    popover::fit(&app, height);
}
