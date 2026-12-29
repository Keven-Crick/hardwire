//! Other programs: where they are, and how to end one together with everything that it has started.

use std::{
    env,
    ffi::{OsStr, OsString},
    io,
    path::{Path, PathBuf},
    process::{Child, ChildStdout, Command, ExitStatus, Stdio},
    thread,
    time::{Duration, Instant},
};

#[cfg_attr(unix, path = "tree_unix.rs")]
#[cfg_attr(windows, path = "tree_windows.rs")]
mod tree;

/// How long a program may take to end by itself. Hardwire gives its agents 3 seconds, and ends many at the same time.
const PATIENCE: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 10 });

/// The folder of the AppImage that this program is in. None: it isn't in one, even if one has started it.
fn appimage() -> Option<PathBuf> {
    let folder = PathBuf::from(env::var_os("APPDIR")?);
    let me = env::current_exe().ok()?;
    me.starts_with(&folder).then_some(folder)
}

/// Lets a command start as if the user had started it: in the home folder, and with the user's variables.
///
/// An AppImage tells its program in variables where its own libraries are, and even where its Python is. To others that does harm:
/// Hardwire wouldn't start, and a browser would load the wrong libraries.
pub fn as_the_user(command: &mut Command) {
    if let Some(home) = env::home_dir() {
        command.current_dir(home);
    }
    let Some(folder) = appimage() else {
        return;
    };
    for (name, value) in env::vars_os() {
        match without(&value, &folder) {
            Some(rest) if rest.is_empty() => command.env_remove(name),
            Some(rest) => command.env(name, rest),
            None => continue,
        };
    }
    // These it sets without naming its folder.
    for name in [
        "APPIMAGE",
        "ARGV0",
        "GTK_THEME",
        "OWD",
        "PYTHONDONTWRITEBYTECODE",
    ] {
        command.env_remove(name);
    }
}

/// The other places in a list such as PATH. None: this folder isn't in it.
fn without(list: &OsStr, folder: &Path) -> Option<OsString> {
    let is_other = |place: &PathBuf| !place.starts_with(folder);
    let places: Vec<_> = env::split_paths(list).collect();
    let others = places.iter().filter(|place| is_other(place));
    if others.clone().count() == places.len() {
        return None;
    }
    env::join_paths(others.filter(|place| !place.as_os_str().is_empty())).ok()
}

/// Where uv puts itself and what it installs, by its own rule. An empty variable counts as none.
fn place_of_uv(
    variable: impl Fn(&str) -> Option<OsString>,
    home: Option<PathBuf>,
) -> Option<PathBuf> {
    let folder = |name| {
        variable(name)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
    };
    folder("XDG_BIN_HOME")
        .or_else(|| Some(folder("XDG_DATA_HOME")?.join("..").join("bin")))
        .or_else(|| Some(home?.join(".local").join("bin")))
}

/// Finds programs where the user's terminal finds them, and where uv puts itself and what it installs.
#[derive(Clone, Debug)]
pub struct Programs {
    path: OsString,
}

impl Programs {
    pub fn of_the_user() -> Self {
        let mut ours = env::var_os("PATH").unwrap_or_default();
        if let Some(rest) = appimage().and_then(|folder| without(&ours, &folder)) {
            ours = rest;
        }
        let terminal = path_in_terminal(env::var_os("SHELL")).unwrap_or_default();
        let places = env::split_paths(&terminal)
            .chain(env::split_paths(&ours))
            .chain(place_of_uv(|name| env::var_os(name), env::home_dir()));
        Self::on(env::join_paths(places).unwrap_or(ours))
    }

    pub fn on(path: OsString) -> Self {
        Self { path }
    }

    pub(crate) fn find(&self, name: &str) -> Option<PathBuf> {
        env::split_paths(&self.path)
            .filter(|place| place.is_absolute())
            .map(|place| place.join(name).with_extension(env::consts::EXE_EXTENSION))
            .find(|file| tree::may_start(file))
    }

    /// Never through a shell. The program finds others in the same places.
    pub(crate) fn command(&self, name: &str) -> Option<Command> {
        let mut command = Command::new(self.find(name)?);
        as_the_user(&mut command);
        command.env("PATH", &self.path).stdin(Stdio::null());
        tree::prepare(&mut command);
        Some(command)
    }

