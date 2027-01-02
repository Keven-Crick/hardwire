"""The two tools of an agent: find looks something up, run does something. The buttons on the page use the same verbs.

Every verb runs as a job in a thread of its own. The page follows jobs, the user can stop them, and a call that takes long comes
back with the job's id instead of its result.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import contextlib
import difflib
import itertools
import json
import math
import pathlib
import re
import threading
import time
import traceback

from . import boards, enricher, schema, skills, wiring
from .contract import Refused, is_far
from .media import PICTURES
from .store import now

LONGEST_CALL = 50                                   # seconds; agent programs give up on a tool after 60 or more
KEEP = 100                                          # ended jobs that wait can still ask for
MOST_SHOWN = 750_000                                # bytes of pictures in an answer to a CLI. Codex cuts it off after 1 MB, and then a picture is only letters
FINDS = "boards, board:<id>, parts, part:<type>, verb:<name>, skill:<name>, reg:<chip> <name>, rea:<tool>, or other words"
EMPTY = set("a all an and are at available board boards by can do does for from how i in into is it list make me my of on or part parts that the there this to virtual what which why with".split())      # say nothing in a search
INSIDE = ("arguments", "args", "input", "params", "parameters")        # where models put the fields of a verb


class Job:
    """A verb at work. Its code gets this object as call."""

    def __init__(self, app, id, verb, spec, args, chat, by):
        self.app, self.args, self.chat, self.by = app, args, chat, by
        self.session, self.folder = chat and chat.row, chat and pathlib.Path(chat.row["cwd"]).resolve()
        self.device = args.get("device")
        if not self.device and chat and verb not in ("probe", "helper") and "device" in spec["arguments"].get("properties", {}):
            self.device = app.board_of(chat)
        self.stopped, self.enough, self.ended = threading.Event(), threading.Event(), threading.Event()
        self.lock, self.cleanup, self.told = threading.Lock(), None, 0
        self.turn, self.read = chat and chat.turn, False        # the turn that wants it; whether an agent has got its end
        self.row = {"id": id, "verb": verb, "device": self.device, "session": chat and chat.id, "by": by, "state": "running",
                    "stoppable": bool(spec.get("stoppable")), "progress": None, "line": "", "started_at": now(), "ended_at": None}

    def tell(self, **changes):
        self.row.update(changes)
        self.app.send({"t": "job", "job": self.row})

    def say(self, line, progress=None):
        """Show the latest line of output, and how far it is in percent. Not every line gets out, so say as much as you like."""
        self.row.update(line=line.strip()[:300] or self.row["line"], progress=self.row["progress"] if progress is None else progress)
        if time.monotonic() - self.told > 0.1:
            self.told = time.monotonic()
            self.tell()

    def answer_now(self, result):
        """Let the caller go on with this, while the job continues in the background."""
        self.tell(result=result)
        self.enough.set()

    def path(self, text, attached=True):
        """A file in the folder of the chat or, unless attached is False, an attached file. Anything else is refused."""
        kept = re.fullmatch(r"/api/attachments/([0-9a-f]{64})", text) if attached else None
        if kept:
            file = self.app.media.find(kept[1])
            if file is None:
                raise Refused("not_found", "That file is not there any more. Attach it again.", 404)
            return file["path"]
        if self.folder is None:
            raise Refused("invalid_arguments", "A path needs a chat, because it is relative to the chat's folder.")
        if "\0" in text:
            raise Refused("invalid_arguments", "A path can't have a zero byte in it.")
        outside = Refused("invalid_arguments", "%s is outside the folder of this chat, %s." % (text, self.folder))
        if is_far(text, self.folder) and (not attached or is_far(text, self.app.media.folder)):
            raise outside
        path = (self.folder / text).resolve()       # follows links, so that none leads out of the folder
        if attached and self.session and not path.exists():
            told = [b for e in self.app.store.events(self.session["id"]) if e["kind"] == "prompt" for b in e["data"]["prompt"]]
            kept = next((b["uri"] for b in reversed(told) if b.get("name") == text and b.get("uri", "").startswith("/")), None)
            if kept:                                # an attached file, by the name that the user gave it
                return self.path(kept)
        if not path.is_relative_to(self.folder) and not (attached and path.is_relative_to(self.app.media.folder)):
            raise outside
        return path

    def new_path(self, field):
        """The file that a verb is going to make, as the caller named it. A file that is there already stays as it is."""
        path = self.path(self.args[field], attached=False)
        if path.exists():
            raise Refused("exists", "%s is there already. Choose another name." % path, 409, problems=[{"field": field, "message": "exists already"}])
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def on_stop(self, do):
        """do() is called when the user stops this job, or now if that has happened already. None: there is nothing to end any more."""
        with self.lock:
            self.cleanup = do
            stopped = self.stopped.is_set()
        if stopped and do:
            do()

    def stop(self):
        """-> False: it has ended, or can't be stopped safely"""
        with self.lock:
            if not self.row["stoppable"]:
                return False
            self.stopped.set()
            do = self.cleanup
        if do:
            do()
        return True

    def last_step(self):
        """From here on it can't be stopped any more. -> False: it has been stopped before"""
        with self.lock:
            self.row["stoppable"], self.cleanup = False, None
            return not self.stopped.is_set()

    def work(self, do):
        try:
            end = {"state": "done", "result": do(self) or {}}
        except Refused as e:
            end = {"state": "failed", "error": e.error}
        except Exception as e:
            traceback.print_exc()
            end = {"state": "failed", "error": {"code": "bug", "message": "Hardwire has a bug here: %s: %s" % (type(e).__name__, e)}}
        if not self.last_step():
            end = {"state": "cancelled"}
        self.tell(ended_at=now(), **end)
        self.ended.set()
        self.enough.set()
        with self.app.jobs.ending:
            self.app.jobs.ending.notify_all()
        if self.chat:
            self.chat.heard(self)


