"""hardwire mcp: Hardwire's tools for an agent in another program, such as Claude Code, Codex, Cursor, Grok Build or VS Code. docs/MCP.md says how to set it up.

    hardwire mcp                  over stdin and stdout, also through ssh
    hardwire mcp --http           over HTTP at /mcp, with a token
    hardwire mcp --connect URL    passes everything on to such an address, for a program that knows only stdin and stdout

It says hello and lists the tools by itself, so the program that starts it doesn't wait. The rest of Hardwire loads with the first call of a tool, and only then
it needs the data folder, which one process can have at a time. If a Hardwire has it already, the calls go there: its page shows this agent like any other and runs
its virtual board. Else it is this process, until a Hardwire with a page wants the folder, see make_room().

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import argparse
import contextlib
import hmac
import http.client
import http.server
import ipaddress
import json
import os
import pathlib
import re
import secrets
import signal
import socket
import socketserver
import sys
import threading
import time
import traceback
import urllib.parse

from . import __version__, contract
from .contract import Refused

MCP_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"]
JOIN = "mcp.json"                                   # in the data folder, as long as a Hardwire has it: where that listens, and the token that lets this in
USUAL_PORT = 8766
TOKEN = "HARDWIRE_MCP_TOKEN"
WHO = "io.modelcontextprotocol/clientInfo"          # in the _meta of a message: what the program that sends it says about itself
MAX_JSON = 8 << 20
PATIENCE = 10                                       # seconds for a Hardwire that starts or ends at this moment
LONGEST = 120                                       # seconds for an answer. A call that takes longer comes back after 50 with the number of its job
HOW = ("Hardwire works with microcontroller boards: it builds, flashes, reads and debugs real ones on USB and virtual ones, checks and draws wiring plans, and knows which parts the user owns. "
       "Paths are relative to the project folder, %s. For a picture of the wiring, a 3D model or the parts, see find(\"verb:render\"). "
       "If a part of a virtual board doesn't answer, see find(\"verb:logic\"): it follows I2C, SPI, UART and PWM from the wire back to the line of code.")


class Gone(Exception):
    """Nobody is there, or somebody who doesn't know our token. Nothing has happened, so the same call can go elsewhere."""


def about(method, params, tools):
    """What needs neither a chat nor a board -> the result, or None for a method that isn't there"""
    me = {"name": "hardwire", "title": "Hardwire", "version": __version__}
    if method == "initialize":                      # up to version 2025-11-25; later ones have no handshake
        wanted = params.get("protocolVersion")
        return {"protocolVersion": wanted if wanted in MCP_VERSIONS[1:] else MCP_VERSIONS[1], "capabilities": {"tools": {}}, "serverInfo": me}
    if method == "server/discover":
        return {"supportedVersions": MCP_VERSIONS, "capabilities": {"tools": {}}, "ttlMs": 86400000, "cacheScope": "private", "_meta": {"io.modelcontextprotocol/serverInfo": me}}
    if method == "tools/list":
        return {"tools": tools, "ttlMs": 86400000, "cacheScope": "private"}
    return {} if method == "ping" else None


def failed(e):
    """An error as the answer of a tool, so that the model reads it"""
    return {"content": [{"type": "text", "text": json.dumps({"error": e.error}, ensure_ascii=False)}], "isError": True}


# where the tools run