    /// What a program prints, or why it failed.
    pub(crate) fn ask(
        &self,
        name: &str,
        arguments: impl IntoIterator<Item = impl AsRef<OsStr>>,
    ) -> Result<String, String> {
        let mut command = self
            .command(name)
            .ok_or_else(|| format!("{name} isn't installed."))?;
        let answer = command
            .args(arguments)
            .output()
            .map_err(|e| format!("{name} didn't start: {e}"))?;
        if answer.status.success() {
            Ok(String::from_utf8_lossy(&answer.stdout).into_owned())
        } else {
            // PowerShell says on stdout what went wrong.
            Err(last_words(&answer.stderr)
                .or_else(|| last_words(&answer.stdout))
                .unwrap_or_else(|| format!("{name} ended with {}.", answer.status)))
        }
    }
}

/// The last line that says something: the exception of a Python program, or the first cause in a report of uv, without what uv puts in
/// front of it and below it.
pub(crate) fn last_words(said: &[u8]) -> Option<String> {
    let said = String::from_utf8_lossy(said);
    let line = said
        .lines()
        .map(|line| line.trim_matches(|c: char| c.is_whitespace() || "×│├╰─▶".contains(c)))
        .rfind(|line| !line.is_empty() && !line.starts_with("hint: "))?;
    let line = line.strip_prefix("Caused by: ").unwrap_or(line);
    Some(line.strip_prefix("error: ").unwrap_or(line).to_owned())
}

/// A running program and everything that it has started. All of it ends when this is dropped.
pub(crate) struct Program {
    child: Child,
    tree: tree::Tree,
    end: Option<ExitStatus>,
}

impl Program {
    /// Call this in a thread that lives at least as long as the program: Linux ends it with the thread that started it.
    pub fn start(mut command: Command) -> io::Result<Self> {
        let mut child = command.spawn()?;
        Ok(Self {
            tree: tree::Tree::of(&mut child)?,
            child,
            end: None,
        })
    }

    pub fn output(&mut self) -> Option<ChildStdout> {
        self.child.stdout.take()
    }

    /// How it ended. None: it still runs.
    pub fn ended(&mut self) -> Option<ExitStatus> {
        if self.end.is_none() && self.tree.is_over(&mut self.child) {
            self.finish();
        }
        self.end
    }

    /// Asks it to end, so that it can tidy up. What is left after some time is killed. asked: it knows already that it shall end.
    pub fn stop(&mut self, asked: bool) {
        let asked = self.end.is_none() && self.tree.ask_to_end() || asked;
        self.stop_within(if asked { PATIENCE } else { Duration::ZERO });
    }

    fn stop_within(&mut self, patience: Duration) {
        let deadline = Instant::now() + patience;
        while self.ended().is_none() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        if self.end.is_none() {
            self.finish();
        }
    }

    fn finish(&mut self) {
        self.tree.kill();
        self.end = Some(self.child.wait().expect("it is our own child"));
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        self.stop(false);
    }
}

