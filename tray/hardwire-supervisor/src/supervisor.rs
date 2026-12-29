//! One thread looks after Hardwire. Only it starts and ends the server, so two wishes can't get in each other's way.

use std::{
    fs::DirBuilder,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        mpsc::{Receiver, Sender, channel},
    },
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;

use crate::{
    config::{Config, Port},
    page::No,
    programs::Programs,
    release::{self, Tag},
    server::{End, Server},
};

/// How often to look at Hardwire while it starts, and once it runs.
const SOON: Duration = Duration::from_millis(100);
const LATER: Duration = Duration::from_millis(if cfg!(test) { 100 } else { 2000 });
/// The first start after an installation can be slow: Python compiles every file, and a virus scanner reads them all.
const LONGEST_START: Duration = Duration::from_secs(60);
pub(crate) const LONGEST_FLASH: Duration =
    Duration::from_secs(if cfg!(test) { 6 } else { 10 * 60 });
const HOUR: Duration = Duration::from_secs(60 * 60);

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Stopped,
    Starting,
    Running,
    Updating,
    /// The message says what is wrong. Without one, Hardwire runs but doesn't answer.
    Error,
}

/// What is known about a newer version.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase", tag = "is", content = "detail")]
pub enum Update {
    Unknown,
    Checking,
    /// Why it couldn't be found out: no network, or no release yet. Said only to somebody who has asked.
    Failed(String),
    /// The installed version is the newest.
    Installed,
    /// This version can be installed.
    Ready(String),
    /// uv builds this version and tries it out. Meanwhile the old one runs on. If there is no uv yet, that is installed first.
    Fetching(String),
}

/// Everything that the icon, the menu and the window show.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Status {
    pub state: State,
    /// Hardwire's program is there, even if it doesn't answer. Then it can be stopped, else started.
    pub alive: bool,
    /// What went wrong last, or why Hardwire wasn't ended.
    pub message: Option<String>,
    /// Where Hardwire listens.
    pub port: Option<u16>,
    pub chosen_port: Port,
    /// The installed one. None: there is none, or it isn't known yet.
    pub version: Option<String>,
    pub update: Update,
    /// It is busy with a wish that takes some seconds, such as Stop. The next one waits for its end.
    pub busy: bool,
}

type UseLink = Box<dyn FnOnce(&str) + Send>;

enum Wish {
    Open(UseLink),
    Start,
    Stop,
    Restart,
    SetPort(Port),
    Check { by_hand: bool },
    Checked(Result<Tag, String>, bool),
    Update,
    TriedOut(Tag, Result<(), String>),
    Forget,
    End(Box<dyn FnOnce() + Send>),
    ShutDown(Sender<()>),
}

/// Wishes return at once. What comes of them is in the status.
pub struct Supervisor {
    wishes: Sender<Wish>,
    status: Arc<Mutex<Status>>,
}