class Jobs:
    def __init__(self, app, contract, verbs):
        self.app, self.contract, self.verbs = app, contract, verbs
        self.rows, self.count, self.lock, self.ending = {}, {}, threading.Lock(), threading.Condition()       # ending: a job has ended
        odd = set(contract["verbs"]) ^ {*verbs, "wait"}
        if odd:
            raise ValueError("in the contract or in the code, but not in both: %s" % ", ".join(sorted(odd)))

    def start(self, chat, name, args, by):
        spec = self.check(name, args)
        with chat.lock if chat else contextlib.nullcontext():       # so that a stop finds this job, or this job the stop
            if chat and chat.stopping and by == "agent":
                raise Refused("cancelled", "The user has stopped this turn.", 409)
            with self.lock:
                self.count[name] = self.count.get(name, 0) + 1
                id = "%s-%d" % (name, self.count[name])
                job = self.rows[id] = Job(self.app, id, name, spec, args, chat, by)
                for old in [i for i, j in self.rows.items() if j.ended.is_set()][:-KEEP]:
                    del self.rows[old]
        job.tell()
        threading.Thread(target=job.work, args=(self.app.outside[name.partition(":")[0]].run if ":" in name else self.verbs[name],), daemon=True).start()
        return job

    def run(self, chat, name, args, by="agent"):
        """-> the job, ended or still running after LONGEST_CALL seconds"""
        if name != "wait":
            job = self.start(chat, name, args, by)
            job.enough.wait(LONGEST_CALL)
            return job
        self.check(name, args)
        jobs, turn = [self.get(id) for id in ([args["job"]] if isinstance(args["job"], str) else args["job"])], chat and chat.turn
        news = lambda: next((j for j in jobs if j.ended.is_set() and not j.read), None)
        with self.ending:                           # so that two calls for the same jobs don't get the same one
            self.ending.wait_for(lambda: news() or all(j.read for j in jobs), LONGEST_CALL)
            job = news() or next((j for j in jobs if not j.read), jobs[0])
            if job.ended.is_set() and chat and chat.has_read(job, turn):
                job.read = True
        return job

    def get(self, id):
        if id not in self.rows:
            raise Refused("not_found", "There is no job %s." % id, 404, problems=[{"field": "job", "message": "is not a job", "accepted": [i for i, j in self.rows.items() if not j.ended.is_set()]}])
        return self.rows[id]

    def cancel(self, id):
        job = self.get(id)
        if job.row["state"] == "running":
            if not job.stop():
                raise Refused("not_possible", "%s can't be stopped safely. It will end by itself." % id, 409)
            job.ended.wait(10)
        return job.row

    def stop(self, session, by=("agent",), but=()):
        """Stop what the agent of a chat has started, where that is safe -> the jobs that end now"""
        return [job for job in list(self.rows.values()) if job.row["session"] == session and job.by in by and job not in but and job.stop()]

    def left(self, session):
        """What the agent of a chat has started and stop left alone, such as a flash that is writing"""
        return [job for job in list(self.rows.values()) if job.row["session"] == session and job.by == "agent" and not job.row["stoppable"] and not job.ended.is_set()]

    def running(self):
        return [j.row for j in list(self.rows.values()) if not j.ended.is_set()]

    def check(self, name, args):
        """-> the verb's entry in the contract, or an error that says how to do it right"""
        program, _, tool = name.partition(":")
        if tool and program in self.app.outside:
            return self.app.outside[program].spec(tool)
        spec = self.contract["verbs"].get(name)
        if spec is None:
            close = ["%s:%s" % (p.id, name) for p in self.app.outside.values() if name in p.tools] or difflib.get_close_matches(name, self.contract["verbs"], 1, 0.8)
            raise Refused("invalid_arguments", "There is no verb %r." % name, problems=[{"field": "name", "message": "is not a verb", "accepted": list(self.contract["verbs"])}],
                          fix={"name": close[0], "arguments": args} if close else None)
        wrong = schema.problems(args, spec["arguments"], self.contract)
        if wrong:
            better = mend(args, spec["arguments"], self.contract) if isinstance(args, dict) else None
            raise Refused("invalid_arguments", "%s: %s" % (name, "; ".join("%(field)s %(message)s" % p for p in wrong)), problems=wrong,
                          fix={"name": name, "arguments": better} if better else None)
        return spec

    # the tools as an agent sees them

    def meant(self, call):
        """What a call of run means -> (verb, its fields, whether that is a guess). One that is clear runs, however it is written. To send it
        back for its form would cost a turn, and a small model its thread."""
        (name, fields), guess = unwrap(call), False
        if not isinstance(name, str):
            raise Refused("invalid_arguments", "run needs the name of a verb.", problems=[{"field": "name", "message": "is missing", "accepted": list(self.contract["verbs"])}])
        name = name.removeprefix("verb:")
        for _ in range(2):                          # the name of the verb can be slightly off, and then those of its fields
            try:
                self.check(name, fields)
                break
            except Refused as e:
                if "fix" not in e.error:
                    raise
                name, fields, guess = e.error["fix"]["name"], e.error["fix"]["arguments"], True
        right = {"name": name, "arguments": fields}
        if (name in ("erase", "inventory_remove") or name == "fuses" and "burn" in fields or name == "debug" and fields.get("action") == "write") and call != right:
            raise Refused("invalid_arguments", "%s can't be undone, so nothing is guessed here. If you mean it, send exactly this." % name, fix=right)
        return name, fields, guess

    def call(self, chat, tool, args):
        """-> MCP content blocks"""
        if tool == "find":
            words = [v for v in args.values() if isinstance(v, str)]
            query = args.get("query", words[0] if len(words) == 1 else None)
            if not isinstance(query, str):
                raise Refused("invalid_arguments", "find takes one text, query.", problems=[{"field": "query", "message": "is missing", "accepted": FINDS}])
            return [{"type": "text", "text": self.find(chat, query.strip())}]
        if tool in self.contract["verbs"]:          # some models take a verb for a tool
            tool, args = "run", {"name": tool, "arguments": args}
        if tool != "run":
            raise Refused("invalid_arguments", "The tools are find and run.")
        name, fields, guess = self.meant(args)
        row = self.run(chat, name, fields).row
        about = {**({"ran": {"name": name, "arguments": fields}} if guess else {}), **({"job": row["id"]} if name == "wait" else {})}
        if row["state"] == "running":
            again = fields if name == "wait" else {"job": row["id"]}
            so_far = {**about, "job": row["id"], "state": "running", "line": row["line"], "next": {"name": "wait", "arguments": again}, **row.get("result", {})}
            return [{"type": "text", "text": short(so_far)}]
        if row["state"] == "cancelled":
            raise Refused("cancelled", "The user stopped %s." % row["id"], **about)
        if row["state"] == "failed":
            raise Refused(row["error"]["code"], row["error"]["message"], **about, **{k: v for k, v in row["error"].items() if k not in ("code", "message")})
        result = {**about, **row["result"]}
        shown = [{"type": "image", "mimeType": "image/png", "data": result.pop("png")}] if "png" in result else []
        ids, urls = result.get("pictures", []), result.pop("picture_urls", [])
        if urls:                # each stands above its picture. An agent that has to count them takes the wrong one
            del result["pictures"]
        room, large = MOST_SHOWN if self.app.agents.rows.get(chat.row["agent"], {"kind": "cli"})["kind"] == "cli" else math.inf, []        # a guest can be a program that isn't in there
        for id, url in itertools.zip_longest(ids, urls):
            file = self.app.media.find(id)
            if file and file["mime"] in PICTURES.values():
                if file["size"] > room:
                    large.append("%s (%s)" % (file["path"], url) if url else str(file["path"]))
                    continue
                room -= file["size"]
                shown += [*([{"type": "text", "text": url}] if url else []), {"type": "image", "mimeType": file["mime"], "data": base64.b64encode(file["path"].read_bytes()).decode()}]
        if large:
            result["note"] = (result.get("note", "") + " Too large for this answer: %s. A photo that the user has attached you have seen in the message. Open the others." % ", ".join(large)).strip()
        return [*shown, {"type": "text", "text": short(result)}]

    def find(self, chat, query):
        outside = "|".join(self.app.outside)
        several = re.split(r"[\s,;]+(?=(?:board|part|verb|skill|reg|%s):)" % outside, query)
        if several[1:]:
            answers, errors = [], []
            for one in several:
                try:
                    answers.append(self.find(chat, one))
                except Refused as e:
                    errors.append(e)
                    answers.append("%s: %s" % (one, e))
            if len(errors) == len(several):
                raise errors[0]
            return "\n\n".join(answers)
        there = re.fullmatch(r"(%s)\b[\s:]*(.*)" % outside, query, re.I | re.S)
        if there:
            return self.app.outside[there[1].lower()].find(there[2].strip(), chat)
        kind, _, rest = query.partition(":")
        kind, rest = kind.strip().lower(), rest.strip()
        said = set() if rest else set(re.findall(r"\w+", kind))
        wired = {k: t for k, t in wiring.TYPES.items() if k not in boards.all() and k != "board"}           # what has no card, because nobody programs it with Hardwire: all parts, and a Raspberry Pi
        if kind == "board" and not rest or "boards" in said <= EMPTY:           # which boards are there? But not: which board is this?
            return "%s\n- only to wire, because Hardwire can't program them: %s" % (boards.listing(self.app), ", ".join("part:" + k for k, t in wired.items() if t["kind"] == "board"))
        if kind == "part" and not rest or "parts" in said <= EMPTY:
            return wiring.listing()
        if kind == "board":
            try:
                board = boards.find(rest)
            except Refused as e:                    # agents took the similar one for it, and told the user the pins of another board
                only = next((k for k, t in wired.items() if t["kind"] == "board" and re.search(t["called"], rest.lower())), None)
                if only:
                    return self.find(chat, "part:" + only)
                known = enricher.known_boards(re.sub(r"[()\[\],;|]| [-\u2013] ", " ", rest))            # each word counts here, also one in brackets
                if len(known) != 1 or known[0][1]:
                    others = "".join(" %s is not the %s." % (b["id"], " ".join(more)) for b, more, _ in known if more)
                    raise Refused("not_found", str(e) + others, 404, problems=e.error["problems"], fix={"name": "lookup", "arguments": {"query": rest[:200]}})
                board = known[0][0]                 # it says nothing else: ESP32-S3-DevKitC-1 v1.1
            return boards.card(self.app, board, chat)
        if kind == "part":
            known = wiring.explain(re.split(r"[\s,]+", rest))
            return short({**known.pop("types"), **known})
        if kind == "verb":
            names = re.split(r"[\s,]+", rest)          # agents like to add what they want to do with it
            return "\n\n".join(map(self.explain, [n for n in names if n in self.contract["verbs"]] or names[:1]))
        if kind == "skill":
            return skills.open_skill(*(part.strip() for part in rest.split("/", 1)))
        if kind == "reg":
            return skills.open_registers(*(re.split(r"[\s/]+", rest, maxsplit=1) + [""])[:2])
        word = query.lower()                        # the exact name of something opens it
        exact = [b for b in boards.all().values() if word in (b["id"], b["name"].lower(), *(a.lower() for a in b.get("aliases", [])))]
        if len(exact) == 1:
            return boards.card(self.app, exact[0], chat)
        if word in self.contract["verbs"]:
            return self.explain(word)
        if word in skills.skills():
            return skills.open_skill(word)
        if page := re.search(r"https?://[^\s<>\"]+[^\s<>\".,;:!?)]|\bB0[A-Z0-9]{8}\b", query):            # or a product on Amazon. With only the card, an agent asked ten times for the same thing
            return "find only knows what is in Hardwire. This is on the web, so call run with %s\n\n%s" % (short({"name": "lookup", "arguments": {"url" if page[0][:4] == "http" else "asin": page[0]}}), self.explain("lookup"))
        rows = [("board:" + b["id"], b["name"], " ".join([b["chip"], b["vendor"], *b.get("aliases", []), *b["facts"], *(["display touch" if "touch" in b["screen"] else "display"] if b.get("screen") else [])]))
                for b in boards.all().values()]
        rows += [("verb:" + n, v.get("hint", ""), v["does"]) for n, v in self.contract["verbs"].items()]
        rows += [("skill:" + n, s["title"], s["when"]) for n, s in skills.skills().items()]
        rows += [("skill:%s/%s" % (n, id), part["title"], "") for n, s in skills.skills().items() for id, part in s["sections"].items()]
        parts = [("part:" + k, t["name"], " ".join([t.get("chip", ""), *t.get("about", ()), *(t.get("planning") or ())])) for k, t in wired.items()]
        others = {"board:" + b["id"]: variant for b, _, variant in enricher.known_boards(query)}
        best, note = ["%s  %s" % (ref, name) + (", not the " + others[ref] if others.get(ref) else "") for ref, name in rank(query, rows, 12) + rank(query, parts, 8)], []
        for program in self.app.outside.values():
            try:
                best += program.beside(query)
            except Refused as e:
                note.append("%s could help with this, but: %s %s" % (program.name, e, e.error.get("get", "")))
        if not best and not note:
            raise Refused("not_found", "Nothing matches %r." % query, 404, problems=[{"field": "query", "message": "matches nothing", "accepted": FINDS}])
        if best and not best[0].startswith("verb:lookup "):         # agents took this for a search of the web, and what it lacks they made up
            best = [row for row in best if not row.startswith("verb:lookup ")]
            best.append("verb:lookup  None of these is exactly it? Then Hardwire doesn't have it, but this finds it on the web: pages, PDFs and source files of its maker")
        return "\n".join([*(["Open one of these with find:", *best] if best else []), *note])

    def explain(self, name):
        spec = self.contract["verbs"].get(name)
        if spec is None:
            raise Refused("not_found", "There is no verb %r." % name, 404, problems=[{"field": "query", "message": "is not a verb", "accepted": list(self.contract["verbs"])}])
        here = ["Models here: " + short(self.app.agents.models())] if name == "helper" else []
        return "\n".join(["%s: %s" % (name, spec["does"]), *(self.fields(spec["arguments"]) or ["No fields."]), "Returns " + spec["returns"], *here])

    def fields(self, rule, indent=""):
        """A line for each field of an object. The fields of what is in it follow, further in."""
        lines, must = [], rule.get("required", [])
        for name, field in rule.get("properties", {}).items():
            field, kinds = schema.follow(field, self.contract), []
            about, most = field.get("description", ""), ""
            if field.get("maxItems", 100) < 100:    # larger limits are out of reach for a call
                most = ", up to %d" % field["maxItems"]
            while "items" in field:
                kinds.append("array of")
                field = schema.follow(field["items"], self.contract)
            kind = field.get("type", "")
            kinds.append("one of " + ", ".join(map(str, field["enum"])) if "enum" in field else kind if isinstance(kind, str) else " or ".join(kind))
            if not most and field.get("maxLength", 1000) < 500:
                most = ", up to %d characters" % field["maxLength"]
            lines.append("%s- %s (%s%s%s) %s" % (indent, name, "required, " if name in must else "", " ".join(kinds), most, about or field.get("description", "")))
            lines += self.fields(field, indent + "  ")
        return lines