/// macOS gives a program from the Dock or the login items a much shorter PATH than the terminal has. Hardwire would find
/// neither Node.js nor arduino-cli there, nor most agents.
#[cfg(unix)]
fn path_in_terminal(shell: Option<OsString>) -> Option<OsString> {
    use std::{io::BufRead, io::BufReader, sync::mpsc};

    const MARK: &str = "hardwire-path";
    /// Right after the login everything starts at once, and some shells have a lot to do before they are ready.
    const LONGEST: Duration = Duration::from_secs(if cfg!(test) { 3 } else { 10 });
    let shell = shell?;
    // csh and tcsh take -l only alone. They read their files without it, too.
    let is_csh = shell.to_string_lossy().ends_with("csh");
    let mut command = Command::new(shell);
    as_the_user(&mut command);
    command
        .arg(if is_csh { "-ic" } else { "-ilc" })
        // Without quotes and variables, because fish and csh have other rules for them than sh.
        .arg(format!("echo {MARK}; printenv PATH"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    tree::prepare(&mut command);
    let mut shell = Program::start(command).ok()?;
    let output = BufReader::new(shell.output()?);
    let (tell, told) = mpsc::channel();
    // Read in a thread: something that the shell has started may keep the pipe open for ever.
    thread::spawn(move || {
        let lines = output.lines().map_while(Result::ok);
        let mut rest = lines.skip_while(|line| !line.ends_with(MARK));
        let _ = tell.send(rest.nth(1).map(OsString::from));
    });
    let path = told.recv_timeout(LONGEST).ok().flatten();
    shell.stop_within(Duration::ZERO);
    path
}

#[cfg(windows)]
fn path_in_terminal(_: Option<OsString>) -> Option<OsString> {
    None
}

/// Puts programs for a test in their place. Not with fs::write or fs::copy: a program that another test starts in that moment holds the
/// file open for a while, and Linux runs no file that is open for writing. A copy of this project can also have lost that they may be
/// started.
#[cfg(all(test, unix))]
pub(crate) fn install(programs: &[PathBuf], to: &Path) {
    let mut install = Command::new("install");
    let end = install.args(["-m", "755"]).args(programs).arg(to).status();
    assert!(end.unwrap().success());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn takes_the_folder_of_an_appimage_out_of_a_list() {
        let without = |list: &str| without(OsStr::new(list), Path::new("/tmp/.mount_x"));
        assert_eq!(without("/usr/bin:/bin"), None);
        assert_eq!(without("en_US.UTF-8"), None);
        assert_eq!(without("/tmp/.mount_xyz/bin"), None);
        assert_eq!(without("/tmp/.mount_x/usr/"), Some("".into()));
        assert_eq!(
            without("/tmp/.mount_x/usr/bin/:/tmp/.mount_x//bin:/usr/bin::/bin"),
            Some("/usr/bin:/bin".into())
        );
    }

    #[test]
    fn looks_for_uv_where_its_installer_puts_it() {
        let place = |bin: &str, data: &str| {
            let variable = |name: &str| match name {
                "XDG_BIN_HOME" => Some(bin.into()),
                "XDG_DATA_HOME" => Some(data.into()),
                _ => None,
            };
            place_of_uv(variable, Some("/home/me".into())).unwrap()
        };
        assert_eq!(place("/my/bin", "/my/data"), Path::new("/my/bin"));
        assert_eq!(place("", "/my/data"), Path::new("/my/data/../bin"));
        assert_eq!(place("", ""), Path::new("/home/me/.local/bin"));
    }

    #[test]
    fn last_words_are_the_cause() {
        let uv = b"error: Failed to fetch: `https://x`\n  Caused by: HTTP status client error (404 Not Found) for url (https://x)\n";
        assert_eq!(
            last_words(uv).as_deref(),
            Some("HTTP status client error (404 Not Found) for url (https://x)")
        );
        assert_eq!(
            last_words(b"error: No space left\n\n").as_deref(),
            Some("No space left")
        );
        let uv = "  × Failed to resolve `--with` requirement\n  ╰─▶ The build backend returned an error\n\nhint: This usually indicates a problem.\n";
        assert_eq!(
            last_words(uv.as_bytes()).as_deref(),
            Some("The build backend returned an error")
        );
        assert_eq!(last_words(b" \n"), None);
    }

    #[test]
    #[cfg(unix)]
    fn finds_only_programs_and_only_in_whole_paths() {
        let programs = Programs::on("relative:.::/etc:/usr/bin:/bin".into());
        assert_eq!(programs.find("hosts"), None);
        assert!(programs.find("sh").is_some_and(|sh| sh.is_absolute()));
    }

    #[test]
    #[cfg(unix)]
    fn learns_the_path_from_a_shell_that_talks_and_gives_up_on_one_that_hangs() {
        use std::fs;

        let folder = tempfile::tempdir().unwrap();
        let shell = |name: &str, start: &str| {
            let (text, file) = (folder.path().join("text"), folder.path().join(name));
            let script =
                format!("#!/bin/sh\n{start}\nPATH=/my/tools:$PATH\neval \"$2\"\necho bye\n");
            fs::write(&text, script).unwrap();
            install(&[text], &file);
            Some(file.into_os_string())
        };
        let path = path_in_terminal(shell("talks", "echo Welcome back; sleep 60 &")).unwrap();
        assert_eq!(
            env::split_paths(&path).next(),
            Some(PathBuf::from("/my/tools"))
        );
        let login = "case $1 in *l*) echo 'Unknown option: -l' >&2; exit 1 ;; esac";
        let path = path_in_terminal(shell("tcsh", login)).unwrap();
        assert_eq!(
            env::split_paths(&path).next(),
            Some(PathBuf::from("/my/tools"))
        );
        assert_eq!(path_in_terminal(shell("hangs", "sleep 60")), None);
        assert_eq!(path_in_terminal(None), None);
        assert!(path_in_terminal(Some("/bin/sh".into())).is_some());
    }
}
