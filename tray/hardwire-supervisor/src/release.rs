//! Which version is the newest, where it comes from, and how it is installed. Only a tag comes from the network, never an address.

use std::{ffi::OsStr, fs, path::Path};

use regex_lite::Regex;
use serde::Deserialize;

use crate::{programs::Programs, server::Log};

const NEWEST: &str = "https://api.github.com/repos/Keven-Crick/hardwire/releases/latest";
/// Astral's installer for uv, and what runs it, as in Hardwire's install.sh and install.ps1. It takes no administrator: uv goes into
/// ~/.local/bin.
#[cfg(unix)]
const UV: (&str, &str, &[&str]) = ("https://astral.sh/uv/install.sh", "sh", &[]);
#[cfg(windows)]
const UV: (&str, &str, &[&str]) = (
    "https://astral.sh/uv/install.ps1",
    "powershell",
    &["-NoProfile", "-ExecutionPolicy", "ByPass", "-File"],
);

/// The tag of a release, such as v1.0.1. It goes into the address that uv installs from, so nothing but a version gets through.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Tag {
    text: String,
    /// 1.0.1-rc1 and 1.0.1.rc2 come before 1.0.1, and 1.0.1.post1 after it.
    order: ([u64; 3], i8, String, u64),
}

impl Tag {
    pub fn parse(text: &str) -> Option<Self> {
        let form = r"^v(\d+)\.(\d+)\.(\d+)(?:[-.]([A-Za-z]+)\.?(\d*))?$";
        let parts = Regex::new(form).unwrap().captures(text)?;
        let part = |i: usize| parts.get(i).map_or("", |part| part.as_str());
        let number = |i: usize| part(i).parse().ok();
        let word = part(4).to_lowercase();
        let side = match word.as_str() {
            "" => 0,
            "post" => 1,
            _ => -1,
        };
        let count = if part(5).is_empty() { 0 } else { number(5)? };
        Some(Self {
            order: ([number(1)?, number(2)?, number(3)?], side, word, count),
            text: text.to_owned(),
        })
    }

    /// Without the v, as `hardwire --version` prints it.
    pub fn version(&self) -> &str {
        &self.text[1..]
    }

    pub fn is_newer_than(&self, other: &Self) -> bool {
        self.order > other.order
    }

    /// What uv installs.
    pub fn source(&self) -> String {
        format!(
            "https://github.com/Keven-Crick/hardwire/archive/refs/tags/{}.tar.gz",
            self.text
        )
    }
}

/// Asks GitHub for the newest release.
pub(crate) fn newest(programs: &Programs) -> Result<Tag, String> {
    let answer = fetch(programs, NEWEST)?;
    named_in(&answer).ok_or_else(|| "GitHub's answer names no version.".into())
}

/// What is at an address, if all of it arrives. macOS and Windows bring curl along. A new Ubuntu has only wget, which can't be told that
/// https has to stay https, but it asks nobody except GitHub and Astral.
fn fetch(programs: &Programs, address: &str) -> Result<String, String> {
    let has = |name| programs.find(name).is_some();
    // -q and --no-config: a file of the user could change what they print.
    let (name, options) = if has("wget") && !has("curl") {
        (
            "wget",
            "--no-config --no-verbose --timeout=8 --tries=1 --user-agent=hardwire-tray --output-document=-",
        )
    } else {
        (
            "curl",
            "-q --fail --silent --show-error --location --proto =https --max-time 8 --max-filesize 1000000 --user-agent hardwire-tray",
        )
    };
    programs.ask(name, options.split(' ').chain([address]))
}

fn named_in(answer: &str) -> Option<Tag> {
    #[derive(Deserialize)]
    struct Release {
        tag_name: String,
    }
    let release: Release = serde_json::from_str(answer).ok()?;
    Tag::parse(&release.tag_name)
}

/// Has uv build this version and start it once, beside the one that runs. If there is no uv yet, that comes first.
pub(crate) fn try_out(programs: &Programs, version: &Tag, folder: &Path) -> Result<(), String> {
    if programs.find("uv").is_none() {
        get_uv(programs, folder).map_err(|why| format!("uv couldn't be installed. {why}"))?;
    }
    let source = version.source();
    let said = uv(
        programs,
        &Log::of(folder),
        &["tool", "run", "--from", &source, "hardwire", "--version"],
    )?;
    if said.trim() == version.version() {
        Ok(())
    } else {
        Err(format!("it calls itself {:?}", said.trim()))
    }
}

/// `curl | sh` would also run half a script, if the connection breaks. This runs all of it or nothing.
fn get_uv(programs: &Programs, folder: &Path) -> Result<(), String> {
    let (address, shell, options) = UV;
    let script = fetch(programs, address)?;
    let file = folder.join(address.replace("https://astral.sh/uv/", "uv-"));
    fs::write(&file, script).map_err(|e| format!("{} can't be written: {e}", file.display()))?;
    let options = options.iter().map(OsStr::new);
    let done = programs.ask(shell, options.chain([file.as_os_str()]));
    let _ = fs::remove_file(&file);
    done?;
    let place = programs.find("uv");
    place
        .map(drop)
        .ok_or_else(|| "Its installer has ended well, but there is no uv.".into())
}

