//! Hardwire as a running program: how it is started, what it prints, and how it ends.

use std::{
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use regex_lite::Regex;

use crate::{
    config::Port,
    page::{self, No, Page},
    programs::{Program, Programs, last_words},
};

/// With HARDWIRE_TRAY=1, Hardwire doesn't start itself again and doesn't replace itself. It ends with one of these, and leaves that to the
/// tray. On Windows nothing that it starts could outlive it here.
const AGAIN: i32 = 100;
const UPDATE: i32 = 101;
/// How long a browser may take to start, and to use its link.
const BROWSER: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 10 });

pub enum End {
    /// Somebody has asked it to end.
    Stopped,
    /// It wants to be started again,
    Again,
    /// or that too, but with the newest version in its place.
    Update,
    /// In its own words.
    Failed(String),
}

/// A link lets one browser in, once. Whoever has it can use Hardwire, so it is never shown, logged or saved.
#[derive(Default)]
struct Printed {
    /// How many times it has started. Without HARDWIRE_TRAY, Hardwire 1.0 can start itself again in the same process.
    starts: u32,
    port: u16,
    /// The newest one. Hardwire prints another as soon as this one is used.
    link: Option<String>,
    /// When a browser got it.
    given: Option<Instant>,
}

impl Printed {
    fn read(&mut self, line: &str, form: &Regex) {
        let Some(parts) = form.captures(line) else {
            return;
        };
        let Ok(port) = parts[3].parse() else {
            return;
        };
        self.port = port;
        self.link = Some(parts[2].to_owned());
        self.given = None;
        self.starts += u32::from(&parts[1] == "Open");
    }

    fn form() -> Regex {
        let form =
            r"^\s*(Open|Another browser): (http://127\.0\.0\.1:(\d+)/\?token=[A-Za-z0-9_-]+)\s*$";
        Regex::new(form).unwrap()
    }
}

pub struct Server {
    program: Program,
    printed: Arc<Mutex<Printed>>,
    log: Log,
    page: Option<Page>,
    /// The start for which that page is.
    met: u32,
    pub started: Instant,
    /// How many times in a row it hasn't answered.
    pub silent: u32,
}

impl Server {
    pub fn start(programs: &Programs, folder: &Path, port: Port) -> Result<Self, String> {
        let mut command = programs
            .command("hardwire")
            .ok_or("Hardwire isn't installed on this computer.")?;
        let log = Log::of(folder);
        log.clear()?;
        command
            .arg("--no-open")
            .arg("--data")
            .arg(folder)
            .env("HARDWIRE_TRAY", "1")
            .stdout(Stdio::piped())
            .stderr(log.open()?);
        if let Some(port) = port.number() {
            command.args(["--port", &port.to_string()]);
        }
        let mut program =
            Program::start(command).map_err(|e| format!("Hardwire didn't start: {e}"))?;
        let printed = Arc::new(Mutex::new(Printed::default()));
        if let Some(output) = program.output() {
            let (printed, form) = (Arc::clone(&printed), Printed::form());
            thread::spawn(move || {
                for line in BufReader::new(output).split(b'\n').map_while(Result::ok) {
                    let line = String::from_utf8_lossy(&line);
                    printed.lock().unwrap().read(&line, &form);
                }
            });
        }
        Ok(Self {
            program,
            printed,
            log,
            page: None,
            met: 0,
            started: Instant::now(),
            silent: 0,
        })
    }

    /// None: it doesn't answer. Else its port, and whether this is the first answer since it has started.
    pub fn answers(&mut self) -> Option<(u16, bool)> {
        let (starts, port, link) = {
            let mut printed = self.printed.lock().unwrap();
            let is_met = printed.starts == self.met;
            let link = if is_met { None } else { printed.link.take() };
            (printed.starts, printed.port, link)
        };
        if starts == self.met {
            return (starts > 0 && page::answers(port)).then_some((port, false));
        }
        // The first link is for the tray itself.
        let link = link?;
        if let Ok(page) = Page::enter(port, &link) {
            (self.page, self.met) = (Some(page), starts);
            Some((port, true))
        } else {
            // If it was used and only the answer got lost, Hardwire prints another one.
            self.printed.lock().unwrap().link.get_or_insert(link);
            None
        }
    }

