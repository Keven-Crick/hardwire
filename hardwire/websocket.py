"""The server side of a WebSocket (RFC 6455): text messages, no extensions.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import hashlib

TEXT, CLOSE, PING, PONG = 1, 8, 9, 10


def accept(key):
    """The value of Sec-WebSocket-Accept"""
    return base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()


def frame(kind, data):
    n = len(data)
    size = bytes([n]) if n < 126 else b"\x7e" + n.to_bytes(2, "big") if n < 65536 else b"\x7f" + n.to_bytes(8, "big")
    return bytes([0x80 | kind]) + size + data


def messages(read, reply, longest):
    """Yield every text message until the page leaves. read(n) blocks for n bytes; reply(kind, data) sends a control frame."""
    message = bytearray()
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
        data = (int.from_bytes(data, "big") ^ int.from_bytes((mask * (size // 4 + 1))[:size], "big")).to_bytes(size, "big")
        if kind == CLOSE:
            return reply(CLOSE, data[:2])
        if kind == PING:
            reply(PONG, data)
        elif kind in (0, TEXT):
            message += data
            if last:
                yield message.decode("utf-8", "replace")
                message = bytearray()
