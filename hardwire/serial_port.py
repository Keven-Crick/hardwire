"""Serial ports: only the standard library on Linux and macOS, pyserial on Windows.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import array
import contextlib
import os
import select
import struct
import sys
import threading
import time

from .contract import Refused

KEEP = 256 << 10


def others(path):
    """Who else has this port open, also without a lock: ["python3 (process 1234)", ...]. Only Linux says it, and only of programs that the same user has started"""
    real, found = os.path.realpath(path), []
    for pid in filter(str.isdigit, os.listdir("/proc") if os.path.isdir("/proc") else ()):
        with contextlib.suppress(OSError):          # of another user, or gone by now
            if int(pid) != os.getpid() and any(os.readlink("/proc/%s/fd/%s" % (pid, file)) == real for file in os.listdir("/proc/%s/fd" % pid)):
                with open("/proc/%s/comm" % pid, encoding="utf-8", errors="replace") as name:
                    found.append("%s (process %s)" % (name.read().strip(), pid))
    return found


class Posix:
    def __init__(self, path, baud):
        import fcntl
        import termios
        import tty
        self.fcntl, self.termios, self.baud = fcntl, termios, baud
        self.fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        try:
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if busy := others(path):                    # before anything changes for them
                raise Refused("port", "Can't open %s: %s has it open. Close it there first, or each of you gets only parts of what the board says." % (path, " and ".join(busy)), 409)
            echo = termios.tcgetattr(self.fd)[3] & termios.ECHO
            tty.setraw(self.fd, termios.TCSANOW)        # the usual TCSAFLUSH would drop what the board has said so far
            a = termios.tcgetattr(self.fd)
            a[2] |= termios.CLOCAL | termios.CREAD
            usual = getattr(termios, "B%d" % baud, None)
            a[4] = a[5] = usual or termios.B9600
            termios.tcsetattr(self.fd, termios.TCSANOW, a)
            if usual is None and sys.platform == "darwin":
                fcntl.ioctl(self.fd, 0x80045402, array.array("i", [baud]), 1)       # IOSSIOSPEED
            elif usual is None:
                b = array.array("i", [0] * 64)
                fcntl.ioctl(self.fd, 0x802C542A, b)                                 # TCGETS2
                b[2] = b[2] & ~termios.CBAUD | 0o010000                             # BOTHER: any speed
                b[9] = b[10] = baud
                fcntl.ioctl(self.fd, 0x402C542B, b)                                 # TCSETS2
            # Linux opens the port of a board that has just come with echo on, so if that board was talking, it has heard the beginning of it
            self.echoed = bool(echo and select.select([self.fd], [], [], 0)[0])
            fcntl.ioctl(self.fd, termios.TIOCEXCL)          # last, because this mark can outlive a failed try
        except BaseException as e:
            os.close(self.fd)
            raise OSError(*e.args) if isinstance(e, termios.error) else e      # the board left at this very moment

    def read(self):
        """What comes within 10 ms, together, because a line comes in many small pieces. One os.read() gives at most 4 KB, on macOS 1 KB."""
        data, end = bytearray(), None
        try:
            while len(data) < 65536 and select.select([self.fd], [], [], max(0, end - time.monotonic()) if data else 0.2)[0]:
                piece = os.read(self.fd, 65536)
                if not piece:
                    raise OSError("the port went away")
                if not data:
                    end = time.monotonic() + 0.01
                data += piece
        except OSError:
            if not data:                            # else the next call says it
                raise
        return bytes(data)

    def write(self, data):
        if self.echoed:                             # else what we send would be the end of that line
            data, self.echoed = b"\n" + data, False
        end = time.monotonic() + 5
        while data:
            if not select.select([], [self.fd], [], max(0, end - time.monotonic()))[1]:
                raise OSError("the board takes no data")
            data = data[os.write(self.fd, data):]

    def lines(self, dtr, rts):
        t, self.echoed = self.termios, False        # it restarts and forgets what it has heard
        for on, bit in ((dtr, t.TIOCM_DTR), (rts, t.TIOCM_RTS)):
            self.fcntl.ioctl(self.fd, t.TIOCMBIS if on else t.TIOCMBIC, struct.pack("I", bit))

    def waiting(self):
        """How many bytes haven't left yet"""
        return struct.unpack("I", self.fcntl.ioctl(self.fd, self.termios.TIOCOUTQ, bytes(4)))[0]

    def close(self):
        gone = OSError, self.termios.error          # the board may be
        with contextlib.suppress(*gone):
            end = time.monotonic() + self.waiting() * 10 / self.baud + 0.5      # as long as the rest needs at this speed
            while self.waiting() and time.monotonic() < end:
                time.sleep(0.01)
            self.termios.tcflush(self.fd, self.termios.TCOFLUSH)       # a board whose program doesn't read never takes it, and Linux would wait 30 s for that
        with contextlib.suppress(*gone):
            self.fcntl.ioctl(self.fd, self.termios.TIOCNXCL)
        os.close(self.fd)


