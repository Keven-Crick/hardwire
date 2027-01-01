"""One chat: its agent program, the messages that wait, the questions to the user, and its log.

Work is done in order by one thread, which exists only while there is work.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import collections
import contextlib
import dataclasses
import functools
import re
import secrets
import threading
import traceback

from . import bench
from .acp import SIGN_IN_NEEDED, STEER, plain
from .contract import Refused
from .media import PICTURES
from .rpc import RpcError
from .store import now

BRIEF = """You are working in Hardwire, a local workbench for microcontroller boards. The tools find and run do everything with a board.
What the user leaves open, such as the parts, you choose, and say what you chose. find("parts") lists those that can be shown and tried here.
If parts get connected to the board, keep run("wiring") and the program the same. The user sees the plan in 3D and as a build guide, so \
don't repeat it. The virtual board uses its parts and ids.
For sensor drivers, find("skill:sensor-driver") covers timing, checks and tests. Prefer the manufacturer's driver when it fits.
After changing firmware, use run("build") for the intended board when the task allows. Fix compiler errors and rebuild the same target. \
Stop if the same error persists after two fixes. Say what compiled and what you actually tested. A build alone never calls for a flash.
After a flash, check the result with monitor or screenshot and tell the user what you saw. A board called sim:... is virtual but runs the \
real firmware; say when a result comes from it."""
TERMINAL = """
If a program to build or flash is missing, the answer says how to get it. If that is a command, tell the user what you install and run it \
in the terminal, instead of working around it. If it is an address, ask the user first.
For a new device or an unfamiliar part, find("skill:github-leapfrog") shows how to start from an open-source project."""      # for agents that have one
OWNED = """
The user has entered which parts they own, %d so far. run("inventory_search") lists them. Build with those where you can, and name what would \
have to be bought."""
HELPER = """You are a helper in Hardwire, a local workbench for microcontroller boards. The tools find and run do everything with a board. \
Your last message goes to the agent that gave you this task, not to the user. Other helpers may work in the same folder, so change only \
what your task gives you. A board called sim:... is virtual; say when a result comes from it."""
ALOUD = "\n(The user said this aloud and will hear your answer: keep it short and plain, without tables or code.)"
UNNAMED = "New chat"
POLITE = re.compile(r"^(?:(?:hi|hey|hello|ok|okay|so|please)(?: there)?\b[\s,:-]*|(?:can|could|would|will) you\s+|i(?:['’]d like| would like| want| need)(?: you)?(?: to)?\s+|(?:help me|let['’]?s)\s+(?:to\s+)?)+"
                    r"|[\s,]*\b(?:please|thanks|thank you)$", re.I)
LOOSE = re.compile(r"(?:[\s,;:-]+(?:an?|the|my|and|or|but|so|with|to|of|for|from|on|in|into|at|by|that|which|what|when|how))*[\s,;:-]*$", re.I)      # no name ends like that
PATIENCE = 30                                       # seconds until an agent that ignores a cancel is ended
LONGEST_STORY = 16000


def text_of(blocks):
    return " ".join(b["text"].strip() if b.get("type") == "text" else b.get("name") or "a file" for b in blocks)


def short(text, longest):
    line = " ".join(text.split())
    return line if len(line) <= longest else line[:longest].rsplit(" ", 1)[0].rstrip(",.;:") + " ..."


def name_of(blocks, longest=48):
    """A name for a chat from its first message: what its first sentence asks for, without a greeting, links and code. Without words, its files. -> None: it says nothing yet"""
    said = " ".join(b["text"] for b in blocks if b["type"] == "text")[:4000]         # a whole log may stand there
    if not said.strip():
        return short(text_of(blocks), longest)
    for sentence in re.split(r"[.!?]+(?=\s|$)|\n", re.sub(r"```.*?(?:```|\Z)|https?://\S+|[`*]|(?<!\S)@|^[ \t]*[#>-]+", " ", said, flags=re.S | re.M)):
        name = POLITE.sub("", " ".join(sentence.split()))
        if len(name) > longest:                     # its main clause, or as many words as there is room for
            clause = re.split(r",\s+(?=(?:and|but|so|then|with|using|where|which|while)\b)|\s+[–—-]\s+|[;:(]\s", name)[0]
            name = LOOSE.sub("", clause if 12 <= len(clause) <= longest else name[:longest + 1].rsplit(" ", 1)[0])
        if re.search(r"\w\w", name):
            return name[:1].upper() + name[1:longest]
    return None


def told(job):
    """How a helper ended, for the agent that started it"""
    helper, row = 'Your helper "%s"' % job.args["title"], job.row
    if row["state"] == "failed":
        return "%s failed: %s" % (helper, row["error"]["message"])
    said = row.get("result", {})                    # the user can stop the job, or the helper itself
    how = "has answered:" if row["state"] == "done" and "stopped" not in said else "was stopped (%s). It said last:" % said.get("stopped", "cancelled")
    return "%s %s\n%s" % (helper, how, said.get("answer") or "(nothing)")


def choices(option):
    """The values of an ACP option, which can come in groups -> {value: name}"""
    flat = [o for entry in option.get("options") or [] for o in entry.get("options") or [entry]]
    return {o["value"]: o.get("name") or o["value"] for o in flat if "value" in o}


@dataclasses.dataclass(eq=False)
class Message:
    """What the user has written, as long as it waits. The agent can have it already, to take it in after its step; until it says so, it still waits."""
    blocks: list
    id: str = dataclasses.field(default_factory=lambda: secrets.token_hex(4))
    turn: object = None                             # the last turn that it was offered to
    asked: int | None = None                        # number of that question
    answered: threading.Event = dataclasses.field(default_factory=threading.Event)


class Chat:
    def __init__(self, app, row, kept=None):
        """row is what the page sees. kept is what only Hardwire needs: the agent's own session id, whether it knows the brief,
        the options the user chose, who named the chat, whether somebody has picked its board, and what the agent last heard about the boards and the user's desk."""
        self.app, self.row, self.id, self.lock = app, {"archived": False, "steers": False, **row}, row["id"], threading.RLock()
        self.kept = {"acp": None, "briefed": False, "config": {}, "named": None, "picked": row["target"] is not None, "boards": None, "bench": "", **(kept or {})}
        if self.kept["named"] is None:
            self.row["title"] = UNNAMED
        self.token = secrets.token_urlsafe(24)      # for this chat's agent at /mcp
        self.pages, self.work, self.busy, self.worker, self.stopper = {}, collections.deque(), False, None, None       # pages: a dict, because the order counts
        self.agent, self.sees, self.deaf, self.options = None, False, False, []
        self.turn, self.stopping, self.words, self.after = None, False, [], []        # after: called once, when this chat is done
        self.at_work, self.went_on = None, []       # the turn that the agent has got; what a stop could not end, for the agent to hear
        self.helpers = []                           # jobs of the helpers it started whose end it hasn't heard yet. Until then it isn't done
        self.questions, self.inner, self.gone, self.offered = {}, {}, False, None
        self.ears = []                              # who else hears the log as it grows, f(message): a voice call

    # the log and the sidebar row

    def log(self, kind, data):
        with self.lock:
            if self.gone:                           # deleted, or Hardwire is ending
                return {"seq": 0, "at": now()}
            message = self.app.store.append(self.id, kind, data)
            for tell in [*(page.send for page in self.pages), *self.ears]:
                tell(message)
            return message

    def talked(self, who, text):
        """The user (who: user) or Hardwire's live voice (voice) has said this in a call. The agent hears of it with the next message."""
        with self.lock:
            self.log("voice", {"who": who, "text": text})
            self.kept["talk"] = [*(self.kept.get("talk") or [])[-30:], "%s: %s" % ("The user" if who == "user" else "The voice", text)]
            self.show()

    def show(self, **changes):
        with self.lock:
            if self.gone:
                return
            queued = [{"id": m.id, "text": short(text_of(m.blocks), 400)} for kind, m in self.work if kind == "prompt"]
            self.row.update({"updated_at": now(), **changes, "queued": queued})
            self.app.store.save_session({**self.row, "kept": self.kept})
            self.app.send({"t": "session", "session": self.row})

    def open(self, page, after):
        with self.lock:                             # so that nothing is missed or sent twice in between
            for message in self.app.store.events(self.id, after):
                page.send(message)
            self.pages.pop(page, None)
            self.pages[page] = True                 # the page that opened the chat last runs its virtual board

    def leave(self, page):
        with self.lock:
            self.pages.pop(page, None)

    # work

    def prompt(self, blocks, now=False):
        """During a turn the agent takes it in after its step, or else it waits for the end. now: it stops the turn and comes before the messages that wait."""
        if not self.row["can_prompt"]:
            raise Refused("not_possible", "This agent runs inside another program. You can read along, but not write to it.", 409)
        for b in blocks:
            if b["type"] == "resource_link" and b.get("uri", "").startswith("/") and not self.app.media.find(b["uri"].rsplit("/", 1)[1]):
                raise Refused("not_found", "The attached file %s is not there any more. Attach it again." % (b.get("name") or b["uri"]), 404)
        self.row["archived"] = False                # whoever writes to it wants it back
        message = Message(blocks)
        with self.lock:
            now = now and self.busy                 # else there is nothing to stop
            self.add("prompt", message)
            if now:
                self.send_now(message.id)
        if not now:
            self._steer()

    def _waiting(self, id):
        with self.lock:
            message = next((m for kind, m in self.work if kind == "prompt" and m.id == id), None)
            if message is None:
                raise Refused("not_found", "The agent has this message already.", 409)
            return message

    def send_now(self, id):
        """Stop the turn, and send this one before the others that wait."""
        with self.lock:
            first = ("prompt", self._waiting(id))
            self.work.remove(first)
            self.work = collections.deque([*(w for w in self.work if w[0] != "prompt"), first, *(w for w in self.work if w[0] == "prompt")])
            if self.turn is not None:
                self.cancel()
            self.show()

    def take_back(self, id):
        """-> what was in it"""
        while True:
            with self.lock:
                message, agent = self._waiting(id), self.agent
                asked = message.asked
                if asked is None or message.answered.is_set():      # the agent doesn't have it, and can't get it while we hold the lock
                    self.work.remove(("prompt", message))
                    self.show()
                    return message.blocks
            if agent:
                with contextlib.suppress(Refused):  # it has just ended
                    agent.tell("$/cancel_request", {"requestId": asked})
            if not message.answered.wait(5):
                raise Refused("busy", "The agent is just taking this message in.", 409)

    def _steer(self):
        """Offer what waits to the agent at work, if it takes messages in during a turn. Behind another change, such as of the model, a message waits for that.
        A command such as /compact waits too, because agents know it only at the beginning of a turn."""
        offers = []
        with self.lock:
            if not self.row["steers"] or self.stopping or self.turn is None or self.at_work is not self.turn:
                return
            for kind, m in self.work:
                if kind != "answers" and (kind != "prompt" or any(b["type"] == "text" and b["text"].startswith("/") for b in m.blocks)):
                    break
                if kind == "prompt" and m.turn is not self.turn:
                    m.turn, m.asked = self.turn, None
                    m.answered.clear()
                    offers.append(m)
            agent, acp = self.agent, self.kept["acp"]

        def asked(m, id):
            with self.lock:                         # at once, so that take_back finds it either still here or already asked
                self._waiting(m.id).asked = id
        for m in offers:                            # without the lock: the agent may not read on before we have heard what it says
            question = {"sessionId": acp, "prompt": self._for_agent(m.blocks), "_meta": {"steering": {"idleBehavior": "promptRequired"}}}
            try:
                agent.later(STEER, question, functools.partial(self._steered, m), functools.partial(asked, m))
            except Refused:                         # the user has taken it back, or the agent has just ended
                m.answered.set()

    def _steered(self, message, answer):
        """The agent has taken it in, at this point of its work. Or it can't, and the message waits for the end of the turn."""
        with self.lock:
            if ((answer or {}).get("result") or {}).get("outcome") == "injected":
                self.work = collections.deque(w for w in self.work if w[1] is not message)
                self.words = []
                self._note(message.blocks, "user")
                self.show()
            message.answered.set()

    def _at_work(self, _):
        """The agent has got the prompt. What the user said while it was on its way comes after it."""
        with self.lock:
            self.at_work, stopped, agent = self.turn, self.stopping, self.agent
        if stopped and agent:
            with contextlib.suppress(Refused):      # it has just ended, which is as good
                agent.tell("session/cancel", {"sessionId": self.kept["acp"]})
        self._steer()

    def add(self, kind, value=None, first=False):
        with self.lock:
            (self.work.appendleft if first else self.work.append)((kind, value))
            if not self.busy:
                self.busy, self.worker = True, threading.Thread(target=self._work, daemon=True)
                self.worker.start()
            elif kind == "prompt":
                self.show()

    def _work(self):
        while True:
            if self.stopper:
                self.stopper.join()                 # nothing of a stopped turn is left when the next one begins
            with self.lock:
                if self.gone or not self.work:
                    self.busy = False
                    return
                kind, value = self.work.popleft()
                if kind in ("prompt", "task", "answers"):       # the turn begins here, so that a stop finds it from now on
                    self.turn, self.stopping, self.words = object(), False, []
            try:
                getattr(self, "_" + kind)(value.blocks if kind == "prompt" else value)
            except (Refused, RpcError) as e:
                self._failed(e, kind)
            except Exception as e:
                traceback.print_exc()
                self._failed(Refused("bug", "Hardwire has a bug here: %s: %s" % (type(e).__name__, e)), kind)

    def depth(self):
        """How many chats are above this one"""
        above = self.app.chats.get(self.row["parent"])
        return above.depth() + 1 if above else 0

    def waits_for(self, job):
        """This helper will answer this chat. -> False: the turn that wants it was stopped or is over"""
        with self.lock:
            if self.gone or self.stopping or self.turn != job.turn:
                return False
            self.helpers.append(job)
            return True

    def heard(self, job):
        """A job of this chat has ended. The answer of a helper wakes the agent, unless wait takes it first or the user has stopped the agent."""
        with self.lock:
            if job in self.helpers and not self.app.ended.is_set():
                self.add("answers")

    def has_read(self, job, turn):
        """wait returns the end of this job to the turn that asked. -> False: that one is over, so nobody reads it"""
        with self.lock:
            if turn is None or self.turn != turn:
                return False
            self.helpers = [j for j in self.helpers if j is not job]
            return True

    def _answers(self, _):
        """Those that came during a turn, or while this waited, go to the agent as one message, with a block for each."""
        with self.lock:
            done = [j for j in self.helpers if j.ended.is_set()]
            self.helpers = [j for j in self.helpers if j not in done]
            if not done and not self.stopping:      # wait has taken them already
                self.turn = None
                return
        for job in done:
            job.read = True
        self._prompt([{"type": "text", "text": told(j)} for j in done], "helpers") if done else self._stopped()

    def _task(self, blocks):
        self._prompt(blocks, "agent")

    def _stopped(self, _=None):
        self._end("stop", {"stopReason": "cancelled"})

    def _start(self, _):
        self.show(activity="Starting " + self.app.agents.get(self.row["agent"])["name"])
        self._ready()
        self.show(activity="")

    def _agent(self, id):
        if self.agent:
            self.agent.stop()
            self.agent = None
        self.kept.update(acp=None, briefed=False, config={})
        self.log("agent", {"agent": id, "name": self.app.agents.get(id)["name"]})
        self.show(agent=id, model=None, effort=None)
        self._start(None)

    def _config(self, wish):
        self._ready()
        id, value = wish
        option = next((o for o in self.options if o["id"] == id), None)
        if option is None or value not in choices(option):
            raise Refused("invalid_arguments", "%s does not offer that." % self.app.agents.get(self.row["agent"])["name"])
        self._set(option, value)
        self.kept["config"][id] = value
        self.show()

    def _set(self, option, value):
        if option.get("currentValue") != value:
            answer = self.agent.call("session/set_config_option", {"sessionId": self.kept["acp"], "configId": option["id"], "value": value}, 60)
            if answer.get("configOptions"):
                self._update({"sessionUpdate": "config_option_update", "configOptions": answer["configOptions"]})

    def _prompt(self, blocks, sender="user"):
        with self.lock:
            boards = self.app.situation(self.app.board_of(self))
            news = None if boards == self.kept["boards"] else boards
            self.kept["boards"] = boards
            entry = self._note(blocks, sender, news)
            went_on, self.went_on = self.went_on, []
        if not self._may_begin(sender):
            return self._stopped()
        self._ready()
        owned = self.app.inventory.owned()
        brief = HELPER if self.row["parent"] else BRIEF + (OWNED % owned if owned else "") + (TERMINAL if self.app.agents.get(self.row["agent"])["kind"] == "cli" else "")
        first = [] if self.kept["briefed"] else [brief, self._story(entry["seq"])]
        desk = bench.words(self.app.settings()["bench"])
        talk, self.kept["talk"] = self.kept.get("talk"), None
        since = "(Since then the user has talked with Hardwire's voice:\n%s)" % "\n".join(talk) if talk and not first else None        # at first it is in the story
        blocks = [*({"type": "text", "text": t} for t in [*first, *went_on, since, desk if first or desk != self.kept["bench"] else None, news or (boards if first else None)] if t), *self._for_agent(blocks)]
        self.kept["bench"] = desk
        self.kept["briefed"] = True
        reason = "cancelled"
        if not self.stopping:
            reason = self.agent.call("session/prompt", {"sessionId": self.kept["acp"], "prompt": blocks}, asked=self._at_work).get("stopReason", "end_turn")
        self._end("stop", {"stopReason": reason})

    def _note(self, blocks, sender, news=None):
        """The agent gets this message now. The first one names the chat."""
        entry = self.log("prompt", {"prompt": blocks, "context": news, "from": sender})
        name = name_of(blocks) if self.kept["named"] is None and sender == "user" else None
        if name:
            self.kept["named"], self.row["title"] = "start", name
        return entry

    def _may_begin(self, sender):
        """Only so many helpers work at once; the next one waits here. What the user writes never waits. -> False: it was stopped meanwhile"""
        with self.app.line:
            if self.row["parent"] and sender != "user" and not self.app.room(self):
                self.show(status="waiting", activity="")
                self.app.line.wait_for(lambda: self.stopping or self.app.room(self))
            if not self.stopping:
                self.show(status="working", activity="", turn_started_at=now())
            return not self.stopping

    def _for_agent(self, blocks):
        """The user's message as ACP content. A picture goes along as a picture if the agent can see, any other file as its path."""
        out = []
        for b in blocks:
            if b["type"] == "text":
                out.append({"type": "text", "text": b["text"] + (ALOUD if b.get("voice") == "aloud" else "")})
                continue
            file = self.app.media.find(b["uri"].rsplit("/", 1)[1]) if b["uri"].startswith("/") else None
            name, seen = b.get("name") or b["uri"].rsplit("/", 1)[1], file and self.app.media.find((b.get("small") or "").rpartition("/")[2]) or file
            if seen and self.sees and seen["mime"] in PICTURES.values():
                out += [{"type": "image", "mimeType": seen["mime"], "data": base64.b64encode(seen["path"].read_bytes()).decode()},
                        {"type": "text", "text": "(The picture above is %sthe attached file %s, %s)" % ("" if seen is file else "a smaller copy of ", name, file["path"])}]
            else:
                out.append({"type": "resource_link", "name": name, "uri": file["path"].as_uri() if file else b["uri"], **({"mimeType": file["mime"]} if file else {})})
        return out

    def _story(self, before):
        """The chat so far in plain sentences, for an agent that was not there. If it is long, the beginning is cut."""
        parts, said = [], []
        for e in self.app.store.events(self.id):
            update = e["data"] if e["kind"] == "acp" else {}
            kind = update.get("sessionUpdate")
            if kind == "agent_message_chunk":
                said.append((update.get("content") or {}).get("text") or "")
            elif said and (e["kind"] != "acp" or kind == "tool_call"):
                parts.append("The agent answered: " + "".join(said).strip())
                said = []
            if e["seq"] == before:
                break
            if e["kind"] == "prompt":
                parts.append({"agent": "The task was: ", "helpers": ""}.get(e["data"].get("from"), "The user wrote: ") + text_of(e["data"]["prompt"]))
            elif e["kind"] == "voice":
                parts.append("%s: %s" % ("The user said aloud" if e["data"]["who"] == "user" else "Hardwire's voice answered", e["data"]["text"]))
            elif kind == "tool_call":
                parts.append("The agent used a tool: %s." % short(update.get("title") or "", 200))
        if not parts:
            return None
        story = "\n".join(parts)
        if len(story) > LONGEST_STORY:
            story = "(The beginning is left out.)\n" + story[-LONGEST_STORY:].split("\n", 1)[-1]
        return "Another agent worked on this chat before you. This is what happened, in short:\n\n%s\n\nThe user's next message follows." % story

    # the agent program

    def _ready(self):
        """Start the agent program and open its session, or continue the one it had."""
        if self.agent and not self.agent.ended:
            return
        name = self.app.agents.get(self.row["agent"])["name"]
        with self.lock:
            if self.gone:                           # close() ends only a program that it can see
                return
            self.options, self.offered = [], None       # the new program says what it offers, also if that is the same as before
            self.agent = self.app.agents.start(self.row["agent"], self.row["cwd"], self._hear, self._ask)
        try:
            hello = self.agent.hello()
        except BaseException:
            self.agent.stop()
            raise
        can = hello.get("agentCapabilities") or {}
        sessions = can.get("sessionCapabilities") or {}
        self.sees = bool((can.get("promptCapabilities") or {}).get("image"))
        self.row["steers"] = bool(((hello.get("_meta") or {}).get("steering") or {}).get("supported"))
        if not (can.get("mcpCapabilities") or {}).get("http"):
            self.agent.stop()
            raise Refused("too_old", "This version of %s can't use Hardwire's tools, because it does not support MCP over HTTP. Please update it." % name, 409)
        setup = {"cwd": self.row["cwd"], "mcpServers": [{"type": "http", "name": "hardwire", "url": self.app.url + "/mcp",
                                                        "headers": [{"name": "Authorization", "value": "Bearer " + self.token}]}]}
        if sessions.get("additionalDirectories") is not None:
            setup["additionalDirectories"] = [str(self.app.folder / "media")]       # attached files
        answer, old = None, self.kept["acp"]
        again = "session/resume" if sessions.get("resume") is not None else "session/load" if can.get("loadSession") else None
        if old and again:
            self.deaf = again == "session/load"     # it repeats the whole chat, which is in our log already
            try:
                answer = self.agent.call(again, {"sessionId": old, **setup}, 120)
            except RpcError as e:                   # it has forgotten that session; anything else will show in session/new too
                if e.code == SIGN_IN_NEEDED:
                    raise
            finally:
                self.deaf = False
        if answer is None:
            self.kept.update(acp=None, briefed=False)
            answer = self.agent.call("session/new", setup, 120)
            self.kept["acp"] = answer["sessionId"]
        if answer.get("configOptions"):
            self._update({"sessionUpdate": "config_option_update", "configOptions": answer["configOptions"]})
            self.app.agents.offers(self.row["agent"], answer["configOptions"])
        for id in [o["id"] for o in self.options]:  # in the agent's own order: the model comes first, and it can change what the others offer
            option, value = next((o for o in self.options if o["id"] == id), None), self.kept["config"].get(id)
            if option and value in choices(option):
                self._set(option, value)
        self.show()

    def _hear(self, method, params):
        if method == "auth/status_update":
            self.app.agents.signed(self.row["agent"], params)
        elif method == "session/update" and not self.deaf:
            id = params.get("sessionId")
            chat = self.inner.get(id) or (self if self.kept["acp"] in (None, id) else None)
            if chat:
                chat._update(params.get("update") or {})

    def _update(self, u):
        kind = u.get("sessionUpdate")
        with self.lock:
            if kind == "session_message" and not self.row["can_prompt"] and u.get("recipientSessionId") == self.kept["acp"] and u.get("content"):
                self.log("prompt", {"prompt": u["content"], "context": None, "from": "agent"})       # what the agent above wants from this one
                return
            if kind == "config_option_update":
                if u.get("configOptions") == self.offered:      # some programs announce a change and answer with it too
                    return
                self.offered = u.get("configOptions")
            if kind in ("tool_call", "tool_call_update"):
                u = plain(u)
            self.log("acp", u)
            if kind == "agent_message_chunk":
                self.words.append((u.get("content") or {}).get("text") or "")
            elif kind == "tool_call":
                self.words = []
                self.show(activity=short(u.get("title") or "Working", 120))
            elif kind == "session_info_update" and u.get("title") and self.kept["named"] != "user" and u["title"][:24] not in (BRIEF[:24], HELPER[:24]):       # Grok calls a chat after the first words it gets
                self.kept["named"] = "agent"
                self.show(title=short(u["title"], 80))
            elif kind == "config_option_update":
                self.options = [o for o in u.get("configOptions") or [] if o.get("type", "select") == "select"]
                now_set = {o.get("category"): (o.get("currentValue"), choices(o)) for o in reversed(self.options)}
                model, effort = now_set.get("model"), now_set.get("thought_level")
                self.show(model=model[1].get(model[0], model[0]) if model and model[0] != "default" else None, effort=effort[0] if effort and effort[0] != "default" else None)
            elif kind == "subagent_update":
                self._child(u)

    def _child(self, u):
        """The program runs another agent inside itself. It gets a chat to read along."""
        chat = self.inner.get(u["sessionId"])
        if chat is None:
            chat = self.inner[u["sessionId"]] = self.app.add_chat(self.row["cwd"], self.row["agent"], parent=self, title=u.get("title") or "Helper", can_prompt=False)
            chat.kept.update(acp=u["sessionId"], named="agent")
        elif u.get("title") and chat.kept["named"] != "user":
            chat.show(title=short(u["title"], 80))
        state = (u.get("state") or {}).get("state")
        if state:
            status = {"running": "working", "requires_action": "needs_you"}.get(state, "ready")
            chat.show(status=status, turn_started_at=None if status == "ready" else chat.row["turn_started_at"] or now(),
                      **({"activity": short("".join(chat.words), 120)} if status == "ready" else {}))

    # questions to the user

    def _ask(self, method, params, answer):
        if method != "session/request_permission":
            return False
        chat = self.inner.get(params.get("sessionId"), self)
        chat.question(plain(params.get("toolCall") or {}), params.get("options") or [], "agent", lambda outcome: answer({"outcome": outcome}))
        return True

    def question(self, call, options, source, done):
        """done(outcome) is called once, with an ACP permission outcome."""
        with self.lock:
            id = secrets.token_hex(4)
            self.questions[id] = (options, done)
            self.log("permission", {"id": id, "toolCall": call, "options": options, "from": source})
            self.show(status="needs_you")

    def answer(self, id, option):
        with self.lock:
            if id not in self.questions:
                raise Refused("not_found", "That question is already answered.", 409)
            options, done = self.questions[id]
            if option is not None and option not in [o.get("optionId") for o in options]:
                raise Refused("invalid_arguments", "That is not one of the answers.")
            del self.questions[id]
            outcome = {"outcome": "cancelled"} if option is None else {"outcome": "selected", "optionId": option}
            self.log("permission_result", {"id": id, "outcome": outcome})
            if not self.questions:
                self.show(status="working" if self.turn or not self.row["can_prompt"] else "ready")
        done(outcome)

    # the end of a turn

    def cancel(self):
        """Stop this turn, or the wait for its helpers. That counts at once; what the agent has started takes a moment to end."""
        with self.lock:
            turn, agent, waiting = self.turn, self.agent, list(self.questions)
            tasks = [w for w in self.work if w[0] == "task"]
            if self.stopping or turn is None and not self.helpers and not tasks:
                return
            self.stopping, self.helpers = turn is not None, []        # and nothing wakes it later
            self.stopper = threading.Thread(target=self._stop_rest, args=(turn, agent, waiting), daemon=True)
            self.stopper.start()
            for task in tasks:
                self.work.remove(task)
            if turn is None:                        # it waited for its helpers, or hadn't begun yet
                self.add("stopped", first=True)

    def _stop_rest(self, turn, agent, waiting):
        self.app.next_helper()                      # it may be waiting in line itself
        self.app.jobs.stop(self.id)
        rest = self.app.jobs.left(self.id)
        if turn is None:
            return

        def insist():
            if self.turn is turn and agent:
                agent.stop()
        timer = threading.Timer(PATIENCE, insist)
        timer.daemon = True
        timer.start()
        for id in waiting:
            with contextlib.suppress(Refused):      # answered at this very moment
                self.answer(id, None)
        if agent and self.kept["acp"] and self.turn is turn:
            with contextlib.suppress(Refused):      # it has just ended
                agent.tell("session/cancel", {"sessionId": self.kept["acp"]})
        for job in rest:                            # half a flash is worse than a late stop. The next turn waits for its end, and hears of it
            while not self.gone and not job.ended.wait(1):
                pass
            if job.row["state"] != "cancelled":
                self.went_on.append("(Hardwire: the stop did not break off %s. It went on and %s)" % (job.row["verb"], "is done." if job.row["state"] == "done" else "failed: %s" % job.row.get("error", {}).get("message")))

    def _failed(self, e, doing):
        name = self.app.agents.get(self.row["agent"])["name"]
        data = {"message": str(e), "code": e.error["code"] if isinstance(e, Refused) else str(e.code)}
        if isinstance(e, RpcError) and e.code == SIGN_IN_NEEDED:
            self.agent.stop()                       # so that the next message starts it again, signed in by then
            data = {"message": "%s needs you to sign in." % name, "code": "sign_in", "sign_in": self.row["agent"]}
        if self.stopping:
            self._end("stop", {"stopReason": "cancelled"})
        elif doing == "config":
            self.log("error", data)                 # the chat itself goes on
        else:                                       # what it was doing with a board ends first, so that the next helper finds it free. Its own helpers go on
            for job in self.app.jobs.stop(self.id, but=self.helpers):
                job.ended.wait(10)
            self._end("error", data)

    def _end(self, kind, data):
        with self.lock:
            waiting, self.questions = self.questions, {}        # their agent has moved on
            for id in waiting:
                self.log("permission_result", {"id": id, "outcome": {"outcome": "cancelled"}})
            for chat in self.inner.values():
                if chat.row["status"] != "ready":
                    chat.show(status="ready", turn_started_at=None)
            self.turn, self.stopping = None, False
            self.log(kind, data)
            status = "waiting" if self.helpers else "failed" if kind == "error" else "ready"
            self.show(status=status, turn_started_at=None, activity=short(data.get("message") or "".join(self.words), 120))
        for _, done in waiting.values():
            with contextlib.suppress(Refused):      # the program may have ended
                done({"outcome": "cancelled"})
        if not self.helpers:
            self._done(kind, data)
        self.app.next_helper()

    def _done(self, kind, data):
        after, self.after = self.after, []
        for tell in after:
            tell(kind, data)

    def close(self):
        with self.lock:
            self.gone, self.stopping, self.helpers = True, True, []
        self.app.jobs.stop(self.id, by=("agent", "user"))
        for program in self.app.outside.values():
            program.stop(self.id)
        self.app.next_helper()
        if self.agent:
            self.agent.stop()
        if self.worker:
            self.worker.join()                      # then nothing of this chat runs any more
        self._done("stop", {"stopReason": "cancelled"})
