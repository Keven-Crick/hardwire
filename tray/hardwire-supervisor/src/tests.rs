//! The life of the server, with real processes. Only Hardwire, uv and curl are played by the small programs in tests/stand-ins/.

use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    os::unix::fs::symlink,
    path::{Path, PathBuf},
    process,
    sync::{
        atomic::{AtomicU16, Ordering},
        mpsc::{Receiver, channel},
    },
    thread::{self, sleep},
    time::{Duration, Instant},
};

use tempfile::TempDir;

use crate::{
    Port, Programs, State, Status, Supervisor, Update, config::Config, programs::install,
    server::Server, supervisor::LONGEST_FLASH,
};

const BUSY: &str = "flash is at work on XIAO ESP32-S3 and can't be stopped safely. Try again when it has finished.";
const ADDRESS: &str = "https://github.com/Keven-Crick/hardwire/archive/refs/tags/v1.0.1.tar.gz";
const LEFT: &str = "so it was left running: it may be writing to a board. Try again in a moment.";

struct Stage {
    folder: TempDir,
}

impl Stage {
    fn new() -> Self {
        let stage = Self {
            folder: tempfile::tempdir().unwrap(),
        };
        fs::create_dir(stage.bin("")).unwrap();
        fs::create_dir(stage.data("")).unwrap();
        let stand_ins = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/stand-ins");
        let programs = ["hardwire", "uv", "curl"].map(|name| stand_ins.join(name));
        install(&programs, &stage.bin(""));
        fs::write(stage.bin("version"), "1.0.0\n").unwrap();
        stage
    }

    /// No Hardwire and no uv yet, but a network, and one program that can fetch files. Nothing else is in its PATH.
    fn new_computer(fetches: &str) -> Self {
        let stage = Self::new();
        for (now, then) in [
            ("hardwire", "hardwire.away"),
            ("uv", "uv.away"),
            ("curl", fetches),
        ] {
            fs::rename(stage.bin(now), stage.bin(then)).unwrap();
        }
        for name in ["sh", "cat", "mv", "dirname", "grep", "sleep", "python3"] {
            let tool = Programs::on("/usr/bin:/bin".into()).find(name).unwrap();
            symlink(tool, stage.bin(name)).unwrap();
        }
        fs::write(stage.bin("newest"), "v1.0.1").unwrap();
        stage
    }

    fn bin(&self, name: &str) -> PathBuf {
        self.folder.path().join("bin").join(name)
    }

    fn data(&self, name: &str) -> PathBuf {
        self.folder.path().join("data").join(name)
    }

    fn programs(&self) -> Programs {
        let is_new = self.bin("python3").exists();
        let others = if is_new { "" } else { ":/usr/bin:/bin" };
        Programs::on(format!("{}{others}", self.bin("").display()).into())
    }

    fn supervisor(&self) -> Supervisor {
        let programs = self.programs();
        Supervisor::new(self.data(""), || programs, |_| {})
    }

    /// A file in its data folder changes how the stand-in for Hardwire behaves.
    fn let_it_be(&self, what: &str) {
        self.press(what, "");
    }

    fn press(&self, what: &str, port: &str) {
        // It must never see half a file.
        let new = self.data("new");
        fs::write(&new, port).unwrap();
        fs::rename(new, self.data(what)).unwrap();
    }

    fn no_longer(&self, what: &str) {
        fs::remove_file(self.data(what)).unwrap();
    }

    /// The server, its agent in another session, and its helper in the same group.
    fn processes(&self) -> Vec<i32> {
        let text = fs::read_to_string(self.data("started")).unwrap_or_default();
        text.split(' ').flat_map(str::parse).collect()
    }

    fn asked(&self, program: &str) -> String {
        fs::read_to_string(self.bin(&format!("{program}.log"))).unwrap_or_default()
    }
}

fn is_there(pid: i32) -> bool {
    unsafe { libc::kill(pid, 0) == 0 }
}

/// Looks again and again, for some seconds of its own time: if this program is stopped for a while, or hardly gets a processor, that doesn't count.
fn until<T>(seconds: u32, mut look: impl FnMut() -> Option<T>) -> Option<T> {
    (0..200 * seconds).find_map(|_| {
        let found = look();
        if found.is_none() {
            sleep(Duration::from_millis(5));
        }
        found
    })
}