impl Supervisor {
    /// `folder` is Hardwire's data folder. `programs` and `changed` are called in the thread of the supervisor. `changed` must
    /// not wait for a thread that waits for the supervisor.
    pub fn new(
        folder: PathBuf,
        programs: impl FnOnce() -> Programs + Send + 'static,
        changed: impl Fn(&Status) + Send + 'static,
    ) -> Self {
        let config = Config::load(&folder);
        let status = Arc::new(Mutex::new(Status {
            // That is what it does next, as soon as it knows where the programs are.
            state: if config.run {
                State::Starting
            } else {
                State::Stopped
            },
            alive: false,
            message: None,
            port: None,
            chosen_port: config.port,
            version: None,
            update: Update::Unknown,
            busy: false,
        }));
        let (wishes, incoming) = channel();
        let (me, shown) = (wishes.clone(), Arc::clone(&status));
        thread::spawn(move || {
            let keeper = Keeper {
                folder,
                programs: programs(),
                config,
                server: None,
                waiting: None,
                newest: None,
                next_check: Instant::now(),
                status: shown,
                changed: Box::new(changed),
                me,
            };
            keeper.work(incoming);
        });
        Self { wishes, status }
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    /// Starts Hardwire if necessary, and passes on a link that lets a browser in, unless the start fails.
    pub fn open(&self, use_link: impl FnOnce(&str) + Send + 'static) {
        self.wish(Wish::Open(Box::new(use_link)));
    }

    pub fn start(&self) {
        self.wish(Wish::Start);
    }

    /// This, and all below that end Hardwire, do nothing unless it says that it can end. The message then says why.
    pub fn stop(&self) {
        self.wish(Wish::Stop);
    }

    pub fn restart(&self) {
        self.wish(Wish::Restart);
    }

    /// A running Hardwire is started again, there.
    pub fn set_port(&self, port: Port) {
        self.wish(Wish::SetPort(port));
    }

    /// Looks for a newer version. That also happens by itself, once a day.
    pub fn check(&self) {
        self.wish(Wish::Check { by_hand: true });
    }

    /// Installs the version that the status calls ready.
    pub fn update(&self) {
        self.wish(Wish::Update);
    }

    /// Somebody has read the message. If Hardwire doesn't run, it still says why.
    pub fn forget_message(&self) {
        self.wish(Wish::Forget);
    }

    /// Ends Hardwire, and calls `then` when nothing of it is left. It runs again at the next start of the tray, unless it was stopped.
    pub fn end(&self, then: impl FnOnce() + Send + 'static) {
        self.wish(Wish::End(Box::new(then)));
    }

    /// For the end of a session, when it goes without a yes and nobody is there to read why not. It returns when nothing of Hardwire is left.
    /// If that says that it writes to a board, this waits, but not for ever.
    pub fn shut_down(&self) {
        let (done, wait) = channel();
        self.wish(Wish::ShutDown(done));
        let _ = wait.recv();
    }

    fn wish(&self, wish: Wish) {
        let _ = self.wishes.send(wish);
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.shut_down();
    }
}

struct Keeper {
    folder: PathBuf,
    programs: Programs,
    config: Config,
    server: Option<Server>,
    /// Who wants a link. Only the last one gets it, because it works once.
    waiting: Option<UseLink>,
    newest: Option<Tag>,
    next_check: Instant,
    status: Arc<Mutex<Status>>,
    changed: Box<dyn Fn(&Status)>,
    me: Sender<Wish>,
}

impl Keeper {
    fn work(mut self, wishes: Receiver<Wish>) {
        let mut folder = DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut folder, 0o700);
        let made = folder.recursive(true).create(&self.folder);
        if let Err(e) = made {
            self.fail(format!("{} can't be made: {e}", self.folder.display()));
        } else if self.config.run {
            self.start(self.config.port);
        }
        loop {
            if Instant::now() >= self.next_check && (self.is_open() || !self.is_installed()) {
                self.check(false);
            }
            let is_urgent = self.waiting.is_some() || self.state() == State::Starting;
            match wishes.recv_timeout(if is_urgent { SOON } else { LATER }) {
                Ok(Wish::ShutDown(_done)) => {
                    self.wait_for_flash();
                    return self.stop();
                }
                Ok(wish) => self.carry_out(wish),
                Err(_) => self.look(),
            }
        }
    }

    fn carry_out(&mut self, wish: Wish) {
        let is_slow = matches!(
            wish,
            Wish::Stop | Wish::Restart | Wish::SetPort(_) | Wish::TriedOut(..) | Wish::End(_)
        );
        self.set(|status| status.busy = is_slow);
        match wish {
            Wish::Open(use_link) => {
                self.waiting = Some(use_link);
                self.keep_running(true);
                self.start(self.config.port);
                self.hand_over_link();
            }
            Wish::Start => {
                self.keep_running(true);
                self.start(self.config.port);
            }
            Wish::Stop if self.may_end() => {
                self.keep_running(false);
                self.stop();
            }
            Wish::Restart if self.may_end() => {
                self.keep_running(true);
                self.end_server(|status| status.state = State::Starting);
                self.start(self.config.port);
            }
            Wish::SetPort(port) if self.may_end() => {
                self.take_port(port);
                if self.state() != State::Stopped {
                    self.end_server(|status| status.state = State::Starting);
                    self.start(port);
                }
            }
            Wish::Check { by_hand } => self.check(by_hand),
            Wish::Checked(newest, by_hand) => self.checked(newest, by_hand),
            Wish::Update => self.try_out(),
            Wish::TriedOut(version, works) => self.tried_out(version, works),
            Wish::Forget if self.state() == State::Running => {
                self.set(|status| status.message = None);
            }
            Wish::End(then) if self.may_end() => {
                self.stop();
                then();
            }
            _ => {}
        }
        self.set(|status| status.busy = false);
    }

    // The server

    /// For everything that the user can wish. Without a yes Hardwire runs on, and the message says why.
    fn may_end(&mut self) -> bool {
        let no = self.ask_to_end().err();
        let may = no.is_none();
        self.set(|status| status.message = no.map(|no| no.why));
        may
    }

