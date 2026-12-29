//! Starts, watches, updates and ends the Hardwire server for the tray. There is nothing here to look at: the window, the menu
//! and the icon are in `src-tauri/`.
//!
//! Hardwire is a child of the tray. It prints a link that works once, and this is the only way in, so its output is read all
//! the time. Nobody else ever sees the link.

mod config;
mod page;
mod programs;
mod release;
mod server;
mod supervisor;
#[cfg(all(test, unix))]
mod tests;

pub use config::{Port, data_folder};
pub use programs::{Programs, as_the_user};
pub use supervisor::{State, Status, Supervisor, Update};