class Windows:
    def __init__(self, path, baud):
        import serial
        self.p = serial.Serial(path, baud, timeout=0.2, write_timeout=5)

    def read(self):
        return self.p.read(max(1, self.p.in_waiting))

    def write(self, data):
        self.p.write(data)

    def lines(self, dtr, rts):
        self.p.dtr, self.p.rts = dtr, rts

    def close(self):
        self.p.close()


def connect(path, baud):
    try:
        return (Windows if os.name == "nt" else Posix)(path, baud)
    except ImportError:
        raise Refused("tool_missing", "Serial ports on Windows need the Python package pyserial.", 409, get="python -m pip install pyserial")
    except OSError as e:
        why = {"PermissionError": "You may not use it. On Linux: sudo usermod -aG dialout $USER, then log in again.", "BlockingIOError": "Another program is using it.",
               "FileNotFoundError": "The board has just left USB. It may be asleep, or restarting."}
        raise Refused("port", "Can't open %s: %s. %s" % (path, e.strerror or e, why.get(type(e).__name__, "Is another program using it?")), 409)


class Tail:
    """The latest 256 KB of a stream. Its bytes are numbered from the start, so that everyone can go on where he stopped."""

    def __init__(self):
        self.tail, self.total, self.more, self.open = bytearray(), 0, threading.Condition(), True
        self.looked = 0                             # how far the verb monitor has read

    def add(self, data):
        with self.more:
            self.tail += data
            self.total += len(data)
            del self.tail[:-KEEP]
            self.more.notify_all()

    def since(self, n):
        """-> (what came from byte number n on, the number to go on from)"""
        with self.more:
            return bytes(self.tail[max(0, len(self.tail) - (self.total - n)):]) if n < self.total else b"", self.total

    def end(self):
        with self.more:
            self.open = False
            self.more.notify_all()

    def wait(self, n, seconds):
        """Wait until there is more than n bytes, or the stream ends."""
        with self.more:
            self.more.wait_for(lambda: self.total > n or not self.open, seconds)


class Port(Tail):
    def __init__(self, path, baud, heard, lost):
        """heard(data) gets everything at once. lost() is called if the board goes away."""
        super().__init__()
        self.port = connect(path, baud)
        self.path, self.baud, self.heard, self.lost = path, baud, heard, lost
        self.left = False                           # whether the board went away, and not we
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        try:
            while self.open:
                data = self.port.read()
                if data:
                    self.add(data)
                    self.heard(data)
        except (OSError, TypeError):                # unplugged; TypeError is how pyserial says it
            pass
        self.port.close()
        if self.open:
            self.left = True
            self.end()
            self.lost()

    def write(self, data):
        try:
            self.port.write(data)
        except (OSError, ValueError) as e:
            raise Refused("port", "Sending to %s failed: %s" % (self.path, e), 409)

    def restart(self, how):
        """Restart the chip with a control line. how: rts for Espressif boards, dtr for Arduino boards."""
        self._lines({"rts": [(False, True), (False, False)], "dtr": [(False, False), (True, True)]}[how])

    def bootloader(self, own_usb):
        """Restart an Espressif chip into its boot loader. Behind a USB adapter, DTR holds GPIO0 low while RTS lets go of reset.
        own_usb: the USB port inside the chip, 303a:1001. It has to hear of the boot loader before the reset, and forgets it when both lines are off."""
        self._lines([(True, False), (True, True), (False, True), (False, False)] if own_usb else [(False, True), (True, False), (False, False)])

    def _lines(self, steps):
        for dtr, rts in steps:
            try:
                self.port.lines(dtr, rts)
            except OSError as e:                    # the board has left USB at this very moment
                raise Refused("port", "Restarting the board over %s failed: %s" % (self.path, e), 409)
            time.sleep(0.1)

    def close(self):
        self.end()
        if self.reader is not threading.current_thread():
            self.reader.join()


def touch(path):
    """Open at 1200 baud and close: boards with native USB take this as "restart into your boot loader"."""
    port = connect(path, 1200)
    with contextlib.suppress(OSError):              # a Pico is gone as soon as it hears of 1200 baud
        port.lines(False, False)
        time.sleep(0.1)
    port.close()
