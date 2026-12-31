"""What each verb does. They are the same for every board; the differences are in the board files and in adapters.py.

f(call) -> the result as a dict. call is a Job, see tool_router.py. A device is a real board (usb-...) or a virtual one (sim:...).

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import base64
import concurrent.futures
import contextlib
import hashlib
import json
import os
import pathlib
import queue
import re
import shutil
import stat
import sys
import tempfile
import time
import urllib.parse

from . import adapters, boards, crashes, documents, enricher, inventory, programs
from .contract import Refused, is_far
from .media import picture
from .probe import slicers

MOST_LINES = 200
MOST_TEXT = 8000                                    # characters of a file on the web that isn't a PDF, in one answer
MOST_PICTURES, PICTURE = 8, 4 << 20                 # what comes back of all that a script draws, and the most bytes of each
COLOUR = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def device_of(call):
    if not call.device:
        accepted = [*(d["id"] for d in call.app.devices.list()), *("sim:" + b["id"] for b in boards.all().values() if b.get("sim"))]
        raise Refused("which_device", "Which board? This chat has none yet.", problems=[{"field": "device", "message": "is missing", "accepted": accepted}])
    if not call.device.startswith("sim:"):
        call.app.devices.look()
        if call.device in call.app.devices.left:    # it has just left USB, as many boards do for a moment when they restart
            call.app.devices.back(call.device, time.monotonic() + 3, call.stopped)
    return call.device


def board_of(call, device):
    return boards.get(device[4:]) if device.startswith("sim:") else call.app.devices.board(device)


def virtual(call, device, instead):
    """The virtual board, for verbs that a real one can't do."""
    if not device.startswith("sim:"):
        raise Refused("not_possible", "This works only on a virtual board. %s" % instead)
    return call.app.sims.get(call.chat, board_of(call, device))


def probe(call):
    devices, device, board = call.app.devices, call.args.get("device"), call.args.get("board")
    if board:
        if not device:
            raise Refused("invalid_arguments", "Say which device is this board.", problems=[{"field": "device", "message": "is missing", "accepted": [d["id"] for d in devices.list()]}])
        return {"device": devices.remember(device, boards.find(board)["id"])}
    if device:
        device_of(call)
    else:
        devices.look()
        call.app.rea.look(ask=call.by == "user")    # the page does this while its settings are open
        tools = devices.tools(again=True)
        return {"devices": devices.list(), "tools": {"installed": {t["name"]: t["version"] for t in tools if t["path"]}, "missing": [t["name"] for t in tools if not t["path"]]},
                "slicers": {s["name"]: s["path"] for s in slicers()}}
    with devices.use(device, "probe") as row:
        devices.close(device)
        found, details = adapters.identify(call, row)
        devices.settle(row)
    chosen = row["board"] and boards.get(row["board"])
    if found and not (chosen and chosen["chip"] == found and chosen["id"] not in adapters.VARIANTS):
        devices.remember(device, found)         # else the chip fits the board that is known, which says more than the name of the chip
    return {"device": devices.get(device), "details": details}


def build(call):
    if call.args.get("board"):
        board = boards.find(call.args["board"])
    elif call.device:
        board = board_of(call, call.device)
    else:
        raise Refused("which_board", "Which board is it for? This chat has none yet.", problems=[{"field": "board", "message": "is missing", "accepted": "board id, see find"}])
    started = time.monotonic()
    folder, artifact, memory = compiled(call, board)
    result = {"artifact": artifact, "memory": memory, "seconds": round(time.monotonic() - started, 1)}
    # idf.py doesn't clean a folder build that it hasn't made, and then it doesn't change the chip either
    place = "firmware" if (call.args.get("framework") or adapters.framework(folder)) == "esp-idf" else "build"
    try:
        data = call.app.store.image(artifact["id"])
        file = call.path(str(folder / place / artifact["name"]), attached=False)
        file.parent.mkdir(exist_ok=True)
        file.write_bytes(data)
        return {**result, "file": file.relative_to(call.folder).as_posix()}
    except (OSError, Refused) as e:                 # flash works all the same
        return {**result, "note": "The image could not be put into the project: %s" % e}


def compiled(call, board):
    """Build the project at path -> (its folder, the artifact, how much memory it needs)"""
    if call.device == "sim:" + board["id"]:         # QEMU has no USB port, for example, so there a sketch has to send Serial to the pins
        board = {**board, "build": {**board["build"], **(board.get("sim") or {}).get("build", {})}}
    folder = call.path(call.args["path"], attached=False)       # a build leaves files there
    folder = folder.parent if folder.is_file() else folder
    if not folder.is_dir():
        raise Refused("not_found", "There is no folder %s." % folder, 404, problems=[{"field": "path", "message": "does not exist"}])
    if not adapters.framework(folder):              # a sketch needs a folder of its own name, so it is often one level down
        inside = [d for d in sorted(folder.iterdir()) if d.is_dir() and not d.name.startswith(".") and d.resolve().is_relative_to(call.folder) and adapters.framework(d)]
        if not inside:
            raise Refused("no_project", "%s has no platformio.ini, no CMakeLists.txt and no .ino sketch." % folder)
        if inside[1:]:
            names = [d.relative_to(call.folder).as_posix() for d in inside]
            raise Refused("which_project", "There are several projects: %s." % ", ".join(names), problems=[{"field": "path", "message": "say which one", "accepted": names}])
        folder = inside[0]
    return folder, *adapters.build(call, folder, board, call.args.get("framework"))


