"""SQLite for many agents at once: any number of readers, one short write at a time.

Keep pictures and other files out of it. They go to media.py, and the database holds their id.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import collections
import contextlib
import sqlite3
import threading


class Database:
    def __init__(self, path, tables):
        """tables: CREATE TABLE IF NOT EXISTS ... statements."""
        self.path, self.idle, self.turn = path, collections.deque(), threading.Lock()
        self.writer = self._open()
        self.writer.executescript(tables)

    def _open(self):
        c = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
        c.row_factory = sqlite3.Row
        c.executescript("PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY;")
        return c

    def read(self, sql, *values):
        """-> all rows. Readers wait neither for each other nor for a write."""
        try:
            c = self.idle.pop()
        except IndexError:
            c = self._open()
        try:
            return c.execute(sql, values).fetchall()
        finally:
            self.idle.append(c)

    @contextlib.contextmanager
    def write(self):
        """with db.write() as c: c.execute(...)   One transaction, all or nothing.

        Everyone else who writes waits for it, so download, parse and hash before you open it."""
        with self.turn:
            self.writer.execute("BEGIN IMMEDIATE")
            try:
                yield self.writer
                self.writer.execute("COMMIT")
            except BaseException:
                if self.writer.in_transaction:
                    self.writer.execute("ROLLBACK")
                raise

    def close(self):
        with self.turn:
            self.writer.close()
        while self.idle:
            self.idle.pop().close()
