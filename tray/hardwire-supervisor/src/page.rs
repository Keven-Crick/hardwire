//! What the tray asks Hardwire, in the way in which its page in the browser asks.

use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, TcpStream},
    time::Duration,
};

use serde_json::Value;

/// How long it may take to say that it is there.
const ANSWER: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 2 });
/// The same for the two answers that decide whether a board is safe. A computer that has just started is slow, or one with much to do.
const DECISION: Duration = Duration::from_secs(10);
/// In bytes. Somebody else could listen on that port, and never stop talking.
const LONGEST: u64 = 2 << 20;

/// Any answer counts. Hardwire has no route for this, and nobody gets in without a cookie, so it is a 401.
pub fn answers(port: u16) -> bool {
    ask(port, "GET", "/api/health", "", ANSWER).is_ok()
}

/// A page that Hardwire has let in. Whoever has its cookie can use Hardwire, so that stays in memory.
#[derive(Clone)]
pub struct Page {
    port: u16,
    cookie: String,
}

/// Hardwire hasn't said that it can end.
pub struct No {
    /// It has said that it can't, because it writes to a board. Otherwise nobody knows.
    pub is_flashing: bool,
    /// For the user.
    pub why: String,
}

impl No {
    pub fn unclear(why: String) -> Self {
        Self {
            is_flashing: false,
            why,
        }
    }
}

impl Page {
    /// Uses a link.
    pub fn enter(port: u16, link: &str) -> io::Result<Self> {
        let path = link.find("/?").map_or("/", |at| &link[at..]);
        let answer = ask(port, "GET", path, "", DECISION)?;
        let cookie = answer.cookie.ok_or(io::ErrorKind::PermissionDenied)?;
        Ok(Self { port, cookie })
    }

    /// Asks Hardwire to end. Only a yes counts as one: half a flash is worse than a late stop, and without an answer nobody knows what it is
    /// doing. The question can't be taken back: a Hardwire that stands still would find it later, and end when nobody expects it any more. So
    /// it has to answer something else first.
    pub fn stop(&self) -> Result<(), No> {
        let left = "so it was left running: it may be writing to a board. Try again in a moment.";
        let is_there = ask(self.port, "GET", "/api/health", &self.cookie, DECISION);
        let answer = is_there
            .and_then(|_| ask(self.port, "POST", "/api/stop", &self.cookie, DECISION))
            .map_err(|_| No::unclear(format!("Hardwire didn't answer, {left}")))?;
        match answer.status {
            200..300 => Ok(()),
            409 => {
                let words = json(&answer.body)["error"]["message"]
                    .as_str()
                    .map(str::to_owned);
                Err(No {
                    is_flashing: true,
                    why: words.unwrap_or_else(|| "Hardwire can't be stopped now.".into()),
                })
            }
            status => Err(No::unclear(format!(
                "Hardwire answered with {status} in place of a yes, {left}"
            ))),
        }
    }

    /// Whether the user lets Hardwire look for a newer version by itself. That is a switch in its settings.
    pub fn may_check(&self) -> bool {
        // At the start it asks every tool on the computer for its version before it answers this.
        let patience = Duration::from_secs(60);
        ask(self.port, "GET", "/api/state", &self.cookie, patience).is_ok_and(|answer| {
            let choice = &json(&answer.body)["settings"]["check_updates"];
            answer.status == 200 && *choice != Value::Bool(false)
        })
    }
}

fn json(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or_default()
}

struct Answer {
    status: u16,
    cookie: Option<String>,
    body: String,
}

fn ask(
    port: u16,
    method: &str,
    path: &str,
    cookie: &str,
    patience: Duration,
) -> io::Result<Answer> {
    let mut hardwire = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), patience)?;
    hardwire.set_read_timeout(Some(patience))?;
    hardwire.set_write_timeout(Some(patience))?;
    let host = format!("127.0.0.1:{port}");
    let question = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nOrigin: http://{host}\r\nCookie: {cookie}\r\n\
         Content-Length: 0\r\nConnection: close\r\n\r\n"
    );
    hardwire.write_all(question.as_bytes())?;
    let mut said = Vec::new();
    hardwire.take(LONGEST).read_to_end(&mut said)?;
    understand(&String::from_utf8_lossy(&said)).ok_or(io::ErrorKind::InvalidData.into())
}

fn understand(said: &str) -> Option<Answer> {
    let (head, body) = said.split_once("\r\n\r\n")?;
    let mut lines = head.lines();
    let status = lines.next()?.strip_prefix("HTTP/")?.split(' ').nth(1)?;
    let cookie = lines.find_map(|line| {
        let (name, value) = line.split_once(':')?;
        let cookie = value.split(';').next()?.trim();
        name.eq_ignore_ascii_case("set-cookie")
            .then(|| cookie.to_owned())
    });
    Some(Answer {
        status: status.parse().ok()?,
        cookie,
        body: body.to_owned(),
    })
}