def flash(call):
    device, devices, store = device_of(call), call.app.devices, call.app.store
    board, more = board_of(call, device), {}
    if ("artifact" in call.args) == ("path" in call.args):
        raise Refused("invalid_arguments", "Say what to flash: either artifact, the id that build returned, or path, a project folder or an image file.", problems=[{"field": "artifact", "message": "give this or path"}])
    path = call.path(call.args["path"]) if "path" in call.args else None
    project = path is not None and (path.is_dir() or path.suffix == ".ino")
    if "offset" in call.args and (path is None or project):
        raise Refused("invalid_arguments", "offset is only for an image file. An artifact and a project know their own.", problems=[{"field": "offset", "message": "goes only with an image file"}])
    if project:
        call.tell(stoppable=True)                   # until something gets written
        _, artifact, more["memory"] = compiled(call, board)
        if not call.last_step():
            return None
        call.tell()
    elif path:
        if not path.is_file():
            raise Refused("not_found", "There is no file %s." % path, 404, problems=[{"field": "path", "message": "does not exist"}])
        artifact = adapters.take(call.app, path.read_bytes(), path.name, board, call.args.get("offset"))
    else:
        artifact = store.artifact(call.args["artifact"])
    if artifact["chip"] != board["chip"]:
        raise Refused("wrong_image", "This image is for the %s, but %s has the %s." % (artifact["chip"], board["name"], board["chip"]))
    data = store.image(artifact["id"])              # these bytes, checked against their SHA-256, are the ones that get written
    adapters.check(data, artifact["format"], board, artifact["offset"])
    if device.startswith("sim:"):
        if call.args.get("with"):
            raise Refused("not_possible", "A virtual board uses its own simulator, not %s." % call.args["with"], 409)
        call.app.sims.get(call.chat, board).load(artifact)
        return {"device": device, "artifact": artifact, "with": board["sim"]["runner"], **more}
    with devices.use(device, "flash"):
        devices.close(device)
        used = adapters.flash(call, board, devices.get(device), {**artifact, "data": data})
        devices.flashed(device, artifact["id"])
        if used == "esptool" and len(data) >= 1 << 20 and not len(data) & len(data) - 1:       # as large as a whole flash
            more["note"] = "What is empty in this file was not written. If the board wasn't erased before, something old may still be there."
        try:                                        # native USB leaves and comes back when the new program starts
            row = devices.wait_for(device, lambda r: r["mode"] == "probe" or (r["mode"] == "app" and r["port"]), 10, "come back")
        except Refused:
            note = "The board stayed in its boot loader. The program may have crashed at its start." if device in devices.rows else \
                "The board is not on USB any more, so its program seems to have no USB serial port. To flash it again, hold its boot button while plugging it in."
            return {"device": device, "artifact": artifact, "with": used, **more, "note": note}
        if row["port"]:
            with contextlib.suppress(Refused):      # the program is on the board. If it has a USB port of its own, it can take this one away at any moment
                port, how = devices.open(device), board.get("serial", {}).get("reset")
                if how and row["mode"] == "app" and not boards.own_usb(row):
                    port.restart(how)               # once more with the port open, so that monitor has the output from the first line on
    return {"device": device, "artifact": artifact, "with": used, **more}