fn nobody_is_left(of: &[i32]) {
    assert_eq!(of.len(), 3);
    let gone = until(2, || (!of.iter().any(|pid| is_there(*pid))).then_some(()));
    assert!(gone.is_some(), "still there: {of:?}");
}

fn wait_for(supervisor: &Supervisor, what: impl Fn(&Status) -> bool) -> Status {
    let now = until(20, || {
        let now = supervisor.status();
        // It may look at files, too. They have to belong to this status, not to one that has come since.
        let fits = !now.busy && what(&now) && supervisor.status() == now;
        fits.then_some(now)
    });
    now.unwrap_or_else(|| panic!("it stays {:?}", supervisor.status()))
}

fn state(state: State) -> impl Fn(&Status) -> bool {
    move |status| status.state == state
}

/// It runs, and what is known about its version is up to date.
fn runs(supervisor: &Supervisor) -> Status {
    wait_for(supervisor, |now| {
        now.state == State::Running && now.version.is_some()
    })
}

/// It didn't start, or has ended by itself -> why
fn failed(supervisor: &Supervisor) -> String {
    let status = wait_for(supervisor, |now| now.state == State::Error && !now.alive);
    status.message.unwrap()
}

fn can_update(status: &Status) -> bool {
    matches!(status.update, Update::Ready(_))
}

/// Stop, Restart, another port, Update and Quit: none of them ends Hardwire or changes anything. The message says why.
fn nothing_ends_it(stage: &Stage, supervisor: &Supervisor, why: &str) {
    let before = supervisor.status();
    let all = stage.processes();
    let wishes: [&dyn Fn(); 5] = [
        &|| supervisor.stop(),
        &|| supervisor.restart(),
        &|| supervisor.set_port(port(free_port())),
        &|| supervisor.update(),
        &|| supervisor.end(|| panic!("it hasn't ended")),
    ];
    for wish in wishes {
        wish();
        let status = wait_for(supervisor, |now| now.message.as_deref() == Some(why));
        let message = None;
        assert_eq!(Status { message, ..status }, before);
        supervisor.open(|_| {}); // settles the message
        wait_for(supervisor, |now| now.message.is_none());
    }
    assert!(all.len() == 3 && all.iter().all(|pid| is_there(*pid)));
    assert_eq!(stage.processes(), all);
    assert_eq!(fs::read_to_string(stage.bin("version")).unwrap(), "1.0.0\n");
}

/// Asks for a link. It is there when that is settled.
fn asks(supervisor: &Supervisor) -> Receiver<String> {
    let (tell, told) = channel();
    supervisor.open(move |link| tell.send(link.to_owned()).unwrap());
    told
}

/// Opens the page as a browser does -> the link, and the first line of the answer.
fn open(supervisor: &Supervisor) -> (String, String) {
    let told = asks(supervisor);
    let link = until(20, || told.try_recv().ok()).unwrap();
    let answer = visit(&link);
    (link, answer)
}

fn visit(link: &str) -> String {
    let (host, page) = link["http://".len()..].split_once('/').unwrap();
    let mut hardwire = TcpStream::connect(host).unwrap();
    write!(hardwire, "GET /{page} HTTP/1.0\r\nHost: {host}\r\n\r\n").unwrap();
    let mut answer = String::new();
    hardwire.read_to_string(&mut answer).unwrap();
    answer.lines().next().unwrap_or_default().to_owned()
}

/// Not one of the high ones that the system gives away: another program could get that before the test uses it.
fn free_port() -> u16 {
    static USED: AtomicU16 = AtomicU16::new(0);
    let first = 20000 + 16 * (process::id() % 625) as u16;
    loop {
        let port = first + USED.fetch_add(1, Ordering::Relaxed);
        if TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return port;
        }
    }
}

fn port(number: u16) -> Port {
    Port::try_from(u32::from(number)).unwrap()
}

