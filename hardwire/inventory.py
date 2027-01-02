"""The parts the user owns, and parts lists: what a project needs and what to buy.

All agents and pages use it at the same time; db.py lets them take turns. A picture is a file in media.py, and its SHA-256 is all
that the tables keep of it.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import concurrent.futures
import hashlib
import json
import pathlib
import re
import subprocess
import sys
import threading
import traceback
import unicodedata

from . import documents, drawings, enricher, facts, inventory_export, matching, programs
from .contract import File, Refused
from .db import Database
from .media import MAX_FILE, PICTURES
from .store import now

TABLES = """
CREATE TABLE IF NOT EXISTS parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, key TEXT NOT NULL, spelled TEXT NOT NULL, category TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK (qty >= 0), status TEXT NOT NULL, mcu_family TEXT, voltage_v TEXT, interfaces_json TEXT NOT NULL DEFAULT '[]',
    pinout_json TEXT NOT NULL DEFAULT '{}', specs_json TEXT NOT NULL DEFAULT '{}', url TEXT, datasheet_url TEXT, image_sha256 TEXT, image_url TEXT,
    source_notes TEXT, enrichment_status TEXT NOT NULL, found_as TEXT, found_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS parts_by_key ON parts (key);

CREATE VIRTUAL TABLE IF NOT EXISTS parts_fts USING fts5 (
    name, category, mcu_family, interfaces_json, specs_json, source_notes, spelled, content='parts', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS parts_added AFTER INSERT ON parts BEGIN
    INSERT INTO parts_fts (rowid, name, category, mcu_family, interfaces_json, specs_json, source_notes, spelled)
    VALUES (new.id, new.name, new.category, new.mcu_family, new.interfaces_json, new.specs_json, new.source_notes, new.spelled);
END;
CREATE TRIGGER IF NOT EXISTS parts_removed AFTER DELETE ON parts BEGIN
    INSERT INTO parts_fts (parts_fts, rowid, name, category, mcu_family, interfaces_json, specs_json, source_notes, spelled)
    VALUES ('delete', old.id, old.name, old.category, old.mcu_family, old.interfaces_json, old.specs_json, old.source_notes, old.spelled);
END;
CREATE TRIGGER IF NOT EXISTS parts_changed AFTER UPDATE OF name, category, mcu_family, interfaces_json, specs_json, source_notes, spelled ON parts BEGIN
    INSERT INTO parts_fts (parts_fts, rowid, name, category, mcu_family, interfaces_json, specs_json, source_notes, spelled)
    VALUES ('delete', old.id, old.name, old.category, old.mcu_family, old.interfaces_json, old.specs_json, old.source_notes, old.spelled);
    INSERT INTO parts_fts (rowid, name, category, mcu_family, interfaces_json, specs_json, source_notes, spelled)
    VALUES (new.id, new.name, new.category, new.mcu_family, new.interfaces_json, new.specs_json, new.source_notes, new.spelled);
END;

CREATE TABLE IF NOT EXISTS part_lists (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL, description TEXT NOT NULL, created_by TEXT NOT NULL, session_id TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS part_list_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, list_id INTEGER NOT NULL REFERENCES part_lists (id) ON DELETE CASCADE, part_id INTEGER REFERENCES parts (id) ON DELETE SET NULL,
    item_name TEXT NOT NULL, key TEXT NOT NULL, qty_needed INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '', checked INTEGER NOT NULL DEFAULT 0, url TEXT,
    datasheet_url TEXT, image_sha256 TEXT, enrichment_status TEXT NOT NULL DEFAULT 'wanted', found_as TEXT, found_json TEXT NOT NULL DEFAULT '{}', need_json TEXT);
CREATE INDEX IF NOT EXISTS items_by_list ON part_list_items (list_id);
CREATE INDEX IF NOT EXISTS items_by_part ON part_list_items (part_id);

CREATE TABLE IF NOT EXISTS files (sha256 TEXT PRIMARY KEY, added_at INTEGER NOT NULL, parts INTEGER NOT NULL);
"""
RANK = "parts.qty = 0, bm25(parts_fts, 10, 5, 5, 4, 1, 1, 6), parts.id"      # one weight per column of parts_fts
EMPTY = (None, "", "[]", "{}")
SMALL_WORDS = {"a", "an", "and", "for", "in", "of", "on", "or", "the", "to", "with"}
MOST = 5000                         # parts that are added at once; everyone else who writes waits for about two seconds
SECONDS, MEMORY = 30, 1 << 30       # for reading one file; a large datasheet takes 8 s and 80 MB


# Names and words

def plain(text):
    return unicodedata.normalize("NFKC", text).casefold()


def key(name):
    """Two names with the same key are the same part: 'HC-SR04 ' and 'hc sr04'."""
    return re.sub(r"[^\w.+]+", " ", plain(name)).strip(" .")


def spelled(text):
    """Other ways to write these words, so that esp32s3, hcsr04 and dht 22 find ESP32-S3, HC-SR04 and DHT22."""
    words = re.findall(r"[^\W_]+", plain(text))
    return " ".join(dict.fromkeys([*words, *(a + b for a, b in zip(words, words[1:])), *(piece for w in words for piece in re.findall(r"\d+|[^\W\d]+", w))]))


def search_words(text):
    """-> one FTS5 term for each word. Each finds what begins with it."""
    terms = []
    for w in re.findall(r"[^\W_](?:[^\s\"\0]*[^\W_])?", plain(text)):
        if w in SMALL_WORDS:
            continue
        if len(w) > 3 and w[-1] == "s" != w[-2]:
            w = w[:-1]              # sensors -> sensor
        joined = re.sub(r"[\W_]+", "", w)
        terms.append('"%s"*' % w if w == joined else '("%s"* OR "%s"*)' % (w, joined))
    return terms


# Rows

def part(row):
    """A row as the contract describes a part"""
    p = {k: row[k] for k in row.keys() if k not in ("key", "spelled", "found_json")}
    p["image"], p["drawing"] = p.pop("image_sha256"), drawings.drawing(p["name"])
    return p | {k: json.loads(p.pop(k + "_json")) for k in ("interfaces", "pinout", "specs")} | ({"pack": True} if facts.is_pack(p["name"]) else {})


def columns(change):
    """The other way round"""
    names = {"interfaces": "interfaces_json", "pinout": "pinout_json", "specs": "specs_json", "image": "image_sha256"}
    return {names.get(k, k): json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else v for k, v in change.items() if k not in ("id", "add")}


def short(p):
    """The row that an agent gets: enough to choose, and no more."""
    fields = ("id", "name", "qty", "pack", "category", "status", "mcu_family", "voltage_v", "interfaces")
    return {k: p[k] for k in fields if p.get(k) not in (None, [], "in_stock")}


def what_is_new(old, change):
    """Of a change to a part that was found by its name: only what the part doesn't have yet."""
    have, new = part(old), {}
    for k, v in change.items():
        if k in ("pinout", "specs"):
            new[k] = {**v, **have[k]}
        elif k == "interfaces":
            new[k] = have[k] + [bus for bus in v if bus not in have[k]]
        elif k == "source_notes" and v and have[k]:
            new[k] = have[k] if v in have[k] else (have[k] + "\n" + v)[:4000]
        elif k in ("qty", "add") or have.get("image" if k == "image_url" else k) in (None, "other"):
            new[k] = v
    return new


def forget(row):
    """-> the columns that a look-up has filled, empty again. What somebody changed since then stays."""
    blank = {"interfaces_json": "[]", "specs_json": "{}"}
    return {k: blank.get(k) for k, v in json.loads(row["found_json"]).items() if row[k] == v} | {"found_json": "{}"}


def told(value):
    """What a spec says, each value with the kinds of its sources: 21 x 17.8 mm (seller_listing) | 20 x 17.5 mm (measured). What the user has typed has none"""
    kinds, found = "(?:%s)" % "|".join(enricher.KINDS), []
    for v in filter(None, map(str.strip, str(value).split(" | "))):
        m = re.fullmatch(r"(.+) \((%s(?:, %s)*)\)" % (kinds, kinds), v)
        found.append([m[1], m[2].split(", ")] if m else [v, []])
    return found


def put(c, table, fields, id=None):
    """Adds a row, or changes the one with this id -> its id"""
    if id is None:
        return c.execute("INSERT INTO %s (%s) VALUES (%s)" % (table, ", ".join(fields), ", ".join("?" * len(fields))), tuple(fields.values())).lastrowid
    if fields:
        c.execute("UPDATE %s SET %s WHERE id = ?" % (table, ", ".join(k + " = ?" for k in fields)), (*fields.values(), id))
    return id


def refuse(wrong):
    if wrong:
        raise Refused("invalid_arguments", "Nothing was changed. " + "; ".join("%(field)s %(message)s" % w for w in wrong), problems=wrong)


class Inventory:
    def __init__(self, folder, media, send, look_up):
        """send(message) tells every open page. look_up() is the user's setting: may parts be looked up on the web?"""
        self.db, self.media, self.send = Database(folder / "inventory.sqlite3", TABLES), media, send
        self.wake, self.using, self.ended = threading.Event(), threading.Lock(), False
        enricher.allowed = lambda: not self.ended and look_up()
        with self.db.write() as c:
            if "need_json" not in [column["name"] for column in c.execute("PRAGMA table_info(part_list_items)")]:         # from version 1.4, or an earlier one
                c.execute("ALTER TABLE part_list_items ADD COLUMN need_json TEXT")
            for table in ("parts", "part_list_items"):      # last time there was no connection
                c.execute("UPDATE %s SET enrichment_status = 'wanted' WHERE enrichment_status = 'failed'" % table)
        threading.Thread(target=self._look_up, daemon=True).start()

    def close(self):
        self.ended = True
        self.wake.set()
        with self.using:
            self.db.close()

    def changed(self, parts=(), lists=()):
        self.send({"t": "inventory", "parts": list(parts), "lists": list(lists)})
        self.wake.set()

    # Parts

    def owned(self):
        """How many kinds of parts are there to build with"""
        return self.db.read("SELECT count(*) AS n FROM parts WHERE qty > 0 AND status IN ('in_stock', 'in_use')")[0]["n"]

    def search(self, query="", ids=None, category=None, interface=None, voltage=None, status=None, sort="name", limit=50, offset=0, full=False):
        if ids:
            rows = [part(r) for r in self.db.read("SELECT * FROM parts WHERE id IN (SELECT value FROM json_each(?))", json.dumps(ids))]
            return {"total": len(rows), "parts": sorted(rows, key=lambda p: ids.index(p["id"])), "categories": {}}
        rules, values = ["1"], []
        for rule, v in (("parts.status = ?", status), ("parts.interfaces_json LIKE ?", interface and '%%"%s"%%' % interface),
                        ("? BETWEEN CAST(parts.voltage_v AS REAL) AND CAST(substr(parts.voltage_v, instr(parts.voltage_v, '-') + 1) AS REAL)", voltage)):
            if v is not None:
                rules.append(rule)
                values.append(v)

        def found(words, most):
            """-> (parts, how many there are of each category)"""
            where, given = "parts WHERE " + " AND ".join(rules), values
            order = "parts.id DESC" if sort == "newest" else "parts.name COLLATE NOCASE, parts.id"
            if words:
                where, given, order = "parts_fts JOIN parts ON parts.id = parts_fts.rowid WHERE parts_fts MATCH ? AND " + " AND ".join(rules), [words, *values], RANK
            counts = dict(map(tuple, self.db.read("SELECT parts.category, count(*) FROM %s GROUP BY 1 ORDER BY 2 DESC, 1" % where, *given)))
            only = " AND parts.category = ?" if category else ""
            rows = self.db.read("SELECT parts.* FROM %s%s ORDER BY %s LIMIT ? OFFSET ?" % (where, only, order), *given, *([category] if category else []), most, offset)
            return [p if full else short(p) for p in map(part, rows)], counts
        words = search_words(query)
        parts, counts = found(" AND ".join(words), limit)
        answer = {"total": counts.get(category, 0) if category else sum(counts.values()), "parts": parts, "categories": counts}
        if len(words) > 1 and not counts:
            similar, _ = found(" OR ".join(words), min(limit, 12))
            answer.update({"similar": similar} if similar else {})
        return answer

    def same_thing(self, name):
        """The user's parts that this name means, the best first: those with the same part number, else with all the same words."""
        models = enricher.models(name)
        words = search_words(" ".join(models) if models else facts.head(name))
        rows = self.db.read("SELECT parts.* FROM parts_fts JOIN parts ON parts.id = parts_fts.rowid WHERE parts_fts MATCH ? ORDER BY %s LIMIT 40" % RANK,
                            (" OR " if models else " AND ").join(words)) if words else []
        scored = [(enricher.fit(name, r["name"]), r) for r in rows]
        return [r for score, r in sorted(scored, key=lambda s: -s[0]) if score]

    def fitting(self, need):
        """The user's parts that can be this one of a plan, the best first. Each search only counts if those before it have found none that is there"""
        some, searches, every = [], {}, lambda query: " AND ".join(search_words(query))
        for query in need["queries"]:
            searches.setdefault(every(query), query)          # SSD1306 and ssd1306 find the same
        searches[" OR ".join("(%s)" % words for words in map(every, need.get("kits", ())) if words)] = ""
        for words, query in searches.items():
            found = self.db.read("SELECT parts.* FROM parts_fts JOIN parts ON parts.id = parts_fts.rowid WHERE parts_fts MATCH ? ORDER BY %s LIMIT 50" % RANK, words) if words else []
            fit = matching.usable(need, found, query)
            if any(p["qty"] for p in fit):
                return fit
            some = some or fit
        return some

    def download(self, changes, say):
        """Gets the pictures that have an address -> (the changes with their ids, what went wrong)"""
        todo = [i for i, p in enumerate(changes) if p.get("image_url") and not p.get("image")]
        changes, problems = [dict(p) for p in changes], []

        def get(i):
            try:
                changes[i]["image"] = enricher.picture_from(changes[i]["image_url"], self.media)
            except (Refused, enricher.Later) as e:
                del changes[i]["image_url"]
                problems.append({"field": "parts.%d.image_url" % i, "message": str(e), "level": "warning"})
        if todo:
            say("Downloading %d pictures" % len(todo))
            with concurrent.futures.ThreadPoolExecutor(8) as pool:
                list(pool.map(get, todo))
        return changes, sorted(problems, key=lambda p: int(p["field"].split(".")[1]))

    def save(self, changes, file=None, again=False, look_up=False):
        """Adds or changes parts, all or none -> [{id, name, qty, is}]. file: the SHA-256 of the file they come from."""
        wrong, saved = [], []
        for i, p in enumerate(changes):
            if "id" not in p and "name" not in p:
                wrong.append({"field": "parts.%d.name" % i, "message": "is missing"})
            if "name" in p and not key(p["name"]):
                wrong.append({"field": "parts.%d.name" % i, "message": "needs a letter or a digit"})
            if "qty" in p and "add" in p:
                wrong.append({"field": "parts.%d.add" % i, "message": "can't be used with qty: qty is the new count, add is how many more"})
            if p.get("image") and (self.media.find(p["image"]) or {}).get("mime") not in PICTURES.values():
                wrong.append({"field": "parts.%d.image" % i, "message": "is not the id of an attached PNG, JPEG, GIF or WebP picture"})
        refuse(wrong)
        may_ask = enricher.allowed()
        with self.db.write() as c:
            if file:
                self._count_once(c, file, again, len(changes))
            for i, p in enumerate(changes):
                if "id" in p:
                    old = c.execute("SELECT * FROM parts WHERE id = ?", (p["id"],)).fetchone()
                    if old is None:
                        wrong.append({"field": "parts.%d.id" % i, "message": "is not a part; it may have been deleted"})
                        continue
                else:
                    old = c.execute("SELECT * FROM parts WHERE key = ? AND status = ? ORDER BY id", (key(p["name"]), p.get("status", "in_stock"))).fetchone()
                    p = what_is_new(old, p) if old else {"status": "in_stock", **enricher.of_name(p["name"]), **p}
                fields, was = columns(p), old["qty"] if old else 0
                qty = p.get("qty", was + p.get("add", 0 if old else 1))
                if qty < 0:
                    wrong.append({"field": "parts.%d.add" % i, "message": "takes more than there are: %d" % was})
                    continue
                if "image" in p and "image_url" not in p:
                    fields["image_url"] = None
                name = " ".join((fields.get("name") or old["name"]).split())
                renamed, moved = old and old["key"] != key(name), old and fields.get("url") not in (None, old["url"])
                is_other = renamed and not enricher.fit(name, old["name"]) or moved and old["url"]
                if is_other:                # what was looked up is about another product, and its voltage could break this one
                    fields = {**forget(old), **fields}
                chip = {**(dict(old) if old else {}), **fields}.get("mcu_family")
                fields.update(name=name, qty=qty, key=key(name), spelled=spelled("%s %s" % (name, chip or "")))
                if may_ask and (look_up or not old or renamed or moved):
                    fields["enrichment_status"] = "wanted"
                elif not old or is_other:
                    fields["enrichment_status"] = "off"
                fields = {k: v for k, v in fields.items() if old is None or old[k] != v}
                if fields:
                    fields.update(updated_at=now(), **({} if old else {"created_at": now()}))
                id = put(c, "parts", fields, old and old["id"])
                saved.append({"id": id, "name": name, "qty": qty, "is": "added" if old is None else "changed" if "id" in changes[i] else "merged"})
            refuse(wrong)
        self.changed(parts=[s["id"] for s in saved])
        return saved

    def learn(self, id, facts, links=()):
        """Keeps with a part what a look-up or an agent has found out -> its specs with these names. A value that differs from what is there stands beside it, because nobody has
        settled yet which one is right, and the notes say where each is from. links: [(what, address)]"""
        with self.db.write() as c:
            old = c.execute("SELECT * FROM parts WHERE id = ?", (id,)).fetchone()
            if old is None:
                raise Refused("not_found", "Part %d is not there any more, so nothing was kept." % id, 404)
            specs, fields, notes, new = json.loads(old["specs_json"]), {}, (old["source_notes"] or "").splitlines(), {}
            for f in facts:
                name, value = (" ".join(f[k].replace("|", "/").split()) for k in ("name", "value"))
                name = next((n for n in specs if enricher.called(n) == enricher.called(name)), name.replace(":", ""))
                values = told(specs.get(name, ""))
                there = next((v for v in values if enricher.agree(v[0], value, exactly=True)), None)
                if there is None:
                    values.append([value, [f["kind"]]])
                elif f["kind"] not in there[1]:
                    there[1].append(f["kind"])
                specs[name] = " | ".join("%s (%s)" % (v, ", ".join(kinds)) if kinds else v for v, kinds in values)
                new["%s %s: %s, %s" % (name, value, f["kind"], " ".join(f["source"].split()))] = name
            for what, url in links:
                column = {"page": "url", "datasheet": "datasheet_url"}.get(what)
                if column and not old[column] and column not in fields:
                    fields[column] = url
                elif url not in (old["url"], old["datasheet_url"], *fields.values()):
                    new["%s: %s" % (what, url)] = None
            for line in new:
                if line not in notes and len("\n".join([*notes, line])) <= 4000:      # more the contract doesn't let through, when the user changes them
                    notes.append(line)
            put(c, "parts", {**fields, "specs_json": json.dumps(specs, ensure_ascii=False), "source_notes": "\n".join(notes) or None, "updated_at": now()}, id)
        self.changed(parts=[id])
        return {name: specs[name] for name in new.values() if name}

    def _count_once(self, c, file, again, parts):
        before = self.file(file, c)
        if before and not again:
            raise Refused("added_before", "The %d parts of this file were added on %s, so nothing was added now. To count them once more, use again: true." % (
                before["parts"], inventory_export.day(before["at"])), 409, added_before=before)
        c.execute("INSERT OR REPLACE INTO files VALUES (?, ?, ?)", (file, now(), parts))

    def file(self, sha256, c=None):
        """When the parts of this file were added, or None"""
        sql = "SELECT added_at, parts FROM files WHERE sha256 = ?"
        row = next(iter(c.execute(sql, (sha256,)) if c else self.db.read(sql, sha256)), None)
        return row and {"at": row["added_at"], "parts": row["parts"]}

    def remove(self, parts=(), lists=(), items=()):
        wrong, count = [], 0
        with self.db.write() as c:
            for field, table, ids in (("parts", "parts", parts), ("lists", "part_lists", lists), ("items", "part_list_items", items)):
                for i, id in enumerate(ids):
                    owner = c.execute("SELECT list_id FROM part_list_items WHERE id = ?", (id,)).fetchone() if field == "items" else None
                    if not c.execute("DELETE FROM %s WHERE id = ?" % table, (id,)).rowcount:
                        wrong.append({"field": "%s.%d" % (field, i), "message": "is not there; it may have been deleted already"})
                    if owner:
                        lists = [*lists, owner[0]]
                        c.execute("UPDATE part_lists SET updated_at = ? WHERE id = ?", (now(), owner[0]))
                    count += 1
            refuse(wrong)
        self.changed(parts, dict.fromkeys(lists))
        return count

    # Lists

    def count(self, rows, kind):
        """The lines of a list, with what the user has for each. rows: of the table part_list_items, or the same of a list that nobody has saved yet. A part that two lines need is not counted twice, but a pack is enough
        for all of them. A shopping list says what to buy, whatever the user has.
        What the build guide saves knows what it has to be. The part that the plan names counts if it can be that, also if it is used up. If it can't, one that fits takes its place. Without such a one, wrong says why."""
        left, lines = {}, []
        for line in rows:
            plan, named = json.loads(line["need_json"] or "null"), next(iter(self.db.read("SELECT * FROM parts WHERE id = ?", line["part_id"])), None) if line["part_id"] else None
            wrong = plan and named and matching.misfit(plan, named)
            if plan and (wrong or not named):
                mine = self.fitting(plan)
            else:                               # by name, because the same part can also be there as ordered, or in use
                mine = self.db.read("SELECT * FROM parts WHERE key = ? ORDER BY id IS NOT ?, status != 'in_stock', id", (named or line)["key"], line["part_id"]) or self.same_thing(line["item_name"])
            need, there, pack = line["qty_needed"], {"in_stock": 0, "ordered": 0}, False
            for p in sorted((p for p in mine if p["status"] in there), key=lambda p: p["status"] == "ordered"):
                free = left.setdefault(p["id"], p["qty"])
                there[p["status"]] += free
                if free and facts.is_pack(p["name"]):
                    need, pack = 0, pack or p["status"] == "in_stock"
                left[p["id"]] -= min(free, need)
                need -= min(free, need)
            best, more = mine[0] if mine else None, {"notes": line["notes"], "pack": pack, "in_use": sum(p["qty"] for p in mine if p["status"] == "in_use"), "need": plan, "wrong": not mine and wrong}
            for name, column in (("url", "url"), ("datasheet_url", "datasheet_url"), ("image", "image_sha256")):
                more[name] = line[column] or best and best[column]
            if not more["image"]:
                more["drawing"] = plan and plan.get("drawing") or drawings.drawing(line["item_name"]) or best and drawings.drawing(best["name"])     # of an assortment, the piece that is needed
            yours = best or wrong and named          # one that can't be it doesn't say where to buy what is missing, nor how that looks
            if yours and yours["key"] != line["key"]:
                more["part_name"] = yours["name"]
            lines.append({"id": line["id"], "part": yours and yours["id"], "name": line["item_name"], "qty_needed": line["qty_needed"], "have": there["in_stock"], "ordered": there["ordered"],
                          "missing": 0 if line["checked"] else line["qty_needed"] if kind == "shopping_list" else need, "checked": bool(line["checked"]), **{k: v for k, v in more.items() if v}})
        return lines

    def lists(self, id=None):
        """-> all lists, the latest first, or this one. Each has its lines as items."""
        rows = [dict(r) for r in self.db.read("SELECT * FROM part_lists WHERE ? IS NULL OR id = ? ORDER BY updated_at DESC, id DESC", id, id)]
        if id is not None and not rows:
            raise Refused("not_found", "There is no parts list %d." % id, 404)
        for row in rows:
            items = self.count(self.db.read("SELECT * FROM part_list_items WHERE list_id = ? ORDER BY id", row["id"]), row["kind"])
            row.update(lines=len(items), ready=sum(i["checked"] or not i["missing"] and ("pack" in i or i["have"] >= i["qty_needed"]) for i in items), items=items)
        return rows

    def save_list(self, by, session, list=None, name=None, kind=None, description=None, items=()):
        wrong, saved, at, may_ask = [], set(), now(), enricher.allowed()
        head = {k: v for k, v in (("name", name), ("kind", kind), ("description", description)) if v is not None}
        with self.db.write() as c:
            if list is None:
                if name is None:
                    refuse([{"field": "name", "message": "is missing; a new list needs one"}])
                list = put(c, "part_lists", {"kind": "project_bom", "description": "", **head, "created_by": by, "session_id": session, "created_at": at, "updated_at": at})
            elif not c.execute("SELECT 1 FROM part_lists WHERE id = ?", (list,)).fetchone():
                raise Refused("not_found", "There is no parts list %d." % list, 404)
            else:
                put(c, "part_lists", {**head, "updated_at": at}, list)
            for i, item in enumerate(items):
                fields = {{"part": "part_id", "name": "item_name"}.get(k, k): v for k, v in item.items() if k not in ("id", "need")}
                if "need" in item:
                    fields["need_json"] = json.dumps(item["need"], ensure_ascii=False)
                mine = c.execute("SELECT name FROM parts WHERE id = ?", (item["part"],)).fetchone() if item.get("part") else None
                if item.get("part") and mine is None and "need" in item:
                    fields["part_id"] = None                # the plan doesn't know that it was deleted
                elif item.get("part") and mine is None:
                    wrong.append({"field": "items.%d.part" % i, "message": "is not a part of the user; it may have been deleted"})
                old = c.execute("SELECT * FROM part_list_items WHERE id = ? AND list_id = ?", (item.get("id"), list)).fetchone()
                if "id" in item and not old:
                    wrong.append({"field": "items.%d.id" % i, "message": "is not a line of this list"})
                if "id" not in item:
                    if mine:
                        fields.setdefault("item_name", mine["name"])
                    if "item_name" not in fields:
                        wrong.append({"field": "items.%d.name" % i, "message": "is missing; a line needs part or name"})
                        continue
                if "item_name" in fields and not key(fields["item_name"]):
                    wrong.append({"field": "items.%d.name" % i, "message": "needs a letter or a digit"})
                elif "item_name" in fields and (not old or old["key"] != key(fields["item_name"])):
                    if old:                         # with another name it is another part
                        fields = {"need_json": None, **(forget(old) if not enricher.fit(fields["item_name"], old["item_name"]) else {}), **fields}
                    fields.update(key=key(fields["item_name"]), enrichment_status="wanted" if may_ask and not mine else "off")
                if not wrong:
                    saved.add(put(c, "part_list_items", {**fields, **({} if "id" in item else {"list_id": list})}, item.get("id")))
            refuse(wrong)
        self.changed(lists=[list])
        whole = self.lists(list)[0]
        return {**whole, "items": [i for i in whole["items"] if i["id"] in saved]}

    # The look-up on the web

    def _look_up(self):
        """One after the other, the latest first. While it uses the tables it holds using, so that close() can't close them."""
        with self.using:
            while not self.ended:
                self.wake.clear()
                todo = self.db.read("SELECT 'parts' AS tab, id, name, key, url, found_json, NULL AS need_json FROM parts WHERE enrichment_status = 'wanted' UNION ALL "
                                    "SELECT 'part_list_items', id, item_name, key, url, found_json, need_json FROM part_list_items WHERE enrichment_status = 'wanted' ORDER BY tab DESC, id DESC LIMIT 1")
                if not todo:
                    self._wait_for(self.wake.wait)
                    continue
                row, found = todo[0], {}
                page = row["url"] if row["url"] != json.loads(row["found_json"]).get("url") else None      # one that an earlier look-up found may be the wrong product
                try:
                    if row["tab"] == "part_list_items" and (self.fitting(json.loads(row["need_json"])) if row["need_json"] else self.same_thing(row["name"])):
                        status = "off"          # the line shows the picture of the user's part
                    else:
                        found = self._wait_for(self._find, row["name"], page)
                        status = "found" if found else "not_found"
                except enricher.TurnedOff:
                    status = "off"
                except enricher.Later:
                    status = "failed"
                except Exception:               # a shop may change what it answers; the others should still be asked
                    traceback.print_exc()
                    status = "failed"
                if not self.ended:
                    self._keep(row, status, found)

    def _wait_for(self, what, *args):
        """Work, or a slow shop. close() needn't wait for these."""
        self.using.release()
        try:
            return what(*args)
        finally:
            self.using.acquire()

    def _find(self, name, url):
        """-> columns to fill"""
        hit = enricher.look_up(name, url, drawings.drawing(name) is not None)
        if hit is None:
            return {}
        found = columns({k: hit.get(k) for k in ("datasheet_url", "interfaces", "mcu_family", "voltage_v", "specs")}) | {"found_as": hit["title"], "url": hit["url"] if "said" in hit else None}
        for address in hit["images"] if enricher.allowed() else ():
            try:
                return found | {"image_sha256": enricher.picture_from(address, self.media), "image_url": hit["url"]}
            except Refused:
                continue                    # gone, too large, or of a kind that a browser can't show
        return found

    def _keep(self, row, status, found):
        """Fills what is empty. If there is an answer, what an earlier look-up filled goes first."""
        with self.db.write() as c:
            old = c.execute("SELECT * FROM %s WHERE id = ? AND key = ? AND url IS ? AND enrichment_status = 'wanted'" % row["tab"], (row["id"], row["key"], row["url"])).fetchone()
            if old is None:                 # deleted in the meantime, or it has a new name or page and its turn comes again
                return
            fields = {"enrichment_status": status}
            if status in ("found", "not_found"):
                gone = forget(old)
                have = {**dict(old), **gone}
                new = {k: v for k, v in found.items() if v not in EMPTY and k in have and have[k] in EMPTY and not (k == "image_url" and have["image_sha256"])}
                fields.update({**gone, **new, "found_json": json.dumps(new, ensure_ascii=False)})
                if "mcu_family" in fields:
                    fields["spelled"] = spelled("%s %s" % (old["name"], fields["mcu_family"] or ""))
            put(c, row["tab"], fields, row["id"])
            list_id = old["list_id"] if row["tab"] == "part_list_items" else None
        self.send({"t": "inventory", "parts": [] if list_id else [row["id"]], "lists": [list_id] if list_id else []})


# The verbs, f(call) -> dict

def read_file(call, text):
    path = call.path(text)
    if not path.is_file():
        raise Refused("not_found", "There is no file %s." % text, 404)
    if path.stat().st_size > MAX_FILE:
        raise Refused("too_large", "%s is larger than %d MB." % (text, MAX_FILE >> 20), 413)
    return path, path.read_bytes()


def upsert(call):
    a, inventory = call.args, call.app.inventory
    file = hashlib.sha256(read_file(call, a["file"])[1]).hexdigest() if "file" in a else None
    changes, problems = inventory.download(a["parts"], call.say)
    if a.get("look_up") and not enricher.allowed():
        problems.append({"field": "look_up", "message": "had no effect, because the user has turned off looking up parts on the web, in Settings", "level": "warning"})
    saved = inventory.save(changes, file, a.get("again", False), a.get("look_up", False))
    return {"parts": saved, **({"problems": problems} if problems else {})}


def read_apart(call, data, name):
    """-> what importers.main() finds in a file. That is a process of its own, because a file of a few KB can ask for hours and gigabytes."""
    with programs.start([sys.executable, "-m", "hardwire.importers", str(SECONDS), str(MEMORY)], cwd=pathlib.Path(__file__).resolve().parents[1], env=programs.environment(),
                        stdin=subprocess.PIPE, stdout=subprocess.PIPE) as p:
        call.on_stop(lambda: programs.stop(p))
        said, _ = p.communicate(json.dumps(name).encode() + b"\n" + data)
    call.on_stop(None)
    if p.returncode:
        programs.stop(p)                    # a program that it started may still be busy
        raise Refused("too_large", "This file takes too long or too much memory to read, so Hardwire stopped.", 413)
    found = json.loads(said)
    if "refused" in found:
        raise Refused(*found["refused"])
    return found


def take_in(call):
    a, inventory = call.args, call.app.inventory
    path, data = read_file(call, a["file"])
    name, id, at = a.get("name") or path.name, hashlib.sha256(data).hexdigest(), a.get("from", 0)
    call.say("Reading " + name[:80])
    found = read_apart(call, data, a.get("name", "") if "." in a.get("name", "") else path.name)
    parts, whole = found["parts"], found["text"]
    if not name.startswith(id):             # an attached file whose name nobody told
        parts = [{**p, "source_notes": "; ".join(filter(None, [p.get("source_notes"), name[:200]]))} for p in parts]
    most = a.get("limit", 40)
    if a.get("add"):
        if len(parts) > MOST:
            raise Refused("too_large", "%s has %d parts. Hardwire adds at most %d at once, so split it." % (name, len(parts), MOST), 413)
        if not parts:
            raise Refused("nothing_found", "Hardwire recognises no parts in %s. Call again without add to get its text, and add the parts with inventory_upsert." % name)
        if not call.last_step():            # else it could say that it was stopped, with the parts in
            return None
        call.tell()
        saved = inventory.save(parts, id, a.get("again", False))
        return {"total": len(saved), "parts": saved[:most], **({"note": found["note"]} if found["note"] else {})}
    answer = {"kind": found["kind"], "total": len(parts), "parts": parts[:most]}
    text, rest = documents.piece(whole, at, 2000 if parts and not at else 12000)
    more = {"text": text.strip(), "next": rest, "note": found["note"], "added_before": inventory.file(id)}
    if call.by == "user" or not whole.strip():              # an agent gets them as images, which is wasted on a file with text
        more["pictures"] = [call.app.media.add(base64.b64decode(p))["id"] for p in found["pictures"]]
    return answer | {k: v for k, v in more.items() if v}


def for_whom(call, sheet):
    """An agent knows the plan, so only the page gets what each line has to be"""
    return {"list": sheet if call.by == "user" else {**sheet, "items": [{k: v for k, v in line.items() if k != "need"} for line in sheet["items"]]}}


def show_lists(call):
    if "list" in call.args:
        return for_whom(call, call.app.inventory.lists(call.args["list"])[0])
    return {"lists": [{k: v for k, v in row.items() if k != "items"} for row in call.app.inventory.lists()]}


def save_list(call):
    return for_whom(call, call.app.inventory.save_list(call.by, call.session and call.session["id"], **call.args))


def write_export(call):
    """Into the project folder. A file that is there already stays; the new one gets a number."""
    if call.folder is None:
        raise Refused("invalid_arguments", "This writes into the folder of a chat, so it needs one.")
    a = call.args
    files = inventory_export.files(call.app.inventory, a.get("list"), a["format"], a.get("images", False))
    first = next(iter(files))
    stem, dot, ending = first.rpartition(".")
    place = lambda name: call.path(name, attached=False)       # refuses a name that leads out of the folder, for example because it is a link
    name = next(n for n in (stem + ("-%d" % i if i > 1 else "") + dot + ending for i in range(1, 10000)) if not place(n).exists())
    for target, data in [(place(name if path == first else path), data) for path, data in files.items()]:
        target.parent.mkdir(exist_ok=True)
        target.write_bytes(data)
    return {"file": str(call.folder / name), "images": len(files) - 1}


VERBS = {
    "inventory_search": lambda call: call.app.inventory.search(**call.args),
    "inventory_upsert": upsert,
    "inventory_remove": lambda call: {"removed": call.app.inventory.remove(**call.args)},
    "inventory_import": take_in,
    "list_show": show_lists,
    "list_save": save_list,
    "list_export": write_export,
}


def download_export(r):
    list_id, format = r.query.get("list"), r.query.get("format")
    if format not in inventory_export.FORMATS or list_id is not None and not re.fullmatch(r"\d{1,15}", list_id):
        raise Refused("invalid_arguments", "This address needs ?format=%s, and ?list= is the number of a list." % "|".join(inventory_export.FORMATS))
    files = inventory_export.files(r.app.inventory, list_id and int(list_id), format, r.query.get("images") == "1")
    return File(*inventory_export.one_file(files))


def count(r):
    """The lines that the build guide would save, as they would look then"""
    row = lambda i, item: {"id": i, "part_id": item.get("part"), "item_name": item.get("name", ""), "key": key(item.get("name", "")), "qty_needed": item.get("qty_needed", 1), "notes": "", "checked": 0,
                           "need_json": json.dumps(item["need"]) if "need" in item else None, **dict.fromkeys(("url", "datasheet_url", "image_sha256"))}
    return {"items": r.app.inventory.count([row(i, item) for i, item in enumerate(r.body["items"])], "project_bom")}


ROUTES = {"GET /api/inventory/export": download_export, "POST /api/inventory/count": count}


def start(app):
    app.inventory = Inventory(app.folder, app.media, app.send, lambda: app.settings()["look_up"])


def stop(app):
    app.inventory.close()