def monitor(call):
    device, args, devices = device_of(call), call.args, call.app.devices
    until, seconds = args.get("until", "").encode(), args.get("seconds", 5)
    if device.startswith("sim:"):
        board = board_of(call, device)
        stream = call.app.sims.get(call.chat, board)
        image = stream.artifact and stream.artifact["id"]
    else:
        if device in devices.left:                  # it may sleep
            devices.back(device, time.monotonic() + seconds, call.stopped)
        stream, image = devices.open(device, args.get("baud")), devices.running.get(device)
        row = devices.get(device)
        board = boards.get(row["board"]) if row["board"] else {}
    at = stream.looked
    save = call.new_path("save") if "save" in args else None
    if "send" in args:
        at = stream.since(at)[1]                    # an answer comes after the question
        stream.write(args["send"].encode() + b"\n")
    data, end, found, returns = bytearray(), time.monotonic() + seconds, False, 0
    while True:
        new, at = stream.since(at)
        data += new
        found = bool(until) and until in data[-len(new) - len(until):]
        if new:
            call.say(data[-300:].decode("utf-8", "replace").strip().rsplit("\n", 1)[-1])
        if found or time.monotonic() >= end or call.stopped.is_set():
            break
        if not stream.open:
            if not getattr(stream, "left", False) or not devices.back(device, end, call.stopped):
                break
            try:
                stream, at, returns = devices.open(device, args.get("baud")), 0, returns + 1
            except Refused:                         # it isn't ready yet
                call.stopped.wait(0.1)
        stream.wait(at, min(0.25, max(0.01, end - time.monotonic())))
    if found:                                       # and the rest of that line
        stream.wait(at, 0.2)
        new, at = stream.since(at)
        data += new
    stream.looked = at
    came = {"note": "The board left USB and came back%s, as many do when they sleep or restart. What it printed meanwhile may be missing." % (" %d times" % returns if returns > 1 else "")} if returns else {}
    if save:
        save.write_bytes(data)
        return {"saved": {"path": str(save), "bytes": len(data)}, "found": found, **came}
    text = COLOUR.sub("", data.decode("utf-8", "replace"))
    lines = [line[:500] for line in text.splitlines() if line.strip()]
    result = {"lines": lines[-MOST_LINES:], "found": found, **came}
    if len(lines) > MOST_LINES:
        result["left_out"] = len(lines) - MOST_LINES
    if not stream.open:
        result["note"] = getattr(stream, "error", None) or "The board went away."
    elif not lines:
        result["note"] = "Nothing came within %g seconds." % seconds + ("" if device.startswith("sim:") else " The port is open at %d baud." % stream.baud)
        if device in devices.debuggers:
            result["note"] = "Nothing came, because debug has stopped the chip. With resume it goes on."
    crash = crashes.explain(text, board.get("arch"), image and call.app.store.elf(image))
    return {**result, "crash": crash} if crash else result


def restart(call, row, how):
    """Restart the program on a real board over its serial port, which stays open, so that monitor has the output from the first line on."""
    devices = call.app.devices
    if not boards.own_usb(row):
        port = devices.open(row["id"])
        port.looked = port.total
        port.restart(how)
        if b"waiting for download" not in port.since(port.looked)[0]:
            return
    # A program with a USB port of its own doesn't hear the control lines. And when it has sent the chip to the boot loader, the chip stays there until esptool restarts it, as it does after each question
    devices.close(row["id"])
    adapters.identify(call, row)
    devices.settle(row)


def reset(call):
    device, devices, into = device_of(call), call.app.devices, call.args.get("into", "app")
    if device.startswith("sim:"):
        if into != "app":
            raise Refused("not_possible", "A virtual board has no boot loader. Flash an image to it directly.")
        if call.args.get("with"):
            raise Refused("not_possible", "A virtual board uses its own simulator, not %s." % call.args["with"], 409)
        call.app.sims.get(call.chat, board_of(call, device)).reset()
        return {"device": device, "into": into}
    board, used = board_of(call, device), None
    with devices.use(device, "reset") as row:
        how = board.get("serial", {}).get("reset")
        if into == "bootloader":
            if call.args.get("with"):
                raise Refused("not_possible", "Restarting into the boot loader doesn't use %s." % call.args["with"], 409)
            devices.enter_bootloader(device)
        elif not call.args.get("with") and how and row["port"] and row["mode"] != "probe":
            restart(call, row, how)
        else:
            used = adapters.other(call, board, row, adapters.RESET)
    return {"device": device, "into": into, **({"with": used} if used else {})}


def erase(call):
    device, devices = device_of(call), call.app.devices
    if device.startswith("sim:"):
        raise Refused("not_possible", "A virtual board is erased by flashing another image.")
    board = board_of(call, device)
    if call.by == "agent":                          # the button on the page has asked already
        agreed(call, device, "Erase the %s" % board["name"], "The whole flash memory of the %s on %s gets erased: the program, and settings such as Wi-Fi passwords. Without a copy, this can't be undone."
               % (board["name"], devices.get(device)["port"] or "USB"), "Erase it")
    with devices.use(device, "erase"):
        devices.close(device)
        return {"device": device, "with": adapters.other(call, board, devices.get(device), adapters.ERASE)}


def dump(call):
    device, devices = device_of(call), call.app.devices
    if device.startswith("sim:"):
        raise Refused("not_possible", "A virtual board holds nothing but the image that was flashed to it.")
    board, path = board_of(call, device), call.new_path("path")
    with devices.use(device, "dump") as row:
        devices.close(device)
        used = adapters.dump(call, board, devices.get(device), path, call.args.get("offset"), call.args.get("size"))
        devices.settle(row)
    data = path.read_bytes()
    return {"path": str(path), "size": len(data), "sha256": hashlib.sha256(data).hexdigest(), "with": used}


def pins(call):
    device = None if "board" in call.args else device_of(call)
    board = boards.find(call.args["board"]) if device is None else board_of(call, device)
    result = {"board": board["id"], "map": board.get("pins", {})}
    if device and device.startswith("sim:") and board["sim"]["runner"] == "browser":
        result.update(call.app.sims.get(call.chat, board).do("pins"))
    return result


