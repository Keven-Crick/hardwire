"""WebSockets (RFC 6455): text and binary messages, no extensions. For the page Hardwire is the server; Client is the other side, to a provider.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import contextlib
import errno
import hashlib
import os
import selectors
import socket
import ssl
import time
import urllib.parse
import urllib.request

TEXT, BINARY, CLOSE, PING, PONG = 1, 2, 8, 9, 10
QUIET, DEAD = 15, 30                                # seconds without a sign of the other side: until Client sends a ping, until it gives up
LONGEST = 16 << 20


def accept(key):
    """The value of Sec-WebSocket-Accept"""
    return base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()


def masked(data, mask):
    size = len(data)
    return (int.from_bytes(data, "big") ^ int.from_bytes((mask * (size // 4 + 1))[:size], "big")).to_bytes(size, "big")


def frame(kind, data, mask=b""):
    """mask: four random bytes, which a client has to use and a server must not"""
    n = len(data)
    size = bytes([n]) if n < 126 else b"\x7e" + n.to_bytes(2, "big") if n < 65536 else b"\x7f" + n.to_bytes(8, "big")
    if mask:
        size, data = bytes([size[0] | 0x80]) + size[1:] + mask, masked(data, mask)
    return bytes([0x80 | kind]) + size + data


def messages(read, reply, longest):
    """Yield every message until the page leaves, a binary one as bytes. read(n) blocks for n bytes; reply(kind, data) sends a control frame."""
    message, is_text = bytearray(), True
    while True:
        head = read(2)
        if len(head) < 2:
            return
        last, kind, size = head[0] & 0x80, head[0] & 0x0F, head[1] & 0x7F
        if size > 125:
            size = int.from_bytes(read(2 if size == 126 else 8), "big")
        if not head[1] & 0x80 or len(message) + size > longest or (kind & 8 and size > 125):
            return reply(CLOSE, (1009 if head[1] & 0x80 else 1002).to_bytes(2, "big"))
        mask, data = read(4), read(size)
        if len(data) < size:
            return
        data = masked(data, mask)
        if kind == CLOSE:
            return reply(CLOSE, data[:2])
        if kind == PING:
            reply(PONG, data)
        elif kind in (0, TEXT, BINARY):
            is_text = kind == TEXT if kind else is_text
            message += data
            if last:
                yield message.decode("utf-8", "replace") if is_text else bytes(message)
                message = bytearray()


def proxy(host, scheme):
    """The proxy on the way to this host -> (host, port) or None. The same rules as in agent_loop.py"""
    if host in ("127.0.0.1", "localhost", "::1") or urllib.request.proxy_bypass(host):
        return None
    p = urllib.parse.urlsplit(urllib.request.getproxies().get(scheme) or "")
    return (p.hostname, p.port or (443 if scheme == "https" else 80)) if p.hostname else None


class Ended(Exception):
    """The other side has closed the WebSocket, or didn't want one. code: of the close frame (1000 and up), or the status of its HTTP answer. text: what it said"""

    def __init__(self, code, text=""):
        super().__init__("ended with %d" % code)    # not the text: it can hold a part of the key
        self.code, self.text = code, text


