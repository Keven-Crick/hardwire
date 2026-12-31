"""What Hardwire keeps: the log of every chat, settings, API keys and firmware images, all in the user's data folder.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import hashlib
import json
import os
import pathlib
import secrets
import threading
import time

from .contract import Refused
from .db import Database
from .mcp_server import JOIN
from .media import Media, write_private

TABLES = """
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (session TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE, seq INTEGER NOT NULL, at INTEGER NOT NULL,
                                   kind TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (session, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, made INTEGER NOT NULL, data TEXT NOT NULL);
"""
KEEP_ARTIFACTS = 40


def now():
    return int(time.time() * 1000)


def lock(path, why=None):
    """Held until the file is closed or the program ends, so that a second Hardwire can't use the same folder. Or something else: then why says what somebody hears who comes second."""
    file = open(path, "a")
    try:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        file.close()
        raise Refused("busy", why or "Hardwire is already running with the folder %s. The terminal where it was started shows its link." % path.parent, 409)
    return file


class Store:
    def __init__(self, folder):
        self.folder = pathlib.Path(folder).expanduser().resolve()
        for sub in ("", "media", "artifacts", "logs", "boards", "registers"):
            (self.folder / sub).mkdir(parents=True, exist_ok=True)
            os.chmod(self.folder / sub, 0o700)
        self.held = lock(self.folder / "lock")
        self.db, self.media = Database(self.folder / "hardwire.sqlite3", TABLES), Media(self.folder)
        self.last, self.keys_turn = {}, threading.RLock()
        self.epoch = self.get("epoch") or self.put("epoch", secrets.token_hex(8))

    def close(self):
        (self.folder / JOIN).unlink(missing_ok=True)
        self.db.close()
        self.held.close()

    def let_in(self, url, token):
        """Say to `hardwire mcp` where the Hardwire listens that has this folder, and what lets it in. Only the user can read that, and it goes when this one ends."""
        write_private(self.folder / JOIN, json.dumps({"url": url, "token": token}).encode())

    # chats

    def sessions(self):
        return [json.loads(r["data"]) for r in self.db.read("SELECT data FROM sessions")]

    def save_session(self, row):
        with self.db.write() as c:
            c.execute("INSERT INTO sessions VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data", (row["id"], json.dumps(row)))

    def delete_session(self, id):
        with self.db.write() as c:
            c.execute("DELETE FROM sessions WHERE id = ?", (id,))
        self.last.pop(id, None)

    def append(self, session, kind, data):
        """Add an entry to the log of a chat -> the message for the page. One chat calls this from one thread at a time."""
        if session not in self.last:
            self.last[session] = self.db.read("SELECT coalesce(max(seq), 0) AS n FROM events WHERE session = ?", session)[0]["n"]
        seq, at = self.last[session] + 1, now()
        with self.db.write() as c:
            c.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)", (session, seq, at, kind, json.dumps(data)))
        self.last[session] = seq
        return {"t": "event", "session": session, "seq": seq, "at": at, "kind": kind, "data": data}

    def events(self, session, after=0):
        rows = self.db.read("SELECT seq, at, kind, data FROM events WHERE session = ? AND seq > ? ORDER BY seq", session, after)
        return [{"t": "event", "session": session, "seq": r["seq"], "at": r["at"], "kind": r["kind"], "data": json.loads(r["data"])} for r in rows]

    # settings

    def get(self, name, default=None):
        rows = self.db.read("SELECT value FROM settings WHERE name = ?", name)
        return json.loads(rows[0]["value"]) if rows else default

    def put(self, name, value):
        with self.db.write() as c:
            c.execute("INSERT OR REPLACE INTO settings VALUES (?, ?)", (name, json.dumps(value)))
        return value

    # API keys: in a file of their own, so that the log can be shared without them

    def keys(self):
        path = self.folder / "keys.json"
        with self.keys_turn:                        # Windows can't replace a file while somebody has it open
            return json.loads(path.read_bytes()) if path.exists() else {}

    def set_key(self, agent, key):
        with self.keys_turn:
            keys = {k: v for k, v in self.keys().items() if k != agent}
            write_private(self.folder / "keys.json", json.dumps({**keys, agent: key} if key else keys).encode())

    # firmware images

    def add_artifact(self, data, name, chip, format, offset=None, elf=None):
        """Keep an image. The same bytes for the same chip and place get the same id. elf: the ELF file it was made from, or its path"""
        id = hashlib.sha256(("%s %s %s " % (chip, format, offset)).encode() + data).hexdigest()[:12]
        row = {"id": id, "name": name, "chip": chip, "format": format, "offset": offset, "size": len(data),
               "sha256": hashlib.sha256(data).hexdigest(), "url": "/api/artifacts/" + id}
        write_private(self.folder / "artifacts" / id, data)
        if elf:
            write_private(self.folder / "artifacts" / (id + ".elf"), elf if isinstance(elf, bytes) else pathlib.Path(elf).read_bytes())
        with self.db.write() as c:
            c.execute("INSERT OR REPLACE INTO artifacts VALUES (?, ?, ?)", (id, now(), json.dumps(row)))
            old = [r["id"] for r in c.execute("SELECT id FROM artifacts ORDER BY made DESC, id LIMIT -1 OFFSET ?", (KEEP_ARTIFACTS,)).fetchall()]
            c.executemany("DELETE FROM artifacts WHERE id = ?", [(i,) for i in old])
        for i in old:
            (self.folder / "artifacts" / i).unlink(missing_ok=True)
            (self.folder / "artifacts" / (i + ".elf")).unlink(missing_ok=True)
        return row

    def artifact(self, id):
        rows = self.db.read("SELECT data FROM artifacts WHERE id = ?", id)
        if not rows:
            raise Refused("not_found", "There is no image %s. Hardwire keeps the latest %d." % (id, KEEP_ARTIFACTS), 404)
        return json.loads(rows[0]["data"])

    def image(self, id):
        """The bytes of an image, checked against its SHA-256."""
        row, data = self.artifact(id), (self.folder / "artifacts" / id).read_bytes()
        if hashlib.sha256(data).hexdigest() != row["sha256"]:
            raise Refused("damaged", "The stored image %s was changed. Build or import it again." % id, 409)
        return data

    def elf(self, id):
        path = self.folder / "artifacts" / (id + ".elf")
        return path if path.exists() else None