    fn ask_to_end(&mut self) -> Result<(), No> {
        self.server.as_mut().map_or(Ok(()), Server::may_end)
    }

    /// Returns when Hardwire can end, or has to. Only a flash that it has told about counts, and an answer that is lost after that doesn't mean
    /// that the flash is over.
    fn wait_for_flash(&mut self) {
        let deadline = Instant::now() + LONGEST_FLASH;
        let mut is_flashing = false;
        while let Err(no) = self.ask_to_end() {
            is_flashing |= no.is_flashing;
            if !is_flashing || Instant::now() >= deadline {
                return;
            }
            thread::sleep(LATER);
        }
    }

    /// Saves what the user wants. What went wrong before is settled by that.
    fn keep_running(&mut self, run: bool) {
        self.config.run = run;
        self.set(|status| status.message = None);
        self.save();
    }

    fn take_port(&mut self, port: Port) {
        self.config.port = port;
        self.set(|status| status.chosen_port = port);
        self.save();
    }

    fn save(&self) {
        if let Err(e) = self.config.save(&self.folder) {
            let why = format!("tray.json can't be written: {e}");
            self.set(|status| status.message = Some(why));
        }
    }

    fn start(&mut self, port: Port) {
        if self.server.is_some() {
            return;
        }
        match Server::start(&self.programs, &self.folder, port) {
            Ok(server) => {
                self.server = Some(server);
                self.set(|status| {
                    status.state = State::Starting;
                    status.alive = true;
                });
            }
            Err(why) => self.fail(why),
        }
    }

    /// Ends Hardwire if it is there. The status changes in one step, or the window could show for a moment that it runs without a port.
    fn end_server(&mut self, change: impl FnOnce(&mut Status)) {
        let mut server = self.server.take();
        if let Some(server) = &mut server {
            server.stop();
        }
        self.set(|status| {
            status.alive = false;
            status.port = None;
            if server.is_some() {
                status.message = None; // it was about that one
            }
            change(status);
        });
    }

    fn stop(&mut self) {
        self.waiting = None;
        self.end_server(|status| status.state = State::Stopped);
    }

    fn fail(&mut self, why: String) {
        self.waiting = None;
        self.end_server(|status| {
            status.state = State::Error;
            status.message = Some(why);
        });
    }

    /// Has the server come up, ended or fallen silent since the last look?
    fn look(&mut self) {
        let state = self.state();
        let Some(server) = &mut self.server else {
            return;
        };
        match server.ended() {
            None => {}
            Some(End::Stopped) => return self.stop(),
            Some(End::Failed(why)) => return self.fail(why),
            Some(End::Again) => {
                self.end_server(|status| status.state = State::Starting);
                return self.start(Port::default()); // it knows on which port its pages wait
            }
            Some(End::Update) => return self.update_from_page(),
        }
        if let Some((port, is_new)) = server.answers() {
            server.silent = 0;
            if self.config.port.number().is_some_and(|mine| mine != port)
                && let Ok(port) = Port::try_from(u32::from(port))
            {
                self.take_port(port); // it was changed in the page
            }
            self.set(|status| {
                status.state = State::Running;
                status.port = Some(port);
            });
            self.hand_over_link();
            if is_new {
                self.meet();
            }
            return;
        }
        server.silent += 1;
        if state == State::Starting && server.started.elapsed() > LONGEST_START {
            self.fail("Hardwire didn't answer within a minute. Its folder has a tray.log that may say why.".into());
        } else if state == State::Running && server.silent == 3 {
            self.set(|status| status.state = State::Error);
        }
    }

    /// Hardwire has just started. Its page can start it again, too, and as another version.
    fn meet(&mut self) {
        let (version, update) = self.compare();
        self.set(|status| {
            status.version = version;
            if let Some(update) = update
                && !matches!(status.update, Update::Checking | Update::Fetching(_))
            {
                status.update = update;
            }
        });
    }

    fn hand_over_link(&mut self) {
        if self.waiting.is_some()
            && let Some(link) = self.server.as_ref().and_then(Server::link)
            && let Some(use_link) = self.waiting.take()
        {
            use_link(&link);
        }
    }

    // Newer versions

    fn is_open(&self) -> bool {
        self.server.as_ref().is_some_and(|it| it.page().is_some())
    }

    fn is_installed(&self) -> bool {
        self.programs.find("hardwire").is_some()
    }