def _vcd_root(call):
    cwd = call.chat and call.chat.row.get("cwd")
    if not cwd:
        raise Refused("invalid_arguments", "Saving a .vcd file needs a chat with a project folder.", problems=[{"field": "vcd", "message": "needs a chat with a project folder"}])
    root = pathlib.Path(cwd).resolve()
    if not root.is_dir():
        raise Refused("not_found", "The project folder %s does not exist." % root, 404, problems=[{"field": "vcd", "message": "project folder does not exist"}])
    return root


def _vcd_target(root, raw):
    """Validate a caller-supplied .vcd path strictly inside root, refusing '..', external absolute paths, UNC/far paths, and symlinks."""
    if not raw.strip() or re.search(r"[\x00-\x1f]", raw):
        raise Refused("invalid_arguments", "Invalid vcd path.", problems=[{"field": "vcd", "message": "is not a valid file path"}])
    if is_far(raw, root):
        raise Refused("invalid_arguments", "%s is outside the folder of this chat, %s." % (raw, root), problems=[{"field": "vcd", "message": "is outside the project folder"}])
    posix = raw.replace("\\", "/")
    if ".." in pathlib.PurePosixPath(posix).parts or ".." in pathlib.Path(raw).parts:
        raise Refused("invalid_arguments", "%s cannot contain '..'." % raw, problems=[{"field": "vcd", "message": "cannot contain '..'"}])
    if posix.endswith("/"):
        raise Refused("invalid_arguments", "%s must name a .vcd file, not a folder." % raw, problems=[{"field": "vcd", "message": "must name a .vcd file"}])
    cand = pathlib.Path(raw)
    if cand.is_absolute() or posix.startswith("/") or re.match(r"^[A-Za-z]:", raw):
        if not cand.is_absolute() or not cand.is_relative_to(root):
            raise Refused("invalid_arguments", "%s is outside the folder of this chat, %s." % (raw, root), problems=[{"field": "vcd", "message": "is outside the project folder"}])
        rel_parts = cand.relative_to(root).parts
    else:
        rel_parts = tuple(p for p in pathlib.PurePosixPath(posix).parts if p not in ("", "."))
    if not rel_parts or not rel_parts[-1].lower().endswith(".vcd") or rel_parts[-1].lower() == ".vcd":
        raise Refused("invalid_arguments", "vcd path must name a .vcd file.", problems=[{"field": "vcd", "message": "must end with .vcd"}])
    cur = root
    for part in rel_parts:
        cur = cur / part
        if cur.is_symlink():
            raise Refused("invalid_arguments", "%s cannot follow a symbolic link." % raw, problems=[{"field": "vcd", "message": "cannot follow a symbolic link"}])
    if not cur.resolve().is_relative_to(root):
        raise Refused("invalid_arguments", "%s is outside the folder of this chat, %s." % (raw, root), problems=[{"field": "vcd", "message": "is outside the project folder"}])
    if cur.exists() and cur.is_dir():
        raise Refused("invalid_arguments", "%s is a folder, not a file." % raw, problems=[{"field": "vcd", "message": "is a folder"}])
    return rel_parts


def _write_vcd(root, rel_parts, board_id, start_ns, text):
    """Write VCD text strictly inside root without following symlinks -> (relative posix path, byte count)."""
    data = text.encode("utf-8")
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    if rel_parts is None:
        safe_board = re.sub(r"[^A-Za-z0-9_.-]+", "_", board_id or "board")
        stamp = int(start_ns) if isinstance(start_ns, (int, float)) else int(time.time() * 1000)
        for n in range(1000):
            name = "logic-%s-%d%s.vcd" % (safe_board, stamp, "" if n == 0 else "-%d" % n)
            target = root / name
            if target.is_symlink():
                continue
            try:
                fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | nofollow, 0o600)
            except FileExistsError:
                continue
            except OSError as e:
                raise Refused("invalid_arguments", "Cannot write %s: %s" % (name, e.strerror or e))
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            return name, len(data)
        raise Refused("exists", "Could not choose a free .vcd file name in %s." % root, 409)
    cur = root
    for part in rel_parts[:-1]:
        cur = cur / part
        if cur.is_symlink():
            raise Refused("invalid_arguments", "%s cannot follow a symbolic link." % "/".join(rel_parts))
        if not cur.exists():
            try:
                cur.mkdir()
            except OSError as e:
                raise Refused("invalid_arguments", "Cannot create folder for %s: %s" % ("/".join(rel_parts), e.strerror or e))
        if cur.is_symlink() or not cur.is_dir() or not cur.resolve().is_relative_to(root):
            raise Refused("invalid_arguments", "%s is not a valid folder inside %s." % ("/".join(rel_parts), root))
    target = cur / rel_parts[-1]
    if target.is_symlink() or not target.resolve().is_relative_to(root):
        raise Refused("invalid_arguments", "%s cannot write outside the project folder or through a symbolic link." % "/".join(rel_parts))
    try:
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | nofollow, 0o600)
    except OSError as e:
        raise Refused("invalid_arguments", "Cannot write %s: %s" % ("/".join(rel_parts), e.strerror or e))
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise Refused("invalid_arguments", "%s is not a regular file." % "/".join(rel_parts))
    except BaseException:
        os.close(fd)
        raise
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    return target.relative_to(root).as_posix(), len(data)