class Client:
    """A WebSocket to a provider. One thread does everything with it; the others only wake() it or close() it. So no two threads ever touch the
    TLS connection, which OpenSSL doesn't allow, and nobody holds a lock while waiting. Everything raises OSError or Ended when the line is gone."""

    def __init__(self):
        self.bell, self.button = socket.socketpair()
        self.bell.setblocking(False)
        self.button.setblocking(False)
        self.sock, self.is_open, self.closed, self.woken, self.pinged, self.heard = None, False, False, False, False, time.monotonic()
        self.data, self.out, self.message = bytearray(), bytearray(), bytearray()

    # from any thread

    def wake(self):
        """next() returns now"""
        with contextlib.suppress(OSError):          # it is full, or everything is over
            self.button.send(b"!")

    def close(self):
        """What the one thread does with it ends at once"""
        self.closed = True
        self.wake()

    # from the one thread

    def connect(self, url, headers, until):
        """url: with http or https, as everywhere else in Hardwire. until: by time.monotonic()"""
        u = urllib.parse.urlsplit(url)
        if u.scheme not in ("http", "https"):       # never take it for one without TLS: the key would go out in plain text
            raise OSError("That is no address with http or https")
        is_safe = u.scheme == "https"
        port, way = u.port or (443 if is_safe else 80), proxy(u.hostname, u.scheme)
        self._dial(*(way or (u.hostname, port)), until)
        if way:
            host = "[%s]" % u.hostname if ":" in u.hostname else u.hostname
            status, _ = self._ask("CONNECT %s:%d HTTP/1.1" % (host, port), {"Host": "%s:%d" % (host, port)}, until)
            if status != 200:
                raise OSError("The proxy answered %d" % status)
        if is_safe:
            self.sock = ssl.create_default_context().wrap_socket(self.sock, server_hostname=u.hostname, do_handshake_on_connect=False)
            while True:
                try:
                    self.sock.do_handshake()
                    break
                except ssl.SSLWantReadError:
                    self._wait(until)
                except ssl.SSLWantWriteError:
                    self._wait(until, True)
        key = base64.b64encode(os.urandom(16)).decode()
        status, about = self._ask("GET %s HTTP/1.1" % (u.path + ("?" + u.query if u.query else "")), {
            "Host": u.netloc, "Upgrade": "websocket", "Connection": "Upgrade", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": key, **headers}, until)
        if status != 101:
            size, until = min(int(about.get("content-length") or LONGEST), 65536), min(until, time.monotonic() + 2)
            in_chunks = "chunked" in about.get("transfer-encoding", "")
            with contextlib.suppress(OSError, Ended):
                while len(self.data) < size and not (in_chunks and self.data.endswith(b"0\r\n\r\n")):
                    self._step(until)
            if in_chunks:                           # it is short, so it is one chunk
                self.data = self.data.partition(b"\r\n")[2].rpartition(b"\r\n0\r\n")[0]
            raise Ended(status, self.data[:size].decode("utf-8", "replace"))
        if about.get("sec-websocket-accept") != accept(key):
            raise OSError("That is no WebSocket")
        self.is_open = True

    def put(self, kind, data):
        """It goes out with the next next()"""
        self.out += frame(kind, data, os.urandom(4))

    def next(self, seconds):
        """-> the next message, a binary one as bytes, or None after so many seconds or a wake()"""
        until = time.monotonic() + seconds
        while (message := self._take()) is None:
            now = time.monotonic()
            if self.woken or now >= until:
                self.woken = False
                return None
            silence = now - self.heard
            if silence >= DEAD:
                raise TimeoutError("Nothing came for %d seconds" % DEAD)
            if silence >= QUIET and not self.pinged:
                self.pinged = True
                self.put(PING, b"")
            with contextlib.suppress(TimeoutError):
                self._step(min(until, self.heard + (DEAD if self.pinged else QUIET)))
        return message

    def release(self):
        """Say goodbye, without waiting for an answer, and let go of everything"""
        with contextlib.suppress(OSError):
            if self.is_open:
                self.put(CLOSE, (1000).to_bytes(2, "big"))
                self.sock.send(self.out)
        for sock in (self.sock, self.bell, self.button):
            if sock:
                sock.close()

    # inside

    def _dial(self, host, port, until):
        trouble = OSError("There is no address for it")
        for family, kind, protocol, _, address in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM):
            if self.sock:
                self.sock.close()
            self.sock = socket.socket(family, kind, protocol)
            self.sock.setblocking(False)
            error, soon = self.sock.connect_ex(address), min(until, time.monotonic() + 5)
            try:
                if error in (errno.EINPROGRESS, errno.EWOULDBLOCK):
                    while self.sock not in self._wait(soon, True):
                        pass
                    error = self.sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
                if not error:
                    return self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                trouble = OSError(error, os.strerror(error))
            except TimeoutError as e:
                trouble = e
        raise trouble

    def _ask(self, line, headers, until):
        """One HTTP request -> (status, headers of the answer in small letters). What follows them stays in self.data"""
        self.out += "\r\n".join([line, *("%s: %s" % h for h in headers.items()), "", ""]).encode("latin-1")
        while (end := self.data.find(b"\r\n\r\n")) < 0:
            if len(self.data) > 65536:
                raise OSError("That is no HTTP")
            self._step(until)
        first, *rest = self.data[:end].decode("latin-1").split("\r\n")
        del self.data[:end + 4]
        if not first.startswith("HTTP/1.") or not first[9:12].isdigit():
            raise OSError("That is no HTTP")
        return int(first[9:12]), {name.strip().lower(): value.strip() for name, _, value in (h.partition(":") for h in rest)}

    def _wait(self, until, write=False):
        """Until something can be read, or written too, or wake() comes -> what is ready"""
        left = until - time.monotonic()
        if left <= 0 and not self.closed:
            raise TimeoutError("It took too long")
        with selectors.DefaultSelector() as s:
            s.register(self.bell, selectors.EVENT_READ)
            s.register(self.sock, selectors.EVENT_READ | (selectors.EVENT_WRITE if write else 0))
            ready = [key.fileobj for key, _ in s.select(max(0, left))]
        if self.bell in ready:
            self.woken = True
            self.bell.recv(4096)
        if self.closed:
            raise Ended(1000)
        return ready

    def _step(self, until):
        """Send what goes, take what is there, and wait only if there is nothing"""
        with contextlib.suppress(BlockingIOError, ssl.SSLWantReadError, ssl.SSLWantWriteError):
            while self.out:
                del self.out[:self.sock.send(self.out)]
        with contextlib.suppress(BlockingIOError, ssl.SSLWantReadError, ssl.SSLWantWriteError):
            new = self.sock.recv(65536)
            if not new:
                raise Ended(1006)
            self.data += new
            self.heard, self.pinged = time.monotonic(), False
            return
        self._wait(until, bool(self.out))

    def _take(self):
        """-> the next whole message in self.data, or None"""
        while len(self.data) >= 2:
            head, size, at = self.data[0], self.data[1] & 0x7F, 2
            if size > 125:
                at = 4 if size == 126 else 10
                if len(self.data) < at:
                    return None
                size = int.from_bytes(self.data[2:at], "big")
            if size + len(self.message) > LONGEST or self.data[1] & 0x80:
                raise Ended(1002)
            if len(self.data) < at + size:
                return None
            kind, body = head & 0x0F, bytes(self.data[at:at + size])
            del self.data[:at + size]
            if kind == CLOSE:
                raise Ended(int.from_bytes(body[:2], "big") or 1005, body[2:].decode("utf-8", "replace"))
            if kind == PING:
                self.put(PONG, body)
            elif kind in (0, TEXT, BINARY):
                self.is_text = kind == TEXT if kind else self.is_text
                self.message += body
                if head & 0x80:
                    whole, self.message = bytes(self.message), bytearray()
                    return whole.decode("utf-8", "replace") if self.is_text else whole
        return None
