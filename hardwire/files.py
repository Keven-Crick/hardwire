"""The files that a wiring plan names: 3D models, simulators and the pieces of a case. Each has to be in the project
folder.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import pathlib
import re

from .contract import Refused

MODELS = {".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".stl": "model/stl", ".bin": "application/octet-stream",
          ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
LARGEST_MODEL = 50_000_000                          # bytes
SIMS = {".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8"}
LARGEST_SIM = 1_000_000                             # bytes


def elsewhere(path):
    """Does this path begin somewhere else than in the project folder? On Windows C:x does, and \\\\host\\share even asks another computer."""
    return path.startswith(("/", "\\")) or pathlib.PureWindowsPath(path).drive != ""


def outside(path):
    """Does this path lead out of the project folder?"""
    return elsewhere(path) or ".." in re.split(r"[/\\]", path)


def local_file(folder, wanted, kinds=None):
    """Where a file that a plan names really is, links included, or None if that is outside the project folder. With kinds, it must be there and be one of them."""
    try:
        if not (elsewhere if kinds is MODELS else outside)(wanted):     # before anything looks there. A .gltf may name its textures with ..
            folder = pathlib.Path(folder).resolve()
            path = (folder / wanted).resolve()                          # what is still a link after this leads to itself
            if path.is_relative_to(folder) and not path.is_symlink() and (kinds is None or path.suffix.lower() in kinds and path.is_file()):
                return path
    except (OSError, RuntimeError, ValueError):     # too long for a name, a link to itself, a NUL in it
        pass
    return None


def own_file(folder, wanted, kinds, largest, what):
    """Where a file is that a plan names. It has to be in the project folder and not too large."""
    path = local_file(folder, wanted, kinds)
    try:
        size = path.stat().st_size if path else None
    except OSError:
        size = None
    if size is None:
        raise Refused("not_found", "There is no %s %s in the folder of this chat." % (what, wanted[:200]), 404)
    if size > largest:
        raise Refused("too_large", "%s is larger than %d MB." % (wanted, largest / 1e6), 413)
    return path