def unwrap(call):
    """A call of run as a model wrote it -> (name of the verb, its fields). {"name": "build", "path": "blink"} says the same as the right way,
    and so do other words for arguments, arguments as text, and {"arguments": {"name": "build", "path": "blink"}}."""
    fields = {}
    for key, value in call.items():
        if key in INSIDE and isinstance(value, str) and (key == "arguments" or value.lstrip().startswith("{")):
            try:
                value = json.loads(value or "{}")
            except json.JSONDecodeError as e:
                raise Refused("invalid_arguments", "%s is not valid JSON. %s, right after: %s" % (key, e.msg, e.doc[max(0, e.pos - 60):e.pos]), problems=[{"field": key, "message": "is not valid JSON"}])
        if key == "name" or key == "arguments" and value is None:
            continue
        inside = key in INSIDE and isinstance(value, dict)
        if inside and call.get("name") is None:
            return unwrap({**{k: v for k, v in call.items() if k not in (key, "name")}, **value})
        for field, given in (value if inside else {key: value}).items():
            if fields.setdefault(field, given) != given:
                raise Refused("invalid_arguments", "%s is there twice, with two values." % field, problems=[{"field": field, "message": "is there twice"}])
    return call.get("name"), fields


def short(result):
    """JSON for a model, without the spaces that it would pay for"""
    return json.dumps(result, ensure_ascii=False, separators=(",", ":"))