#[test]
fn starts_lets_browsers_in_and_ends_without_a_trace() {
    let stage = Stage::new();
    let supervisor = stage.supervisor();
    let status = runs(&supervisor);
    assert!(status.alive && status.port.is_some() && status.message.is_none());
    let first = stage.processes();
    assert!(first.iter().all(|pid| is_there(*pid)));

    let (one, answer) = open(&supervisor);
    assert!(answer.contains("303"), "{answer}");
    let another = |_: &Status| {
        let (link, answer) = open(&supervisor);
        link != one && answer.contains("303")
    };
    wait_for(&supervisor, another);

    supervisor.restart();
    wait_for(&supervisor, |now| {
        now.state == State::Running && stage.processes() != first
    });
    nobody_is_left(&first);

    let second = stage.processes();
    supervisor.stop();
    let status = wait_for(&supervisor, state(State::Stopped));
    assert!(!status.alive && status.port.is_none());
    nobody_is_left(&second);
    assert!(!Config::load(&stage.data("")).run, "it stays off next time");

    // Open starts it by itself.
    assert!(open(&supervisor).1.contains("303"));
    let third = stage.processes();
    drop(supervisor);
    nobody_is_left(&third);
    assert!(Config::load(&stage.data("")).run, "it comes back next time");
}

#[test]
fn two_browsers_never_get_the_same_link() {
    let stage = Stage::new();
    let supervisor = stage.supervisor();
    runs(&supervisor);
    // A double click: the second browser waits until the first one is in.
    let (one, two) = (asks(&supervisor), asks(&supervisor));
    let first = until(20, || one.try_recv().ok()).unwrap();
    sleep(Duration::from_millis(500));
    assert!(two.try_recv().is_err(), "a link works only once");
    assert!(visit(&first).contains("303"));
    let second = until(20, || two.try_recv().ok()).unwrap();
    assert_ne!(first, second);
    // This browser never starts. The next one gets its link, because Hardwire prints no other before that is used.
    let three = asks(&supervisor);
    let third = until(20, || three.try_recv().ok()).unwrap();
    assert_eq!(third, second);
    assert!(visit(&second).contains("303"));
}

#[test]
fn never_interrupts_a_board_that_is_being_written() {
    let stage = Stage::new();
    fs::write(stage.bin("newest"), "v1.0.1").unwrap();
    stage.let_it_be("slow"); // as on a busy computer. No answer yet is not a yes.
    let supervisor = stage.supervisor();
    wait_for(&supervisor, can_update);
    let all = stage.processes();
    stage.let_it_be("flashing");
    supervisor.stop();
    wait_for(&supervisor, |now| now.message.as_deref() == Some(BUSY));
    supervisor.forget_message();
    wait_for(&supervisor, |now| now.message.is_none());
    stage.no_longer("slow");
    nothing_ends_it(&stage, &supervisor, BUSY);

    // At the end of a session nobody can be asked. Then it waits.
    let end = thread::spawn(move || drop(supervisor));
    sleep(Duration::from_secs(1));
    assert!(!end.is_finished() && all.iter().all(|pid| is_there(*pid)));
    stage.no_longer("flashing");
    end.join().unwrap();
    nobody_is_left(&all);
}

#[test]
fn without_a_clear_yes_it_runs_on() {
    let stage = Stage::new();
    fs::write(stage.bin("newest"), "v1.0.1").unwrap();
    let supervisor = stage.supervisor();
    wait_for(&supervisor, can_update);
    stage.let_it_be("odd");
    let why = format!("Hardwire didn't answer, {LEFT}");
    nothing_ends_it(&stage, &supervisor, &why);
    for status in ["302", "401", "403", "404", "500", "503"] {
        stage.press("odd", status);
        let why = format!("Hardwire answered with {status} in place of a yes, {LEFT}");
        nothing_ends_it(&stage, &supervisor, &why);
    }
    // 200 is not the only yes.
    let all = stage.processes();
    stage.press("odd", "204");
    supervisor.stop();
    wait_for(&supervisor, state(State::Stopped));
    nobody_is_left(&all);
}

#[test]
fn if_nobody_can_be_asked_it_runs_on_until_the_session_ends() {
    let stage = Stage::new();
    fs::write(stage.bin("newest"), "v1.0.1").unwrap();
    stage.let_it_be("closed");
    let supervisor = stage.supervisor();
    supervisor.check();
    wait_for(&supervisor, |now| {
        can_update(now) && stage.data("knocked").exists()
    });
    let why = "Hardwire is still starting and can't be asked yet, so it was left running. Try again in a few seconds.";
    nothing_ends_it(&stage, &supervisor, why);
    let all = stage.processes();
    let start = Instant::now();
    drop(supervisor);
    assert!(
        start.elapsed() < LONGEST_FLASH,
        "only a flash is worth a wait"
    );
    nobody_is_left(&all);
}

