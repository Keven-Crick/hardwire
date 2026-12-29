//! What the tray remembers until its next start: `tray.json`, beside Hardwire's own files.

use std::{
    env, fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

const FILE: &str = "tray.json";

/// Where Hardwire keeps its files, by the same rule as Hardwire itself.
pub fn data_folder() -> Option<PathBuf> {
    let chosen = env::var_os("HARDWIRE_HOME").filter(|folder| !folder.is_empty());
    chosen
        .map(PathBuf::from)
        .or_else(|| Some(env::home_dir()?.join(".hardwire")))
}

/// The port that the user wants. 0 leaves it to Hardwire, which takes 8765, or a free one if that is in use.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(try_from = "u32", into = "u32")]
pub struct Port(u16);

impl Port {
    /// None: Hardwire chooses.
    pub fn number(self) -> Option<u16> {
        (self.0 != 0).then_some(self.0)
    }
}

impl TryFrom<u32> for Port {
    type Error = &'static str;

    fn try_from(number: u32) -> Result<Self, Self::Error> {
        match u16::try_from(number) {
            Ok(number @ (0 | 1024..)) => Ok(Self(number)),
            _ => Err("Use a port from 1024 to 65535, or leave it empty."),
        }
    }
}

impl From<Port> for u32 {
    fn from(port: Port) -> Self {
        port.0.into()
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub(crate) struct Config {
    pub port: Port,
    /// Whether the server should run. Start and Stop set it, and the next start of the tray goes by it.
    pub run: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            port: Port::default(),
            run: true,
        }
    }
}

impl Config {
    /// A file that is missing or damaged counts as a first start.
    pub fn load(folder: &Path) -> Self {
        let text = fs::read(folder.join(FILE)).unwrap_or_default();
        serde_json::from_slice(&text).unwrap_or_default()
    }

    /// The new file takes the place of the old one only when it is complete.
    pub fn save(self, folder: &Path) -> io::Result<()> {
        let new = folder.join("tray.json.new");
        fs::write(&new, serde_json::to_vec_pretty(&self)?)?;
        fs::rename(new, folder.join(FILE))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_ports_that_a_user_may_open() {
        for good in [0, 1024, 8765, 65535] {
            assert_eq!(Port::try_from(good).map(u32::from), Ok(good));
        }
        for bad in [1, 80, 1023, 65536, u32::MAX] {
            assert!(Port::try_from(bad).is_err(), "{bad}");
        }
        assert_eq!(Port::default().number(), None);
    }

    #[test]
    fn comes_back_after_a_restart_and_survives_a_damaged_file() {
        let folder = tempfile::tempdir().unwrap();
        assert_eq!(Config::load(folder.path()), Config::default());
        let mine = Config {
            port: Port(9000),
            run: false,
        };
        mine.save(folder.path()).unwrap();
        assert_eq!(Config::load(folder.path()), mine);
        for damaged in [
            "{\"port\": 90",
            "{\"port\": 80}",
            "{\"port\": -1}",
            "[]",
            "",
        ] {
            fs::write(folder.path().join(FILE), damaged).unwrap();
            assert_eq!(Config::load(folder.path()), Config::default(), "{damaged}");
        }
    }
}