def logic(call):
    sim = virtual(call, device_of(call), "Use the Logic panel on a virtual board that runs in the page.")
    vcd_arg = call.args.get("vcd")
    want_vcd = bool(vcd_arg)
    vcd_root = vcd_rel = None
    if want_vcd:
        vcd_root = _vcd_root(call)
        if isinstance(vcd_arg, str):
            vcd_rel = _vcd_target(vcd_root, vcd_arg)
    sim_args = {k: v for k, v in call.args.items() if k not in ("device", "vcd")}
    if want_vcd:
        sim_args["vcd"] = True
    result = sim.do("logic", **sim_args)
    ran, elf = result.pop("artifact", None), None   # the page knows which program that was: the user can choose another one there than an agent has flashed
    with contextlib.suppress(Refused):              # perhaps it isn't kept any more
        elf = isinstance(ran, str) and call.app.store.elf(call.app.store.artifact(ran)["id"])
    vcd_text = result.pop("vcd", None)
    if want_vcd:
        if not isinstance(vcd_text, str):
            raise Refused("sim", "The virtual board did not return VCD data.", 409)
        rel_path, nbytes = _write_vcd(vcd_root, vcd_rel, sim.board["id"], result.get("start_ns"), vcd_text)
        result["vcd_path"], result["vcd_bytes"] = rel_path, nbytes
    return crashes.annotate_logic(result, elf, call.chat and call.chat.row["cwd"])


def screenshot(call):
    return virtual(call, device_of(call), "To see the screen of a real board, ask the user for a photo.").do("screenshot")


def render(call):
    """A picture that needs no page. See headless_render.py"""
    from . import headless_render                   # nobody else needs it
    return headless_render.render(call)


def simulate(call):
    device, args = device_of(call), call.args
    sim = virtual(call, device, "On a real board, ask the user to press the button or turn the knob.")
    wanted = [k for k in ("power", "press", "set") if k in args]
    if len(wanted) != 1 or ("set" in args) != ("value" in args):
        raise Refused("invalid_arguments", "Do one thing at a time: press, or set with value, or power.", problems=[{"field": k, "message": "give only one of these"} for k in wanted] or [{"field": "press", "message": "or set and value, or power"}])
    if "press" in args:
        sim.do("press", part=args["press"], ms=args.get("ms", 100), **{k: args[k] for k in ("at", "to") if k in args})
    elif "set" in args:
        sim.do("set", part=args["set"], value=args["value"])
    elif hasattr(sim, "off"):
        sim.off()
    else:
        raise Refused("not_possible", "This virtual board runs in the page. It stops by itself when nobody uses it.")
    return {"device": device}


def debug(call):
    device, action, address = device_of(call), call.args["action"], call.args.get("address")
    missing = [f for f in (("address", "value") if action == "write" else ("address",) if action == "read" else ()) if f not in call.args]
    if missing:
        raise Refused("invalid_arguments", "%s needs %s." % (action, " and ".join(missing)), problems=[{"field": f, "message": "is missing"} for f in missing])
    board = board_of(call, device)
    if device.startswith("sim:"):
        sim = call.app.sims.get(call.chat, board)
        if sim.artifact is None:
            raise Refused("not_possible", "Nothing runs on this virtual board yet.", 409)
        return sim.debug(action, address, call.args.get("count", 1), call.args.get("value"))
    if not board.get("debug", {}).get("openocd"):
        raise Refused("not_possible", "Hardwire has no debug settings for %s." % board["name"], 409)
    devices = call.app.devices
    with devices.use(device, "debug"):
        chip = devices.debuggers.pop(device, None) or adapters.Debugger(call, board, device)
        try:
            if action == "read":
                text = chip.look("mdw %s %d" % (address, call.args.get("count", 1)))
                return {"words": ["0x" + w for row in re.findall(r"^0x[0-9a-f]+:((?: [0-9a-f]{8})+)", text, re.M) for w in row.split()]}
            if action == "write":
                chip.look("mww %s %s" % (address, call.args["value"]))
                return {}
            if chip.stopped() == (action == "resume"):
                chip.ask("resume" if action == "resume" else "halt")
            if action == "step":
                chip.ask("step")
            if action == "registers":
                text = chip.ask("reg")
                if board["arch"] == "riscv32":      # there OpenOCD only reads a register when somebody asks for it by name
                    text = chip.ask("set all {}; foreach r {%s} {catch {append all \\n [reg $r]}}; set all" % " ".join(re.findall(r"\(\d+\) (\S+) \(/", text)))
                return {"registers": dict(re.findall(r"(\S+) \(/\d+\): (0x[0-9a-fA-F]+)", text)), "halted": True}
            return {"halted": action != "resume"}
        finally:
            with contextlib.suppress(Refused):
                if chip.stopped():
                    devices.debuggers[device] = chip
            if device not in devices.debuggers:
                chip.end()