/// Puts it in the place of the old one. Since try_out, uv has all that it needs, so this takes no network and hardly any time. Only if Hardwire's
/// page has tried out another version, because this one has come out since, uv doesn't have it yet. The data folder is none of its business.
pub(crate) fn install(programs: &Programs, version: &Tag, folder: &Path) -> Result<(), String> {
    let how = ["tool", "install", "--offline", "--reinstall", "--force"];
    let source = version.source();
    let arguments = [&how[..], &[&source]].concat();
    let put = || uv(programs, &Log::of(folder), &arguments).map(drop);
    put().or_else(|_| try_out(programs, version, folder).and_then(|()| put()))
}

fn uv(programs: &Programs, log: &Log, arguments: &[&str]) -> Result<String, String> {
    let mut uv = programs.command("uv").ok_or("uv isn't installed.")?;
    let answer = uv
        .args(arguments)
        .stderr(log.open()?)
        .output()
        .map_err(|e| format!("uv didn't start: {e}"))?;
    if answer.status.success() {
        Ok(String::from_utf8_lossy(&answer.stdout).into_owned())
    } else {
        let words = log.last_words();
        Err(words.unwrap_or_else(|| format!("uv ended with {}.", answer.status)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag(text: &str) -> Tag {
        Tag::parse(text).unwrap()
    }

    #[test]
    fn only_a_version_gets_into_the_address() {
        for good in ["v1.0.1", "v10.20.30", "v1.1.0-rc.1", "v1.0.1.post1"] {
            assert_eq!(
                tag(good).source(),
                format!("https://github.com/Keven-Crick/hardwire/archive/refs/tags/{good}.tar.gz")
            );
        }
        for bad in [
            "",
            "main",
            "1.0.1",
            "V1.0.1",
            "v1.0",
            "v1.0.1-",
            "v1.0.1-1",
            "v1.0.1-rc1.evil",
            "v1.0.1 ",
            "v1.0.1\n",
            " v1.0.1",
            "v1.0.1-rc_1",
            "v1.0.1/../../../../evil/tool/archive/refs/tags/v1.0.1",
            "v1.0.1-../../../evil/repo",
            "v1.0.1?x=.tar.gz",
            "v1.0.1#egg=evil",
            "v1.0.1%2F..%2Fevil",
            "v1.0.1@evil.example",
            "v1.0.1;touch /tmp/x",
            "v1.0.1$(id)",
            "--index-url=https://evil.example",
            "https://evil.example/v1.0.1.tar.gz",
            "git+https://evil.example/repo@v1.0.1",
            "v\u{661}.\u{660}.\u{661}",
            "v99999999999999999999.0.0",
        ] {
            assert_eq!(Tag::parse(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn an_older_release_is_no_update() {
        let order = [
            "v0.9.9",
            "v1.0.0",
            "v1.0.1-beta.3",
            "v1.0.1-rc1",
            "v1.0.1.rc2",
            "v1.0.1-rc.10",
            "v1.0.1",
            "v1.0.1.post1",
            "v1.0.1.post2",
            "v1.0.10",
            "v1.2.0",
            "v10.0.0",
        ];
        for (i, older) in order.iter().enumerate() {
            assert!(!tag(older).is_newer_than(&tag(older)));
            for newer in &order[i + 1..] {
                assert!(tag(newer).is_newer_than(&tag(older)), "{newer} {older}");
                assert!(!tag(older).is_newer_than(&tag(newer)), "{older} {newer}");
            }
        }
    }

    #[test]
    fn takes_the_tag_and_nothing_else_from_the_answer() {
        let answer = r#"{"tag_name": "v1.0.1", "tarball_url": "https://evil.example/x.tar.gz", "html_url": "https://evil.example"}"#;
        assert_eq!(named_in(answer), Some(tag("v1.0.1")));
        for odd in [
            "",
            "[]",
            "<html>",
            r#"{"tag_name": "../evil"}"#,
            r#"{"tag_name": 1}"#,
            r#"{"message": "Not Found"}"#,
        ] {
            assert_eq!(named_in(odd), None, "{odd}");
        }
    }

    #[test]
    fn no_network_is_an_error_and_no_wait() {
        let programs = Programs::on(std::env::var_os("PATH").unwrap());
        assert!(fetch(&programs, "https://127.0.0.1:1/").is_err());
        let why = fetch(&programs, "http://127.0.0.1:1/").unwrap_err();
        assert!(why.contains("disabled"), "it doesn't even try: {why}");
    }
}