def rank(query, rows, most):
    """rows: (reference, name, more text) -> the (reference, name) that fit the words of query, best first. A word that fits only a few of them
    says more than one that fits many, such as arduino."""
    words = list(dict.fromkeys(re.findall(r"[a-z0-9]+", query.lower())))
    # without verb: and so on in front, because such a word would fit every one of them
    texts, points = [((ref.split(":", 1)[-1] + " " + name).lower(), more.lower()) for ref, name, more in rows], [0] * len(rows)
    for word in [w for w in words if w not in EMPTY and w[1:]] or words:
        starts = re.compile("(?<![a-z0-9])" + wiring.either(word))
        fits = [3 * bool(starts.search(name)) + bool(starts.search(more)) for name, more in texts]
        rare = math.log((len(rows) + 1) / (sum(map(bool, fits)) or 1))
        points = [p + n * rare for p, n in zip(points, fits)]
    best = sorted((i for i, p in enumerate(points) if p), key=lambda i: -points[i])
    return [rows[i][:2] for i in best[:most]]


def mend(args, rule, root):
    """A corrected copy, if only a name or a type is slightly off. Else None."""
    known, out = rule.get("properties", {}), {}
    for field, value in args.items():
        if field not in known:
            field = next(iter(difflib.get_close_matches(field, known, 1, 0.7)), "device" if field == "board" and "device" in known else None)
            if field is None:
                return None
        want = known[field]
        if value is None and schema.problems(None, want, root):         # some models send every field, and null for those that they don't use
            continue
        if isinstance(value, str) and want.get("type") in ("integer", "number") and re.fullmatch(r"-?\d+(\.\d+)?", value):
            value = float(value) if "." in value else int(value)
        if isinstance(value, str) and "enum" in want and value not in want["enum"]:
            value = next(iter(difflib.get_close_matches(value.lower(), map(str, want["enum"]), 1, 0.7)), value)
        out[field] = value
    return None if schema.problems(out, rule, root) else out