def fuses(call):
    device, devices, burn = device_of(call), call.app.devices, call.args.get("burn")
    if device.startswith("sim:"):
        raise Refused("not_possible", "A virtual board has no fuses.")
    board = board_of(call, device)
    how = next((m for m in board["flash"] if m["with"] == "esptool"), None)
    if how is None:
        raise Refused("not_possible", "Hardwire can read and burn fuses only on Espressif chips.", 409)
    row, esptool = devices.get(device), pathlib.Path(devices.tool("esptool"))
    if not row["port"]:
        raise Refused("no_port", "This board has no serial port right now.", 409)
    version = next(t["version"] for t in devices.tools() if t["name"] == "esptool")
    if burn:
        listed = ", ".join("%s = %s" % f for f in burn.items())
        agreed(call, device, "Burn fuses of %s: %s" % (board["name"], listed), "These fuses of the %s on %s get burned: %s.\nThis can never be undone, and a wrong fuse can make the chip useless." % (board["chip"], row["port"], listed), "Burn them")
    with devices.use(device, "fuses") as row:
        devices.close(device)
        tool = [str(esptool.with_name(esptool.name.replace("esptool", "espefuse"))), "--chip", how["chip"], "--port", adapters.listening(call, row, how)["port"]]
        if burn:
            adapters.run(call, [*tool, "--do-not-confirm", adapters.word(version, "burn-efuse"), *(x for f in burn.items() for x in f)], "fuses_failed")
        else:
            text = "\n".join(adapters.run(call, [*tool, "summary", "--format", "json"], "fuses_failed"))
        if again := board.get("serial", {}).get("reset"):       # espefuse leaves the chip in its boot loader
            with contextlib.suppress(Refused):      # what it has read or burned counts
                restart(call, devices.get(device), again)
    if burn:
        return {"burned": burn}
    read = json.loads(text[text.index("\n{") if "\n{" in text else 0:text.rindex("}") + 1])
    return {"fuses": {name: f.get("value") for name, f in read.items() if f.get("category") != "identity" and "MAC" not in name}}


def agreed(call, device, title, text, yes):
    """Before something that can't be undone: ask the user in the chat. Go on only if the answer is yes and the board is still the same."""
    if call.chat is None:
        raise Refused("invalid_arguments", "This needs a chat, because the question to the user appears there.")
    devices, box = call.app.devices, queue.SimpleQueue()
    same = lambda row: (row.get("port"), row.get("board"))
    before = same(devices.get(device))
    call.chat.question({"toolCallId": call.row["id"], "title": title, "kind": "execute", "content": [{"type": "content", "content": {"type": "text", "text": text}}]},
                       [{"optionId": "yes", "name": yes, "kind": "allow_once"}, {"optionId": "no", "name": "Don't", "kind": "reject_once"}], "hardwire", box.put)
    if box.get().get("optionId") != "yes":
        raise Refused("declined", "The user said no. Nothing was changed.", 409)
    devices.look()
    if same(devices.rows.get(device) or {}) != before:
        raise Refused("changed", "The board was unplugged or exchanged before the user answered. Nothing was changed.", 409)


def own_board(app, target):
    """The board of a helper that wasn't given one: a virtual one like that of its chat, if there is one. A real board has room for one program."""
    if not target or target.startswith("sim:"):
        return target
    board = app.devices.rows.get(target, {}).get("board")
    return "sim:" + board if board and boards.get(board).get("sim") else None


def helper(call):
    app, above, box, device = call.app, call.chat, queue.SimpleQueue(), call.args.get("device")
    if above is None:
        raise Refused("invalid_arguments", "A helper needs a chat to help.")
    if above.depth() >= app.settings()["helper_depth"]:
        raise Refused("too_deep", "You are a helper of a helper already, %d levels down, and it goes no deeper. Do this part yourself." % above.depth(), 409)
    if device:                                      # refused if there is no such board
        boards.get(device[4:]) if device.startswith("sim:") else app.devices.get(device)
    agent, config = app.agents.choose(above, *map(call.args.get, ("agent", "model", "effort")))
    chat = app.add_chat(above.row["cwd"], agent, parent=above, title=call.args["title"], target=device or own_board(app, above.row["target"]), config=config)
    chat.after.append(lambda kind, data: box.put((kind, data, "".join(chat.words).strip())))
    if not above.waits_for(call):
        app.remove_chat(chat.id)
        raise Refused("cancelled", "This chat was stopped before the helper could begin.", 409)
    app.next_helper()                               # a chat with helpers makes room for one of them
    chat.add("task", [{"type": "text", "text": call.args["task"]}])
    call.on_stop(chat.cancel)                       # at once, if that has happened by now
    call.answer_now({"session": chat.id, "next": "Go on with your own part, or end your turn. The answer comes to you."})
    kind, data, answer = box.get()
    if kind == "error":
        raise Refused("helper_failed", data["message"], 409)
    return {"session": chat.id, "answer": answer, **({} if data["stopReason"] == "end_turn" else {"stopped": data["stopReason"]})}


