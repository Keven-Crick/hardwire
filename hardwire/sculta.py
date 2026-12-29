"""Sculta (https://github.com/wrong-nebula/sculta, GPL-3.0) makes 3D parts from a short text and says whether they are closed, so that they can be
printed. It is a program of its own that the user installs. Nothing of it is part of Hardwire.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import re

from . import outside, programs

CASE = r'{"code": "units(\"mm\")\ncase = box(42, 30, 14, z0=0) | bevel(vertical, 3, segs=6) | shell(1.7, open_top=true)", "out": ["case.stl", "case.png"]}'


class Sculta(outside.Outside):
    id, name, get = "sculta", "Sculta", "https://github.com/wrong-nebula/sculta"
    names = ("sculta-mcp",)
    meant = re.compile(r"\b(sculta|enclosures?|housings?|stl|3mf|cad)\b|\b3d[- ]?(part|print)", re.I)

    def command(self, path, chat):
        # It reads and writes only below --root. Relative paths start there too.
        return [path, *(["--root", chat.row["cwd"]] if chat else [])], programs.environment()

    def introduction(self, folder):
        return [
            "Sculta %s makes 3D parts from a short text: cases, mounts, knobs. WT=ok in its answer means that a part is closed and can be printed." % self.version,
            'run("sculta:eval", %s) makes one, saves it and shows it. find("sculta:eval") explains the language.' % CASE,
            "Files are in %s. Parts stay until the end of the chat, so change one without writing the others again." % folder,
            "Its tools:", *("%s  %s" % row[:2] for row in self.rows())]
