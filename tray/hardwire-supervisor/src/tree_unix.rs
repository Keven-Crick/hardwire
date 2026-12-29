//! A program and everything it starts, on macOS and Linux.

use std::{
    io, mem,
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::Path,
    process::{Child, Command},
};

use libc::pid_t;

pub fn may_start(file: &Path) -> bool {
    file.metadata()
        .is_ok_and(|about| about.is_file() && about.permissions().mode() & 0o111 != 0)
}

/// Gives the program a session of its own. It can then be ended as a group, and a shell in it has no terminal to wait for.
pub fn prepare(command: &mut Command) {
    let own_session = || {
        // SAFETY: only system calls, which is all that is allowed between fork and exec.
        unsafe {
            if libc::setsid() == -1 {
                return Err(io::Error::last_os_error());
            }
            // If the tray crashes, Linux asks the program to end. macOS has nothing like it.
            #[cfg(target_os = "linux")]
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) == -1 {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(())
    };
    // SAFETY: see above.
    unsafe { command.pre_exec(own_session) };
}

/// The number of the program, which is also the number of its group.
pub struct Tree(pid_t);

impl Tree {
    pub fn of(child: &mut Child) -> io::Result<Self> {
        Ok(Self(child.id() as pid_t))
    }

    /// Only looks, and leaves the program to be waited for. Until then its number can't go to another program, so no signal
    /// of ours can hit a stranger.
    pub fn is_over(&self, _: &mut Child) -> bool {
        // SAFETY: waitid only writes into info, and all zeros are a valid siginfo_t.
        unsafe {
            let mut info: libc::siginfo_t = mem::zeroed();
            let look = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
            libc::waitid(libc::P_PID, self.0 as libc::id_t, &mut info, look) == 0
                && info.si_pid() == self.0
        }
    }

    /// -> whether it can hear that
    pub fn ask_to_end(&self) -> bool {
        signal(-self.0, libc::SIGTERM);
        true
    }

    /// The group alone is not enough: Hardwire starts its agents in sessions of their own.
    pub fn kill(&self) {
        let below = below(self.0);
        signal(-self.0, libc::SIGKILL);
        for program in below {
            signal(program, libc::SIGKILL);
        }
    }
}

fn signal(program: pid_t, signal: i32) {
    // SAFETY: a plain system call. It fails if nobody is left, which is what we want.
    unsafe { libc::kill(program, signal) };
}

/// All programs that this one has started, and those that they have started.
fn below(first: pid_t) -> Vec<pid_t> {
    let list = Command::new("ps")
        .args(["-A", "-o", "pid=", "-o", "ppid="])
        .output();
    let list = list.map(|ps| ps.stdout).unwrap_or_default();
    let pairs: Vec<(pid_t, pid_t)> = String::from_utf8_lossy(&list)
        .lines()
        .filter_map(|line| {
            let (program, parent) = line.trim().split_once(char::is_whitespace)?;
            Some((program.parse().ok()?, parent.trim().parse().ok()?))
        })
        .collect();
    let mut all = vec![first];
    let mut next = 0;
    while let Some(&parent) = all.get(next) {
        all.extend(
            pairs
                .iter()
                .filter(|pair| pair.1 == parent)
                .map(|pair| pair.0),
        );
        next += 1;
    }
    all.split_off(1)
}