def script(call):
    folder, here, args, drawn = pathlib.Path(__file__).with_name("skills"), call.path("."), [], []
    path = folder / call.args["name"]               # the contract allows only <skill>/<name>.py
    if not path.is_file():
        raise Refused("not_found", "There is no script %s." % call.args["name"], 404, problems=[{"field": "name", "message": "does not exist", "accepted": sorted(p.relative_to(folder).as_posix() for p in folder.glob("*/*.py"))}])
    with tempfile.TemporaryDirectory() as lent:
        for arg in call.args.get("args", []):       # none may lead out of the folder of the chat. Compilers read @file as a list of arguments
            flag, value = re.fullmatch(r"(--[\w-]+=)?(.*)", arg, re.S).groups("")
            if arg.startswith("@") or not flag and arg.startswith("-") and re.search(r"[/\\]|\.\.", arg):
                raise Refused("invalid_arguments", "%s: write a path as an argument of its own." % arg, problems=[{"field": "args", "message": "has a path inside a flag"}])
            file = call.path(value)
            if not file.is_relative_to(here):       # an attached file. The script gets a copy, because it may write into what it is given
                value = shutil.copy(file, lent) if file.is_file() else call.path(value, attached=False)
            elif file.suffix.lower() == ".png":
                drawn.append(file)
            args.append(flag + value)
        env = programs.environment(HARDWIRE_HOME=str(call.app.folder))      # there it finds the image and the ELF file of an artifact
        lines = adapters.run(call, [sys.executable, str(path), *args], "script_failed", cwd=here, env=env)[-MOST_LINES:]
        ids = [call.app.media.add(data)["id"] for data in pictures(drawn, here)]        # not every agent can open a file with a picture
        return {"lines": lines, **({"pictures": ids} if ids else {})}


def pictures(files, here):
    """What a script has drawn -> the bytes of each picture. files: where, as call.path() let it through. By now a link can be there that leads out of the folder of the chat, so that is asked again."""
    for file in list(dict.fromkeys(files))[:MOST_PICTURES]:
        with contextlib.suppress(OSError, RuntimeError):       # no right to read it, or links in a ring
            file = file.resolve()
            if file.is_relative_to(here) and file.is_file() and file.stat().st_size <= PICTURE and picture(data := file.read_bytes()) == ".png":
                yield data


def lookup(call):
    """Every field asks a source of its own. What goes wrong with one is in problems, and what the others say still counts."""
    a, parts, media = call.args, call.app.inventory, call.app.media
    asks, part = [k for k in ("url", "asin", "query", "datasheet_url", "image_urls") if k in a], a.get("part_id")
    wrong = [{"field": field, "message": why} for field, why, is_wrong in (
        ("url", "is missing. Give this, or asin, query, datasheet_url or image_urls", not asks and "facts" not in a), ("asin", "can't be used with url", "url" in a and "asin" in a),
        ("part_id", "is missing: facts are kept with a part", "facts" in a and part is None)) if is_wrong]
    if wrong:
        raise Refused("invalid_arguments", "; ".join("%(field)s %(message)s" % w for w in wrong), problems=wrong)
    if part is not None and not parts.search(ids=[part])["parts"]:
        raise Refused("not_found", "The user has no part %d." % part, 404, problems=[{"field": "part_id", "message": "is not a part; inventory_search finds them"}])
    if asks and not enricher.allowed():
        raise Refused("turned_off", "The user has turned off looking up parts on the web, in Settings, so nothing was sent. Ask for what you need to know, or whether they turn it on.", 409)
    found, sizes, links, shown, problems = {}, [], [], [], []

    def attempt(field, say, do, *args):
        """-> what a source says, or None"""
        if call.stopped.is_set():
            return None
        call.say(say)
        try:
            return do(*args)
        except enricher.TurnedOff:
            code, why = "turned_off", "The user has just turned off looking up parts on the web."
        except enricher.Later as e:
            code, why = "blocked_by_site" if isinstance(e, enricher.Busy) else "no_connection", str(e)
        except Refused as e:
            code, why = e.error["code"], str(e)
        problems.append({"field": field, "code": code, "message": why})
        return None
    files = {}
    if page := a.get("url") or "asin" in a and "https://www.amazon.com/dp/" + a["asin"]:
        if said := attempt("url" if "url" in a else "asin", "Opening " + page, enricher.about, enricher.direct(page)):
            product, some = said
            if product:
                found["product"] = product
                sizes += some
                links += [("page", product["url"]), *((d["what"], d["url"]) for d in product.get("documents", []) if d["what"] in ("datasheet", "drawing", "cad"))][:5]
                if repository := enricher.REPOSITORY.fullmatch(product["url"]):
                    own = attempt("url", "Looking through its files", enricher.in_repository, repository, a.get("query", "")) or []
                    found["product"] = {**product, "documents": [*own, *product.get("documents", [])]}
            else:
                files["document"] = some
    if "datasheet_url" in a:
        files["datasheet"] = attempt("datasheet_url", "Opening " + a["datasheet_url"], enricher.datasheet, enricher.direct(a["datasheet_url"]))
    for field, file in files.items():
        if file:
            found[field], some, drawn = read_document(call, *file, a.get("query", ""))
            sizes += some
            links.append((field, file[1]))
            shown += [(id, file[1]) for id in drawn]
    asked = "" if page or files else a.get("query", "")            # with an address it is what to find there, and no shop hears of it
    if asked:
        if said := attempt("query", "Searching for " + asked, enricher.candidates, asked):
            found["candidates"], silent = said
            problems += [{"field": "query", "message": s, "level": "warning"} for s in silent]
            found |= {} if said[0] else {"note": "Nothing fits. Try only the part number, or fewer words."}
            if mine := [r["id"] for r in parts.same_thing(enricher.only_part(asked))[:3]]:
                found["yours"] = [{k: p[k] for k in ("id", "name", "specs", "datasheet_url") if p[k]} for p in parts.search(ids=mine)["parts"]]
    ours = {}
    for b, more in [*enricher.known_boards(found.get("product", {}).get("title", "")), *((b, []) for b, _ in enricher.known_boards(asked))]:       # what it has asked for, the agent knows itself
        ours.setdefault(b["id"], {"name": b["name"], **({"title_also_says": more} if more else {}), "card": "board:" + b["id"], "documents": boards.papers(b)})
    if ours:
        found = {"boards": list(ours.values())[:2], **{k: v for k, v in found.items() if k != "note"}}
    urls, before = [enricher.direct(url) for url in a.get("image_urls", ())], len(problems)
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        ids = pool.map(lambda i: attempt("image_urls.%d" % i, "Opening " + urls[i], enricher.picture_from, urls[i], media, 1600, True), range(len(urls)))
        shown += [(id, url) for id, url in zip(ids, urls) if id]
    problems[before:] = sorted(problems[before:], key=lambda p: p["field"])
    if asks and not found and not shown and problems:
        raise Refused(problems[0]["code"], problems[0]["message"], 409, problems=problems)
    facts = [f for f in (*sizes, *a.get("facts", ())) if f.get("name")]
    if part is not None and (facts or links):
        if not call.last_step():                    # else it could say that it was stopped, with this in the inventory
            return None
        call.tell()
        found["saved"] = {"part_id": part, "specs": parts.learn(part, facts, links)}
        facts += [{"name": name, "value": v, **({"kind": ", ".join(kinds)} if kinds else {})} for name, said in found["saved"]["specs"].items() for v, kinds in inventory.told(said)       # from before
                  if not any(enricher.called(f["name"]) == enricher.called(name) and enricher.agree(f["value"], v, exactly=True) for f in facts)]
    return found | {k: v for k, v in (("sizes", sizes), ("conflicts", enricher.conflicts(facts)), ("pictures", [id for id, _ in shown]), ("picture_urls", [url for _, url in shown]), ("problems", problems)) if v}


