# Hardwire in the menu bar

An icon in the menu bar of a Mac, or in the tray of Windows and Linux. It starts [Hardwire](https://github.com/Keven-Crick/hardwire), lets your
browser in, keeps it up to date, and ends it when you quit. You need no terminal for that.

A click on the icon opens a small window, a right click opens a menu. On Ubuntu, and wherever else GNOME shows the icon, a click opens the menu and a double
click the window. Both do the same, only Restart is just in the window:

| | |
|---|---|
| **Open Hardwire** | opens the page in your browser, and starts Hardwire before that if it doesn't run. If it isn't installed yet, this button installs it, on a new computer together with [uv](https://docs.astral.sh/uv/) |
| **Start, Stop, Restart** | Stop also ends what the agents are doing. It stays off until you start it again, also after a restart of the computer |
| **Port** | one from 1024 to 65535. A running Hardwire is started again there. If the field is empty, the settings of Hardwire decide |
| **Launch at login** | off, until you switch it on |
| **Update to ...** | tries the new version out, puts it in the place of the old one, and starts it. Your chats, keys and settings stay |
| **Quit** | ends Hardwire, and the icon goes away |

The mark on the icon says how it is doing: a disc when it runs, half a disc while it starts or is being updated, a ring when it is off, and a cross when
something is wrong. The window then says what.

## What it does behind that

- **It is the parent of Hardwire.** It starts `hardwire --no-open`, asks it every two seconds whether it still answers, and leaves nothing behind when you quit.
- **It doesn't cut a flash in half.** Before it ends Hardwire for a stop, a restart, another port, an update or a quit, it asks Hardwire, and only a clear yes
  counts. While Hardwire writes to a board it says no. If it says no, answers with an error, says nothing for ten seconds or is still starting, it runs on, and the
  window tells you why. Only the end of your session, or a signal from outside, goes without a yes, because then nobody can be asked. If Hardwire says that it is
  writing, the tray waits for that as long as the system lets it, but not more than ten minutes.
- **An update interrupts nobody until it works.** uv builds the new version and starts it once while the old one runs on. Only then Hardwire ends for a
  moment. If the new version can't be had or doesn't start on your computer, nothing changes.
- **It brings what it needs.** uv installs and updates Hardwire. If you don't have it, the tray first runs the installer of its makers, `https://astral.sh/uv/install.sh`
  or on Windows `install.ps1`, just as Hardwire's own install command does: for your user only, into `~/.local/bin`, without `sudo` or an administrator. It runs only
  if all of it has arrived. If something goes wrong, nothing of Hardwire is installed, and the window tells you why. On Linux this takes `curl` or `wget`.
  On Windows, uv's installer also puts that folder on your `PATH`. On macOS and Linux your shell's files stay as they are. If a terminal should find `hardwire`, too, and
  doesn't, run `~/.local/bin/uv tool update-shell` once.
- **Updates come from one place.** Once a day, while Hardwire runs, it asks GitHub for the newest release of `Keven-Crick/hardwire`, unless you have turned that
  off in the settings of Hardwire. All that it takes from the answer is the version, and only if it is one: `v1.2.3`, perhaps with something like `-rc.1` behind
  it. Where the version comes from is fixed. Without a network nothing happens, and nothing is said unless you asked.
- **The link stays secret.** Hardwire lets a browser in with a link that works once. The tray hands it to your browser, and never shows it, logs it or saves it.
- **It finds what your terminal finds.** Programs from the Dock get a short `PATH` from macOS, so it asks your login shell for the full one. Without that,
  Hardwire would find neither Node.js nor `arduino-cli`.
- **It keeps two files in `~/.hardwire`,** or in the folder that `HARDWIRE_HOME` names: `tray.json` with the port and whether Hardwire should run, and
  `tray.log` with what Hardwire and uv have said when something went wrong.

It updates Hardwire, not itself.

## Build it

For a build on your own system you need [Rust](https://rustup.rs) and [Node.js](https://nodejs.org) 22, on the system that the app is for. The result is in `dist/`.

| For | Run | You get |
|---|---|---|
| macOS | `sh scripts/build-release.sh` | a `.dmg` for Apple silicon and Intel |
| Linux | `sh scripts/build-release.sh --container` | an `.AppImage` for the processor of this computer and its `.zsync` file |
| Windows | `.\scripts\build-release.ps1` | an `.exe` installer for one user, and an `.msi` |

macOS also needs the Xcode command line tools, Windows the C++ build tools that rustup offers.

On Linux, install Podman or Docker and run the command above from `tray/`. It uses Podman if you have both. The first step needs the internet.
Rust, Node.js and the libraries go into a fresh Ubuntu 22.04 container, not onto your computer. Publish both files from `dist/` together so AppImageUpdate can find the update.
Run it on x86-64 for `amd64`, or on ARM64 for `aarch64`.

Why Ubuntu 22.04? The app and the libraries it brings along use the C library of the computer that runs it. Build them on a newer Ubuntu and they
can ask for a version newer than 2.35. For a local build without a container, leave off `--container`. The script names any missing headers.

Without a certificate, macOS and Windows warn before the first start. For a `.dmg` without a warning, give Tauri an Apple Developer ID through its environment
variables `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID`, and it also has the app notarized. Never write them into a file here.

To work on it: `cargo test` needs neither a desktop nor a web view. `cargo run -p hardwire-tray` starts the app.

## Files

| | |
|---|---|
| `hardwire-supervisor/` | everything that happens to Hardwire: start, watch, end, port, update. A library without a window |
| `src-tauri/` | the app around it, with [Tauri](https://tauri.app): icon, menu, where the window appears |
| `ui/` | the window: HTML, CSS and one script, without a framework and without a build step |
| `scripts/` | the build scripts, and `third-party.py`, which writes [THIRD_PARTY_TRAY.md](THIRD_PARTY_TRAY.md) after a change of `Cargo.lock`. The libraries of the `.AppImage` are in `appimage-libraries.md` |

### What the tray and Hardwire have agreed on

| | |
|---|---|
| `hardwire --no-open --data FOLDER [--port N]` | prints `Open: LINK`, and `Another browser: LINK` after each use. The first link is for the tray |
| `POST /api/stop` | 200, or another 2xx: it ends. 409: it writes to a board, and `error.message` says so. Anything else, or no answer: it may be writing, so it isn't ended |
| `GET /api/state` | `settings.check_updates`: may the tray look for updates by itself? |
| exit code 0 | somebody has stopped it |
| exit code 100 | with `HARDWIRE_TRAY=1`: start me again, without `--port` |
| exit code 101 | with `HARDWIRE_TRAY=1`: put the newest version in my place, then start me again |
| any other exit code | the last line on stderr says why |

A Hardwire that doesn't know the last two starts itself again. On macOS and Linux it stays the same process, and the tray follows it.

## What has been tried

| | Tried | Not yet |
|---|---|---|
| Linux | Ubuntu 22.04 on x86-64 and ARM64: both `.AppImage` files opened a window on a virtual screen without a network, a session bus, a tray, uv or Hardwire, and quit on a signal. Earlier builds: Ubuntu 24.04 on x86-64 and on ARM, each with its `.AppImage` on a virtual screen, with the real uv and the real Hardwire. In a home folder with neither of them, one item of the menu installed both, once with `curl` and once with only `wget`. Then Stop, Start, Open, a restart and an update in Hardwire's page, a flash that must not be interrupted, a Hardwire that stands still, Quit, and the end of the session. The version before this one also in GNOME 46 on Wayland, on ARM, with Ubuntu's icons and without | KDE, a desktop on a real screen |
| macOS | the compiler and its lints accept the code, for Apple silicon | everything else. Nobody has linked or started it on a Mac |
| Windows | the compiler and its lints accept the code | everything else. Nobody has linked or started it on Windows |
| Updates | from 1.0.0 to 1.0.1, where a script played GitHub | from a real release |

## What to know

- A Hardwire that hangs and never answers can't be ended here, because nobody knows whether it is writing to a board. If you are sure that it isn't, end it in the task
  manager of your system, or log out.
- On macOS and Linux it learns your `PATH` when it starts. If you put Node.js or `arduino-cli` into a new folder later, quit it and start it again. On Windows, Hardwire looks again by itself.
- Only one Hardwire can use a data folder. If you have started one in a terminal, the tray says so and doesn't touch it.
- If the tray itself is killed, Linux and Windows end Hardwire with it. On a Mac it goes on, and has to be ended by hand.
- GNOME has no place for such icons without an extension. Ubuntu brings one, Fedora doesn't. On Linux desktops without a tray host (`StatusNotifierWatcher`), the window stays open and appears in the taskbar. Use Quit to close it.
- On Wayland the system decides where a window appears. So this one isn't at the icon there.

## Licence

[MIT](LICENSE), Copyright (c) 2026 [Keven Crick](https://kevencrick.com). The font is [Inter](https://github.com/rsms/inter), [OFL 1.1](ui/inter.LICENSE), the same file as in
Hardwire. Tauri, its plugins and the other Rust packages in the app are listed with their licences in [THIRD_PARTY_TRAY.md](THIRD_PARTY_TRAY.md), which every installer brings
along.