    fn check(&mut self, by_hand: bool) {
        if by_hand {
            self.set(|status| status.update = Update::Checking);
        }
        self.next_check = Instant::now() + HOUR;
        let page = self.server.as_ref().and_then(Server::page).cloned();
        let (programs, me) = (self.programs.clone(), self.me.clone());
        // In a thread of its own, because without a network this can take some seconds.
        thread::spawn(move || {
            if by_hand || page.is_none_or(|page| page.may_check()) {
                let _ = me.send(Wish::Checked(release::newest(&programs), by_hand));
            }
        });
    }

    fn checked(&mut self, newest: Result<Tag, String>, by_hand: bool) {
        let mut failure = None;
        match newest {
            Ok(newest) => {
                self.newest = Some(newest);
                self.next_check = Instant::now() + 24 * HOUR;
            }
            Err(why) => failure = by_hand.then_some(why),
        }
        let (version, update) = self.compare();
        self.set(|status| {
            status.version = version;
            if !matches!(status.update, Update::Fetching(_)) {
                status.update = match (update, failure) {
                    (Some(Update::Ready(version)), _) => Update::Ready(version),
                    (_, Some(why)) => Update::Failed(why),
                    (update, None) => update.unwrap_or(Update::Unknown),
                };
            }
        });
    }

    /// -> what is installed, and whether the newest release is newer, if that is known
    fn compare(&self) -> (Option<String>, Option<Update>) {
        let said = self.programs.ask("hardwire", ["--version"]).ok();
        let version = said.and_then(|said| Tag::parse(&format!("v{}", said.trim())));
        let update = self.newest.as_ref().map(|newest| match &version {
            Some(version) if !newest.is_newer_than(version) => Update::Installed,
            _ => Update::Ready(newest.version().into()),
        });
        (version.map(|version| version.version().into()), update)
    }

    /// The newest version, if it isn't the installed one
    fn ready(&self) -> Option<Tag> {
        let is_ready = matches!(self.status.lock().unwrap().update, Update::Ready(_));
        self.newest.clone().filter(|_| is_ready)
    }

    fn try_out(&mut self) {
        let Some(version) = self.ready() else {
            return;
        };
        self.set(|status| {
            status.update = Update::Fetching(version.version().into());
            if status.state == State::Running {
                status.message = None;
            }
        });
        let (programs, me) = (self.programs.clone(), self.me.clone());
        let folder = self.folder.clone();
        thread::spawn(move || {
            let works = release::try_out(&programs, &version, &folder);
            let _ = me.send(Wish::TriedOut(version, works));
        });
    }

    fn tried_out(&mut self, version: Tag, works: Result<(), String>) {
        match works {
            Err(why) => {
                let version = version.version();
                let why = format!(
                    "Version {version} can't be installed here, so nothing was changed: {why}"
                );
                self.set(|status| status.message = Some(why));
            }
            Ok(()) if self.may_end() => {
                self.end_server(|status| status.state = State::Updating);
                if self.install(&version) && self.config.run {
                    self.start(self.config.port);
                } else if self.state() == State::Updating {
                    self.stop();
                }
            }
            Ok(()) => {} // Hardwire hasn't said yes
        }
        let (version, update) = self.compare();
        self.set(|status| {
            status.version = version;
            status.update = update.unwrap_or(Update::Unknown);
        });
    }

    /// Somebody has pressed Update in Hardwire's page. Hardwire has tried the new version out, and ended to make room for it. If GitHub can't be
    /// asked just now, it is the one that was the newest before.
    fn update_from_page(&mut self) {
        self.end_server(|status| status.state = State::Updating);
        let newest = release::newest(&self.programs);
        let is_there = match newest.or_else(|why| self.ready().ok_or(why)) {
            Ok(version) => {
                self.newest = Some(version.clone());
                self.install(&version)
            }
            Err(why) => {
                self.set(|status| status.message = Some(format!("The update failed: {why}")));
                true
            }
        };
        if is_there {
            self.start(Port::default());
        }
    }

    /// -> whether there is a Hardwire that can be started. If this goes wrong, it is the old one.
    fn install(&mut self, version: &Tag) -> bool {
        if let Err(why) = release::install(&self.programs, version, &self.folder) {
            let why = format!("The update to {} failed: {why}", version.version());
            if !self.is_installed() {
                self.fail(why);
                return false;
            }
            self.set(|status| status.message = Some(why));
        }
        true
    }

    // The status

    fn state(&self) -> State {
        self.status.lock().unwrap().state
    }

    fn set(&self, change: impl FnOnce(&mut Status)) {
        let mut status = self.status.lock().unwrap();
        let before = status.clone();
        change(&mut status);
        let now = status.clone();
        drop(status);
        if now != before {
            (self.changed)(&now);
        }
    }
}