    pub fn page(&self) -> Option<&Page> {
        self.page.as_ref()
    }

    /// For a browser. The next one has to wait until this one has used it, or until it is clear that it never will.
    pub fn link(&self) -> Option<String> {
        let mut printed = self.printed.lock().unwrap();
        let is_given = printed.given.is_some_and(|at| at.elapsed() < BROWSER);
        if is_given || printed.starts != self.met {
            return None;
        }
        let link = printed.link.clone()?;
        printed.given = Some(Instant::now());
        Some(link)
    }

    /// None: it still runs.
    pub fn ended(&mut self) -> Option<End> {
        let end = self.program.ended()?;
        Some(match end.code() {
            Some(0) => End::Stopped,
            Some(AGAIN) => End::Again,
            Some(UPDATE) => End::Update,
            _ => {
                let words = self.log.last_words();
                End::Failed(words.unwrap_or_else(|| format!("Hardwire ended with {end}.")))
            }
        })
    }

    /// Asks it to end. That takes the page of this very start: the one before may have been on a port where somebody else listens now.
    pub fn may_end(&mut self) -> Result<(), No> {
        let is_met = self.printed.lock().unwrap().starts == self.met;
        let answer = match &self.page {
            Some(page) if is_met => page.stop(),
            _ => Err(No::unclear(
                "Hardwire is still starting and can't be asked yet, so it was left running. Try again in a few seconds.".into(),
            )),
        };
        // If it has ended by itself, there is nothing left that could be interrupted.
        answer.or_else(|no| self.program.ended().map(drop).ok_or(no))
    }

    /// If there is a page, that one has asked Hardwire already.
    pub fn stop(&mut self) {
        self.program.stop(self.page.is_some());
    }
}

/// `tray.log`: what Hardwire and uv have said on stderr since the last start. Links go to stdout, so none gets in here.
#[derive(Clone)]
pub struct Log(PathBuf);

impl Log {
    pub fn of(folder: &Path) -> Self {
        Self(folder.join("tray.log"))
    }

    fn clear(&self) -> Result<(), String> {
        let file = self.open()?;
        file.set_len(0).map_err(|e| self.wrong(&e))
    }

    /// Everybody writes at its end, because uv may have something to say while Hardwire runs.
    pub fn open(&self) -> Result<File, String> {
        let mut options = OpenOptions::new();
        options.append(true).create(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.open(&self.0).map_err(|e| self.wrong(&e))
    }

    pub fn last_words(&self) -> Option<String> {
        last_words(&fs::read(&self.0).ok()?)
    }

    fn wrong(&self, e: &std::io::Error) -> String {
        format!("{} can't be written: {e}", self.0.display())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_link_to_this_computer_is_ever_opened() {
        let mut printed = Printed::default();
        let form = Printed::form();
        printed.read("  Open: http://127.0.0.1:8765/?token=aB-_9", &form);
        assert_eq!((printed.starts, printed.port), (1, 8765));
        printed.read(
            "  Another browser: http://127.0.0.1:8765/?token=second\r",
            &form,
        );
        assert_eq!(printed.starts, 1);
        let right = Some("http://127.0.0.1:8765/?token=second");
        for line in [
            "  Hardwire 1.0.0",
            "  Open: http://evil.example/?token=x",
            "  Open: http://127.0.0.1:8765@evil.example/?token=x",
            "  Open: http://127.0.0.1:99999/?token=x",
            "  Open: http://127.0.0.1:8765/?token=x y",
            "  Open: file:///etc/passwd",
            "I said Open: http://127.0.0.1:8765/?token=x",
        ] {
            printed.read(line, &form);
            assert_eq!(
                (printed.starts, printed.link.as_deref()),
                (1, right),
                "{line}"
            );
        }
    }
}