def read_document(call, data, url, wanted):
    """-> (what a PDF or another file says, its sizes, pictures of its pages if it has no text). It stays, because an agent may want to see a page itself, or to read on"""
    is_pdf, ending = data[:1024].lstrip().startswith(b"%PDF"), os.path.splitext(urllib.parse.urlsplit(url).path)[1]
    name, kind = ("datasheet.pdf", "unverified_pdf") if is_pdf else ("file" + (ending or ".txt"), "seller_listing")           # sellers write PDFs too, and keep those of the makers. Only who reads it can tell whose it is
    with contextlib.suppress(ValueError, RecursionError):
        if data.lstrip()[:1] in (b"[", b"{"):       # what an API says is often a single line, and words are found by lines
            data = json.dumps(json.loads(data), indent=1, ensure_ascii=False).encode()
    call.say("Reading " + url)
    file = call.app.media.add(data, name)
    said = {"url": url, **({"kind": kind} if is_pdf else {}), "file": "/api/attachments/" + file["id"], "path": str(file["path"])}
    try:
        read = inventory.read_apart(call, data, name)
    except Refused as e:                            # damaged, or so large that it takes too long
        return {**said, "note": str(e)}, [], []
    text, note = read["text"][:2 << 20], read["note"]           # a book has less
    if is_pdf and enricher.is_diagram(text):        # agents took the number beside a name for its pin
        note = "This is a circuit diagram. In its text, a name and the number beside it often don't belong together, so take no pins from here. A source file of the maker has them."
    places = enricher.passages(text, wanted) if is_pdf or wanted and len(text) > MOST_TEXT else []
    if text and not places and not is_pdf:
        start, rest = documents.piece(text, 0, MOST_TEXT)
        places = [{"from": 0, "text": start, **({"next": rest} if rest else {})}]
        note = "These words are not in it, so this is how it begins." if wanted and rest else note
    return {**said, **({"note": note} if note else {}), "characters": len(text), "passages": places}, enricher.sizes(text.splitlines(), kind, url)[:enricher.MOST_SIZES], \
        [call.app.media.add(base64.b64decode(p))["id"] for p in read["pictures"]]


VERBS = {f.__name__: f for f in (probe, build, flash, monitor, reset, erase, dump, pins, logic, screenshot, render, simulate, debug, fuses, helper, script, lookup)}