class Joined:
    """A Hardwire in another process"""

    def __init__(self, url, token):
        u = urllib.parse.urlsplit(url)
        try:
            port = u.port
        except ValueError:
            port = 0
        if u.scheme not in ("http", "https") or not u.hostname or port == 0 or u.username or u.query or u.fragment:
            raise Refused("invalid_arguments", "--connect needs an address such as http://127.0.0.1:%d/mcp, without a password or anything else in it." % USUAL_PORT)
        self.url, self.path, self.token = url, u.path if u.path.strip("/") else "/mcp", token
        self.connection = lambda seconds: (http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection)(u.hostname, port, timeout=seconds)

    def ask(self, method, params, seconds=LONGEST, id=1):
        """-> the result. Without an id it only hears this. Gone: it never got it"""
        with contextlib.closing(self.connection(seconds)) as c:
            try:
                c.connect()
            except OSError as e:
                raise Gone(str(e))
            try:
                c.request("POST", self.path, json.dumps({"jsonrpc": "2.0", **({"id": id} if id else {}), "method": method, "params": params}).encode(),
                          {"Authorization": "Bearer " + self.token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": MCP_VERSIONS[1]})
                answer = c.getresponse()
                data = answer.read()
            except (OSError, http.client.HTTPException):
                raise Refused("lost", "Hardwire ended or stopped answering in the middle of this. Look how far it got before you try again.", 409)
        if answer.status in (401, 421):
            raise Gone("It doesn't accept this token.")
        try:
            said = json.loads(data or b"{}")
            error = said.get("error")
        except (ValueError, AttributeError):
            raise Gone("This is no Hardwire.")
        if error:
            raise Refused(str(error.get("code")), str(error.get("message")), answer.status)
        return said.get("result")

    def call(self, params):
        return self.ask("tools/call", params)

    def cancel(self, params):
        with contextlib.suppress(Gone, Refused):    # it has just ended, which is as good
            self.ask("notifications/cancelled", params, 10, id=None)

    def close(self):
        pass


class Own:
    """The Hardwire in this process. It has no page."""

    def __init__(self, folder):
        from .server import App                     # this takes a moment
        self.app = App(folder, headless=True)       # refused if another one has the folder
        self.app.start()

    def call(self, params):
        return self.app.guest(params["_meta"]).call(params)

    def cancel(self, params):
        self.app.guest(params["_meta"]).cancel()

    def close(self):
        while True:                                 # half a flash is worse than a late end
            try:
                self.app.can_leave()
                return self.app.close()
            except Refused:
                time.sleep(0.5)


def joined(folder):
    """-> the Hardwire that has this data folder, or None. A file that one left behind when it crashed leads nowhere, or to a program that doesn't answer like it."""
    try:
        at = json.loads((folder / JOIN).read_bytes())
        if not at["url"].startswith("http://127.0.0.1:"):       # nobody else gets this token
            return None
        there = Joined(at["url"], at["token"])
        return there if there.ask("ping", {}, 5) is not None else None
    except (OSError, ValueError, KeyError, TypeError, AttributeError, Gone, Refused):
        return None


def make_room(folder):
    """Before a Hardwire with a page starts: if a `hardwire mcp` has the data folder, it hands that over and goes on through the new one. Refused while its agent is at work"""
    folder = pathlib.Path(folder).expanduser().resolve()
    there = joined(folder)
    if there is None:
        return
    try:
        there.ask("hardwire/leave", {}, PATIENCE)
    except Gone:
        return
    except Refused as e:
        if e.error["code"] == "busy":
            raise
        return                                      # it has a page itself, and stays
    from .store import lock
    end = time.monotonic() + PATIENCE
    while time.monotonic() < end:
        with contextlib.suppress(Refused):
            return lock(folder / "lock").close()
        time.sleep(0.05)


# the messages

class Server:
    """Answers a program that uses Hardwire, whatever its messages come through"""

    def __init__(self, data, cwd, far=None):
        """far: a Joined at an address that the user has given. It knows its own folder, and there is no other way"""
        self.data, self.cwd, self.far, self.there = data, cwd, far, far
        self.tools, self.client = contract.load()[0]["mcp"]["tools"], None
        self.turn, self.open, self.after = threading.Lock(), [], 0      # open: the ids of the calls at work. Several programs can use the same ones. after: when this process may take the folder again

    def link(self):
        """-> where the tools run"""
        with self.turn:
            end = time.monotonic() + PATIENCE
            while self.there is None:
                self.there = joined(self.data)
                if self.there is None and time.monotonic() >= self.after:
                    try:
                        self.there = own = Own(self.data)
                        threading.Thread(target=self._give_way, args=(own,), daemon=True).start()
                    except Refused as e:
                        if e.error["code"] != "busy":
                            raise
                        if time.monotonic() > end:
                            raise Refused("busy", "A Hardwire has the folder %s and doesn't let this one in. It may be an older version: restart it, or choose another folder with --data." % self.data, 409)
                if self.there is None:              # one is just starting, or ending
                    time.sleep(0.1)
            return self.there

    def _give_way(self, own):
        """A Hardwire with a page wants the folder. The next call waits until it is there."""
        own.app.leaving.wait()
        with self.turn:
            if self.there is own:
                self.there, self.after = None, time.monotonic() + PATIENCE
                own.close()

    def about_us(self, client):
        """What goes along with a call: whose it is, and the folder. A far Hardwire has its own"""
        return {"_meta": {WHO: client, **({} if self.far else {"hardwire/cwd": str(self.cwd)})}}

    def call(self, params, client):
        """tools/call -> its result. Only the name and the arguments go on, so nobody can choose another folder from outside."""
        params = {"name": params.get("name"), "arguments": params.get("arguments") or {}, **self.about_us(client)}
        try:
            while True:
                there = self.link()
                try:
                    return there.call(params)
                except Gone as e:                   # that Hardwire has ended since the last call
                    if self.far:
                        raise Refused("no_connection", "Can't use the Hardwire at %s: %s" % (self.far.url, e), 409)
                    with self.turn:
                        if self.there is there:
                            self.there = None
        except Refused as e:
            return failed(e)
        except Exception as e:
            traceback.print_exc()
            return failed(Refused("bug", "Hardwire has a bug here: %s: %s" % (type(e).__name__, e)))

    def answer(self, m):
        """A message -> the answer, or None if there is none to give"""
        method, id = (m.get("method"), m.get("id")) if isinstance(m, dict) else (None, None)
        params = (m.get("params") or {}) if method else None
        if not isinstance(method, str) or not isinstance(params, dict) or not isinstance(id, (str, int, type(None))):
            return {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Send one JSON-RPC request."}}
        meta = params.get("_meta")
        # since version 2026-07-28 every message says which program it is from, before that only initialize
        self.client = client = (meta.get(WHO) if isinstance(meta, dict) else None) or params.get("clientInfo") or self.client
        if "id" not in m:
            asked = params.get("requestId")
            if method == "notifications/cancelled" and asked in self.open and self.there:
                self.there.cancel(self.about_us(client))
            return None
        if method == "tools/call":
            self.open.append(id)
            try:
                result = self.call(params, client)  # also if it was cancelled meanwhile: a program ignores what it doesn't wait for any more
            finally:
                self.open.remove(id)
        else:
            result = about(method, params, self.tools)
        if method in ("initialize", "server/discover"):
            result["instructions"] = HOW % (self.cwd if not self.far else "where that Hardwire runs")
        if result is None:
            return {"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "There is no method %s." % method}}
        return {"jsonrpc": "2.0", "id": id, "result": {"resultType": "complete", **result}}

    def close(self):
        with self.turn:
            if self.there:
                self.there.close()

    # over stdin and stdout: a message is a line

    def talk(self, lines, out):
        turn, calls = threading.Lock(), []

        def reply(m):
            answer = self.answer(m)
            if answer is not None:
                with turn, contextlib.suppress(OSError, ValueError):       # nobody reads any more. Its last line ends this
                    out.write(json.dumps(answer, ensure_ascii=False, separators=(",", ":")).encode(errors="replace") + b"\n")
                    out.flush()
        for line in lines:
            if not line.strip():
                continue
            try:
                m = json.loads(line)
            except ValueError:
                m = None
            if isinstance(m, dict) and m.get("method") == "tools/call":      # a build takes a while, and the agent can ask something else meanwhile
                calls = [c for c in calls if c.is_alive()] + [threading.Thread(target=reply, args=(m,), daemon=True)]
                calls[-1].start()
            elif not (isinstance(m, dict) and "method" not in m and m.keys() & {"result", "error"}):      # an answer, though nothing was asked
                reply(m)
        for call in calls:
            call.join()


def own_streams():
    """stdin and stdout, for messages and nothing else. Whatever is printed goes to stderr from here on, also by the programs that Hardwire starts, and none of them can read what the agent says."""
    lines, out = os.fdopen(os.dup(0), "rb"), os.fdopen(os.dup(1), "wb")
    with open(os.devnull, "rb") as nothing:
        os.dup2(nothing.fileno(), 0)
    os.dup2(2, 1)
    return lines, out


# over HTTP: a message is a POST

class Door(http.server.ThreadingHTTPServer):
    daemon_threads, request_queue_size = True, 64
    allow_reuse_address = os.name == "posix"        # on Windows this would let another program take the same port

    def __init__(self, server, family, address, is_near, token):
        self.address_family, self.mcp, self.is_near, self.token = family, server, is_near, token
        super().__init__(address, Visitor)

    def server_bind(self):
        socketserver.TCPServer.server_bind(self)    # without asking the network for the name of this computer
        self.server_name, self.server_port = self.server_address[:2]

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):
            super().handle_error(request, client_address)


class Visitor(http.server.BaseHTTPRequestHandler):
    protocol_version, server_version, sys_version, timeout = "HTTP/1.1", "Hardwire", "", 60

    def log_message(self, *_):
        pass

    def do_POST(self):
        status, body, more = self.visit()
        data = b"" if body is None else json.dumps(body, ensure_ascii=False).encode(errors="replace")
        head = {**({"Content-Type": "application/json"} if data else {}), "Content-Length": str(len(data)), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", **more}
        if status >= 400:                           # what came with the request may not have been read
            head["Connection"], self.close_connection = "close", True
        self.send_response(status)
        for name, value in head.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_HEAD = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = do_POST

    def visit(self):
        """-> (status, what to answer, more headers). Without the token nobody learns anything, and a web page never gets in, with or without it."""
        no = lambda status, code, message, **more: (status, {"error": {"code": code, "message": message}}, more)
        if self.headers.get("Origin") is not None:
            return no(403, "other_origin", "This address is not for web pages.")
        said, hosts = self.headers.get_all("Authorization") or [], self.headers.get_all("Host") or []
        if self.server.is_near and not (len(hosts) == 1 and re.fullmatch(r"(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?", hosts[0], re.I)):        # a name that somebody else has made lead here
            return no(421, "wrong_host", "This address answers only to 127.0.0.1 and localhost.")
        kind, _, token = said[0].partition(" ") if len(said) == 1 else ("", "", "")
        if not hmac.compare_digest(token.strip().encode(errors="replace"), self.server.token.encode()) or kind.lower() != "bearer":
            return no(401, "no_access", "Send the token of this server: Authorization: Bearer <token>.", **{"WWW-Authenticate": 'Bearer realm="hardwire"'})
        if urllib.parse.urlsplit(self.path).path != "/mcp":
            return no(404, "not_found", "The tools are at /mcp.")
        if self.command != "POST":
            return 405, None, {"Allow": "POST"}
        length, version = self.headers.get("Content-Length") or "", self.headers.get("MCP-Protocol-Version")
        if self.headers.get("Transfer-Encoding") or not re.fullmatch(r"[0-9]{1,12}", length):
            return no(411, "invalid_arguments", "The request needs a Content-Length.")
        if int(length) > MAX_JSON:
            return no(413, "too_large", "That is too large. The most is %d MB." % (MAX_JSON >> 20))
        if version not in (None, *MCP_VERSIONS):
            return 400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32022, "message": "Hardwire does not know this version of MCP.", "data": {"supported": MCP_VERSIONS, "requested": version}}}, {}
        try:
            m = json.loads(self.rfile.read(int(length)))
        except ValueError:
            m = None
        answer = self.server.mcp.answer(m)
        code = (answer or {}).get("error", {}).get("code")
        return 202 if answer is None else {-32600: 400, -32601: 404}.get(code, 200), answer, {}


def place(host, port):
    """-> (family, address to listen on, whether only this computer can reach it). A name is looked up once, so what was checked is what gets used."""
    try:
        found = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM) if host.strip() else []
    except (OSError, UnicodeError, OverflowError):
        found = []
    if not found:
        raise SystemExit("hardwire mcp: %r is no address of this computer." % host)
    family, *_, address = min(found, key=lambda f: f[0] != socket.AF_INET)
    return family, address, ipaddress.ip_address(address[0].partition("%")[0]).is_loopback


def chosen_token(path):
    """The token that the user has chosen, or None. It never gets printed, and no program that Hardwire starts can see it."""
    token = os.environ.pop(TOKEN, None)
    if path:
        file = pathlib.Path(path).expanduser()
        try:
            token = file.read_text(encoding="utf-8")
            if os.name == "posix" and file.stat().st_mode & 0o077:
                print("hardwire mcp: other users of this computer may read %s. This makes it private: chmod 600 %s" % (file, file), file=sys.stderr)
        except (OSError, UnicodeError) as e:
            raise SystemExit("hardwire mcp: can't read %s: %s" % (file, getattr(e, "strerror", None) or "it is not text"))
    if token is not None and not re.fullmatch(r"[!-~]{16,512}", token := token.strip()):
        raise SystemExit("hardwire mcp: the token %s needs 16 or more letters, digits or signs, without spaces." % ("in " + path if path else "in " + TOKEN))
    return token


def kept_token(folder):
    """One that stays the same, for this computer only -> (token, its file)"""
    from .media import write_private
    file = folder / "mcp-token"
    with contextlib.suppress(OSError, UnicodeError):
        if re.fullmatch(r"[!-~]{16,512}", token := file.read_text(encoding="utf-8").strip()):
            return token, file
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    write_private(file, (token := secrets.token_urlsafe(32)).encode())
    return token, file


def options(argv):
    a = argparse.ArgumentParser(prog="hardwire mcp", description="Hardwire's tools for an agent in another program, over MCP. Without --http it speaks over stdin and stdout.")
    a.add_argument("--cwd", metavar="DIR", default=".", help="the project folder that the agent works in (default: this one)")
    a.add_argument("--data", metavar="FOLDER", default=os.environ.get("HARDWIRE_HOME") or "~/.hardwire", help="where Hardwire keeps its data. If a Hardwire runs with this folder, its page shows what the agent does (default: %(default)s)")
    a.add_argument("--connect", metavar="URL", help="use the Hardwire at this address, such as one that was started with --http on another computer")
    a.add_argument("--http", action="store_true", help="listen at http://HOST:PORT/mcp instead. Everybody who comes in needs the token")
    a.add_argument("--host", help="with --http (default: 127.0.0.1, which only this computer can reach). Any other one needs a token of your own")
    a.add_argument("--port", type=int, help="with --http (default: %d)" % USUAL_PORT)
    a.add_argument("--token-file", metavar="PATH", help="a file with the token, for --http and --connect. Or put it into %s" % TOKEN)
    o = a.parse_args(argv)
    if o.http and o.connect:
        a.error("choose --http or --connect")
    if not o.http and (o.host is not None or o.port is not None):
        a.error("--host and --port go with --http")
    if o.token_file and not (o.http or o.connect):
        a.error("--token-file goes with --http or --connect")
    o.data, o.cwd = (pathlib.Path(p).expanduser().resolve() for p in (o.data, o.cwd))
    if not o.cwd.is_dir():
        a.error("there is no folder %s" % o.cwd)
    return o


def far_away(url, token, data):
    """--connect. Without a token of the user it can only be the Hardwire of the data folder, whose token goes nowhere else."""
    there = Joined(url, token)
    if token:
        return there
    near = joined(data)
    if near is None or urllib.parse.urlsplit(near.url).netloc != urllib.parse.urlsplit(url).netloc.replace("localhost", "127.0.0.1"):
        raise Refused("no_access", "%s needs its token: --token-file or %s. The Hardwire with a page on this computer needs none, if --data is its folder." % (url, TOKEN))
    return None                                     # the usual way leads there


def stop(*_):
    signal.signal(signal.SIGTERM, signal.SIG_DFL)   # whoever says it twice doesn't want to wait
    raise SystemExit


def main(argv):
    o = options(argv)
    token = chosen_token(o.token_file)
    try:
        server = Server(o.data, o.cwd, far_away(o.connect, token, o.data) if o.connect else None)
    except Refused as e:
        raise SystemExit("hardwire mcp: %s" % e)
    signal.signal(signal.SIGTERM, stop)
    if not o.http:
        lines, out = own_streams()
        listen = lambda: server.talk(lines, out)
    else:
        family, address, is_near = place("127.0.0.1" if o.host is None else o.host, USUAL_PORT if o.port is None else o.port)
        if token is None and not is_near:
            raise SystemExit("hardwire mcp: other computers can reach %s, so this needs a token of your own: --token-file or %s." % (o.host, TOKEN))
        token, file = (token, None) if token else kept_token(o.data)
        try:
            door = Door(server, family, address, is_near, token)
        except (OSError, OverflowError) as e:
            raise SystemExit("hardwire mcp: can't listen on %s, port %s: %s" % (address[0], address[1], getattr(e, "strerror", None) or e))
        print("Hardwire %s listens at http://%s:%d/mcp\n%s" % (__version__, "[%s]" % address[0] if ":" in address[0] else address[0], door.server_port, "The token is in %s" % file if file else "It wants the token that you have chosen."), file=sys.stderr)
        if not is_near:
            print("This is HTTP without encryption. Use it in a network that you trust, or through ssh or a proxy with HTTPS.", file=sys.stderr)
        sys.stderr.flush()
        listen = door.serve_forever
    try:
        listen()
    except KeyboardInterrupt:
        pass
    finally:
        server.close()