#[test]
fn a_yes_from_somebody_else_on_its_old_port_does_not_count() {
    let stage = Stage::new();
    let supervisor = stage.supervisor();
    let old = runs(&supervisor).port.unwrap();
    // It starts itself again on another port, and doesn't let the tray in there yet.
    stage.let_it_be("closed");
    stage.press("itself", &free_port().to_string());
    wait_for(&supervisor, |_| stage.data("knocked").exists());
    let all = stage.processes();
    let other = TcpListener::bind(("127.0.0.1", old)).unwrap();
    thread::spawn(move || {
        for mut visitor in other.incoming().flatten() {
            let _ = visitor.read(&mut [0; 999]);
            let _ = visitor.write_all(b"HTTP/1.1 200 OK\r\n\r\n");
        }
    });
    supervisor.stop();
    let status = wait_for(&supervisor, |now| now.message.is_some());
    assert!(status.alive && all.iter().all(|pid| is_there(*pid)));
}

#[test]
fn if_it_never_answers_only_the_end_of_the_session_ends_it() {
    let stage = Stage::new();
    let supervisor = stage.supervisor();
    runs(&supervisor);
    let all = stage.processes();
    stage.let_it_be("hangs");
    supervisor.stop();
    let status = wait_for(&supervisor, |now| now.message.is_some());
    let why = format!("Hardwire didn't answer, {LEFT}");
    assert_eq!((status.alive, status.message), (true, Some(why)));
    assert!(all.iter().all(|pid| is_there(*pid)));
    drop(supervisor);
    nobody_is_left(&all);
}

#[test]
fn a_stop_that_it_was_too_busy_for_does_not_end_it_later() {
    let stage = Stage::new();
    let supervisor = stage.supervisor();
    runs(&supervisor);
    let all = stage.processes();
    unsafe { libc::kill(all[0], libc::SIGSTOP) };
    supervisor.stop();
    let status = wait_for(&supervisor, |now| now.message.is_some());
    assert!(status.alive);
    unsafe { libc::kill(all[0], libc::SIGCONT) };
    sleep(Duration::from_secs(1)); // enough for all that has come in meanwhile
    runs(&supervisor);
    assert!(all.iter().all(|pid| is_there(*pid)));
    assert_eq!(stage.processes(), all);
}

#[test]
fn the_end_of_the_session_waits_for_a_flash_but_not_for_ever() {
    let stage = Stage::new();
    let supervisor = stage.supervisor();
    runs(&supervisor);
    let all = stage.processes();
    stage.let_it_be("flashing");
    let end = thread::spawn(move || drop(supervisor));
    sleep(Duration::from_secs(1));
    stage.let_it_be("odd"); // It has said that it writes. That its next answers get lost doesn't change that.
    sleep(Duration::from_secs(1));
    assert!(!end.is_finished() && all.iter().all(|pid| is_there(*pid)));
    end.join().unwrap();
    nobody_is_left(&all);
}

#[test]
fn if_it_is_gone_nobody_has_to_say_yes() {
    let stage = Stage::new();
    let mut server = Server::start(&stage.programs(), &stage.data(""), Port::default()).unwrap();
    until(20, || server.answers()).unwrap();
    let all = stage.processes();
    unsafe { libc::kill(all[0], libc::SIGKILL) };
    until(5, || server.may_end().ok()).unwrap();
    nobody_is_left(&all);
}

#[test]
fn ends_a_server_that_does_not_listen_and_what_it_has_started() {
    let stage = Stage::new();
    stage.let_it_be("deaf");
    let supervisor = stage.supervisor();
    runs(&supervisor);
    let all = stage.processes();
    let (tell, told) = channel();
    supervisor.end(move || tell.send(()).unwrap());
    until(20, || told.try_recv().ok()).unwrap();
    nobody_is_left(&all);
    assert_eq!(supervisor.status().state, State::Stopped);
}

#[test]
fn says_why_hardwire_has_ended() {
    let stage = Stage::new();
    let supervisor = stage.supervisor();
    runs(&supervisor);

    let other = stage.supervisor();
    let words = failed(&other);
    assert!(words.starts_with("Hardwire is already running"), "{words}");
    drop(other);

    let all = stage.processes();
    stage.let_it_be("crash");
    assert_eq!(failed(&supervisor), "OSError: No space left on device");
    nobody_is_left(&all);

    stage.no_longer("crash");
    supervisor.start();
    assert_eq!(runs(&supervisor).message, None);

    stage.let_it_be("stop");
    let status = wait_for(&supervisor, |now| !now.alive);
    assert_eq!((status.state, status.message), (State::Stopped, None));
}

