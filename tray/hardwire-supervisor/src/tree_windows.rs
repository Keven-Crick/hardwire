//! A program and everything it starts, on Windows: a job object.

use std::{
    io,
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::Path,
    process::{Child, Command},
    ptr::null,
};

use windows_sys::Win32::System::{
    JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject,
    },
    Threading::CREATE_NO_WINDOW,
};

pub fn may_start(file: &Path) -> bool {
    file.is_file()
}

/// Without this, every console program would open a black window.
pub fn prepare(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW);
}

/// Windows ends everything in the job when this handle is closed, also if the tray crashes.
pub struct Tree(OwnedHandle);

impl Tree {
    pub fn of(child: &mut Child) -> io::Result<Self> {
        let tree = Self::around(child);
        if tree.is_err() {
            let _ = child.kill();
        }
        tree
    }

    fn around(child: &Child) -> io::Result<Self> {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the new handle has no other owner, and limits is what this class of information asks for.
        unsafe {
            let job = CreateJobObjectW(null(), null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = OwnedHandle::from_raw_handle(job);
            let set = SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            );
            if set == 0 || AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(job))
        }
    }

    pub fn is_over(&self, child: &mut Child) -> bool {
        matches!(child.try_wait(), Ok(Some(_)))
    }

    /// Windows can ask only a window or a console to close, and Hardwire has neither here. The page can ask it.
    pub fn ask_to_end(&self) -> bool {
        false
    }

    pub fn kill(&self) {
        // SAFETY: the handle is ours and open.
        unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
    }
}
