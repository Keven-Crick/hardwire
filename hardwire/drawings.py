"""Which of Hardwire's own pictures shows a part that somebody owns. scripts/pictures.mjs makes them from the 3D models.

Copyright (c) 2026 Keven Crick. SPDX-License-Identifier: MIT"""
from __future__ import annotations

import functools
import re
import unicodedata

from . import enricher, facts
from .catalogue import TYPES
from .names import alike


def drawing(name):
    """-> the address of the picture, or None"""
    return "/static/parts/%s.webp" % "-".join(drawn(name)) if drawn(name) else None


def kind(name):
    """-> the type that it shows, or None"""
    return (drawn(name) or [None])[0]


def called(kind):
    """What such a part is called. A potentiometer is a knob in a plan, but elsewhere that is the cap on it"""
    return TYPES[kind]["name"] if TYPES[kind]["name"].lower() not in enricher.BESIDE else kind


@functools.cache
def drawn(name):
    """-> [the type that the picture shows, how it looks, ...], or None. A wrong picture is worse than none, so a board has to be that board, anything else has to be of the same category, and the number of a chip has to be its own, because that is printed on it. See drawingOf() in static/netlist.js"""
    said, category = re.sub(r"(?<=\d)\s*×\s*(?=\d)", "x", unicodedata.normalize("NFKC", facts.head(name)).lower()), facts.category(name)
    kind = enricher.board_of(name)
    if not kind and category != "board":
        kind = next((kind for kind, t in TYPES.items() if "called" in t and t["kind"] != "board" and re.search(t["called"], said) and facts.category(t["name"]) in (category, "other")), None)
    if kind not in TYPES:                               # nothing fits, or a board that has no 3D model
        return None
    like = alike({"type": kind, "name": said}).get("size")              # a resettable fuse is a polyfuse
    if category != "board" and enricher.is_only_for(name, " ".join(filter(None, (called(kind), like)))):          # a heat sink for it
        return None
    options = [[str(o) for o in TYPES[kind]["settings"][setting]] for setting in TYPES[kind].get("looks", ())]
    looks = [next((o for o in some if re.search(r"(?<!\w)(?<!non[ -])(?<!no )(?<!without )%s(?!\w)" % o.lower(), said)), like if like in some else some[0]) for some in options]
    if TYPES[kind].get("dip"):                          # LM358 -> lm, 358. Shops leave out its letters, or put those of the maker in front of a 74HC08
        letters, number = re.fullmatch(r"([a-z]*)(.+)", (looks or [TYPES[kind]["chip"]])[0].lower()).groups()
        if not re.search(r"(?<![a-z0-9])(?:%s[ -]?)?%s(?!\d)" % (letters or "[a-z]{1,2}", re.sub(r"(?<=[a-z])(?=\d)", "[ -]?", number)), said):
            return None
    return [kind, *looks]