#[test]
fn notices_silence_and_when_it_is_over() {
    let stage = Stage::new();
    let supervisor = stage.supervisor();
    runs(&supervisor);
    let all = stage.processes();
    stage.let_it_be("mute");
    let status = wait_for(&supervisor, state(State::Error));
    assert_eq!((status.alive, status.message), (true, None));
    assert!(is_there(all[0]), "nobody ends it without being asked");
    stage.no_longer("mute");
    runs(&supervisor);
}

#[test]
fn moves_to_another_port() {
    let stage = Stage::new();
    let supervisor = stage.supervisor();
    runs(&supervisor);
    let other = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let taken = other.local_addr().unwrap().port();
    supervisor.set_port(port(taken));
    let words = failed(&supervisor);
    assert!(
        words.starts_with(&format!("Can't use port {taken}")),
        "{words}"
    );

    let free = free_port();
    supervisor.set_port(port(free));
    wait_for(&supervisor, |now| now.port == Some(free));
    assert_eq!(Config::load(&stage.data("")).port, port(free));
}

#[test]
fn follows_what_is_pressed_in_the_page() {
    let stage = Stage::new();
    stage.let_it_be("quiet");
    let supervisor = stage.supervisor();
    runs(&supervisor);
    let first = free_port();
    supervisor.set_port(port(first));
    let status = wait_for(&supervisor, |now| now.port == Some(first));
    assert_eq!(status.chosen_port, port(first));

    stage.let_it_be("flashing");
    supervisor.stop();
    wait_for(&supervisor, |now| now.message.is_some());
    stage.no_longer("flashing");

    let old = stage.processes();
    let there = free_port();
    stage.press("again", &there.to_string());
    let status = wait_for(&supervisor, |now| {
        now.state == State::Running && now.port == Some(there)
    });
    assert_eq!(status.message, None, "that was about the last one");
    nobody_is_left(&old);
    wait_for(&supervisor, |now| now.chosen_port == port(there));
    assert_eq!(Config::load(&stage.data("")).port, port(there));

    // Each start asks for the version once. The third answer has to be there, or it could already be the next version.
    wait_for(&supervisor, |_| {
        stage.asked("hardwire").lines().count() == 3
    });

    // Hardwire 1.0 without the agreement: another version in the same process
    let same = stage.processes()[0];
    let there = free_port();
    fs::write(stage.bin("version"), "1.0.5\n").unwrap();
    stage.press("itself", &there.to_string());
    let status = wait_for(&supervisor, |now| {
        now.port == Some(there) && now.version.as_deref() == Some("1.0.5")
    });
    assert_eq!(status.chosen_port, port(there));
    assert_eq!(stage.processes()[0], same);
    assert!(open(&supervisor).1.contains("303"));
    let all = stage.processes();
    supervisor.stop();
    wait_for(&supervisor, state(State::Stopped));
    nobody_is_left(&all);

    supervisor.start();
    runs(&supervisor);
    fs::write(stage.bin("newest"), "v1.1.0").unwrap();
    stage.let_it_be("update");
    let status = wait_for(&supervisor, |now| {
        now.state == State::Running && now.version.as_deref() == Some("1.1.0")
    });
    assert_eq!((status.update, status.message), (Update::Installed, None));
}

#[test]
fn an_update_in_the_page_needs_no_network_and_survives_another_release() {
    let stage = Stage::new();
    let is_now = |version: &'static str| {
        move |now: &Status| now.state == State::Running && now.version.as_deref() == Some(version)
    };
    let has_tried = |version: &str| {
        let address = ADDRESS.replace("1.0.1", version);
        fs::write(
            stage.bin("uv.log"),
            format!("tool run --from {address} hardwire --version\n"),
        )
        .unwrap();
    };
    fs::write(stage.bin("newest"), "v1.0.1").unwrap();
    let supervisor = stage.supervisor();
    wait_for(&supervisor, can_update);
    has_tried("1.0.1");
    fs::remove_file(stage.bin("newest")).unwrap();
    stage.let_it_be("update");
    assert_eq!(wait_for(&supervisor, is_now("1.0.1")).message, None);

    // 1.0.3 comes out after Hardwire has tried 1.0.2, so uv has to try that first.
    has_tried("1.0.2");
    fs::write(stage.bin("newest"), "v1.0.3").unwrap();
    stage.let_it_be("update");
    assert_eq!(wait_for(&supervisor, is_now("1.0.3")).message, None);
}

/// Every file of the user, with what is in it.
fn kept(folder: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut all = BTreeMap::new();
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            all.extend(kept(&path));
        } else {
            all.insert(path.clone(), fs::read(path).unwrap());
        }
    }
    all
}

#[test]
fn updates_from_the_one_right_place_and_keeps_the_users_files() {
    let stage = Stage::new();
    fs::create_dir(stage.data("artifacts")).unwrap();
    fs::write(stage.data("artifacts/firmware.bin"), [0, 255, 7]).unwrap();
    fs::write(stage.data("keys.json"), "{}").unwrap();
    fs::write(stage.bin("newest"), "v1.0.1").unwrap();
    let before = kept(&stage.data(""));

    let supervisor = stage.supervisor();
    let ready = Update::Ready("1.0.1".into());
    let is_ready = |now: &Status| now.state == State::Running && now.update == ready;
    let status = wait_for(&supervisor, is_ready);
    assert_eq!(status.version.as_deref(), Some("1.0.0"));
    let old = stage.processes();

    // A version that can't be had or doesn't start interrupts nobody.
    fs::write(stage.bin("refuse"), "").unwrap();
    supervisor.update();
    let status = wait_for(&supervisor, |now| now.message.is_some() && is_ready(now));
    assert_eq!(
        status.message.unwrap(),
        "Version 1.0.1 can't be installed here, so nothing was changed: HTTP status client error (404 Not Found)"
    );
    assert_eq!(stage.processes(), old);

    // One that can't be put in its place leaves the old one, which starts again.
    fs::write(stage.bin("refuse"), "install").unwrap();
    supervisor.update();
    let status = wait_for(&supervisor, |now| {
        stage.processes() != old && now.message.is_some() && is_ready(now)
    });
    assert_eq!(
        status.message.unwrap(),
        "The update to 1.0.1 failed: HTTP status client error (404 Not Found)"
    );
    assert_eq!(status.version.as_deref(), Some("1.0.0"));
    nobody_is_left(&old);

    fs::remove_file(stage.bin("refuse")).unwrap();
    fs::remove_file(stage.bin("uv.log")).unwrap();
    supervisor.update();
    supervisor.update();
    let status = wait_for(&supervisor, |now| {
        now.state == State::Running && now.update == Update::Installed
    });
    assert_eq!(status.version.as_deref(), Some("1.0.1"));
    assert_eq!(status.message, None);
    assert_eq!(
        stage.asked("uv"),
        format!(
            "tool run --from {ADDRESS} hardwire --version\n\
             tool install --offline --reinstall --force {ADDRESS}\n"
        ),
        "once, although it was asked twice"
    );

    drop(supervisor);
    let after = kept(&stage.data(""));
    for (file, bytes) in before {
        assert_eq!(after.get(&file), Some(&bytes), "{}", file.display());
    }
}

#[test]
fn installs_hardwire_where_there_is_none() {
    let stage = Stage::new();
    fs::rename(stage.bin("hardwire"), stage.bin("hardwire.away")).unwrap();
    fs::write(stage.bin("newest"), "v1.0.1").unwrap();
    let supervisor = stage.supervisor();
    let status = wait_for(&supervisor, can_update);
    assert_eq!((status.state, status.version), (State::Error, None));
    assert_eq!(
        status.message.as_deref(),
        Some("Hardwire isn't installed on this computer.")
    );
    supervisor.forget_message();
    supervisor.check();
    let status = wait_for(&supervisor, |now| {
        stage.asked("curl").lines().count() == 2 && can_update(now)
    });
    assert!(status.message.is_some(), "it still says why");
    supervisor.update();
    assert_eq!(runs(&supervisor).version.as_deref(), Some("1.0.1"));
}

#[test]
fn installs_uv_and_hardwire_on_a_new_computer() {
    for fetches in ["curl", "wget"] {
        let stage = Stage::new_computer(fetches);
        let (away, uv) = (stage.bin("uv.away"), stage.bin("uv"));
        let installer = format!("mv '{}' '{}'\n", away.display(), uv.display());
        fs::write(stage.bin("uv.sh"), installer).unwrap();
        let supervisor = stage.supervisor();
        let status = wait_for(&supervisor, can_update);
        assert_eq!((status.state, status.version), (State::Error, None));
        supervisor.update();
        let status = runs(&supervisor);
        assert_eq!(status.version.as_deref(), Some("1.0.1"));
        assert_eq!((status.update, status.message), (Update::Installed, None));
        assert_eq!(
            stage.asked(fetches),
            "https://api.github.com/repos/Keven-Crick/hardwire/releases/latest\nhttps://astral.sh/uv/install.sh\n"
        );
        assert_eq!(stage.asked("uv").lines().count(), 2, "tried out, installed");
        assert!(!stage.data("uv-install.sh").exists());
    }
}

#[test]
fn without_uv_nothing_is_installed() {
    let stage = Stage::new_computer("curl");
    let supervisor = stage.supervisor();
    wait_for(&supervisor, can_update);
    let fails = |why: &str| {
        let why = format!(
            "Version 1.0.1 can't be installed here, so nothing was changed: uv couldn't be installed. {why}"
        );
        supervisor.update();
        let status = wait_for(&supervisor, |now| {
            now.message.as_ref() == Some(&why) && can_update(now)
        });
        assert_eq!((status.state, status.alive), (State::Error, false));
        for name in ["bin/uv", "bin/uv.log", "bin/hardwire", "data/uv-install.sh"] {
            assert!(!stage.folder.path().join(name).exists(), "{name}");
        }
    };
    fails("curl: (6) Could not resolve host");

    // Half of the installer has arrived. Not even that half may run.
    let trace = stage.bin("trace");
    let installer = |script: &str| fs::write(stage.bin("uv.sh"), script).unwrap();
    installer(&format!(": > '{}'\n", trace.display()));
    fs::write(stage.bin("breaks"), "").unwrap();
    fails("curl: (18) transfer closed with 99 bytes remaining to read");
    assert!(!trace.exists());
    fs::remove_file(stage.bin("breaks")).unwrap();

    // It fails, or it only says that all is well.
    installer("echo 'ERROR: this platform has no uv'\nexit 1\n");
    fails("ERROR: this platform has no uv");
    installer("echo \"everything's installed!\"\n");
    fails("Its installer has ended well, but there is no uv.");
}

#[test]
fn a_check_is_silent_unless_somebody_asked() {
    let stage = Stage::new();
    let supervisor = stage.supervisor();
    runs(&supervisor);
    // The start asks for the version, and then the end of the check. A link comes only after that.
    wait_for(&supervisor, |_| {
        stage.asked("hardwire").lines().count() == 2
    });
    open(&supervisor);
    assert_eq!(stage.asked("curl").lines().count(), 1);
    let status = supervisor.status();
    assert_eq!((status.update, status.message), (Update::Unknown, None));

    let no_network = "curl: (6) Could not resolve host".to_owned();
    let no_version = "GitHub's answer names no version.".to_owned();
    for (newest, update) in [
        (None, Update::Failed(no_network)),
        (Some("v1.0.1/../../evil"), Update::Failed(no_version)),
        (Some("v0.9.0"), Update::Installed),
        (Some("v1.0.0"), Update::Installed),
        (Some("v1.1.0"), Update::Ready("1.1.0".into())),
    ] {
        if let Some(newest) = newest {
            fs::write(stage.bin("newest"), newest).unwrap();
        }
        supervisor.check();
        let status = wait_for(&supervisor, |now| now.update == update);
        assert_eq!((status.state, status.message), (State::Running, None));
    }
}

#[test]
fn asks_nobody_if_the_user_has_turned_that_off_in_hardwire() {
    let stage = Stage::new();
    stage.let_it_be("quiet");
    let supervisor = stage.supervisor();
    runs(&supervisor);
    sleep(Duration::from_millis(500));
    assert_eq!(stage.asked("curl"), "");
    supervisor.check();
    wait_for(&supervisor, |now| matches!(now.update, Update::Failed(_)));
    assert_eq!(stage.asked("curl").lines().count(), 1, "only by hand");
}
